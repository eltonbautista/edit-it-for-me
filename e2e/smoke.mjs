// The app in a real browser: npm run e2e. Needs Google Chrome and ffmpeg; downloads nothing.
// It builds the app, makes a 6 s clip (and a copy, as a second camera), and uses the browser's private file system as the project folder.
// It records with Chrome's fake camera and a tone made in the page for a microphone: never a real device.
// The build's content security policy is in force throughout; at the end, a second server on this machine, on
// another port, stands in for the outside world and must not hear from the page.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.woff2': 'font/woff2', '.png': 'image/png' }
const SCREENSHOT = join(tmpdir(), 'edit-it-for-me-e2e.png')
const SHORT_SCREENSHOT = join(tmpdir(), 'edit-it-for-me-e2e-short.png')
const LOOK_SCREENSHOT = join(tmpdir(), 'edit-it-for-me-e2e-look.png')
const CUTS = 'talk.mp4 0 6\n'
// one word every half second
const WORDS = 'one two three four five six seven eight nine ten eleven twelve.'.split(' ')
  .map((text, i) => ({ start: i / 2, end: i / 2 + 0.4, text, speaker: null }))
const PEAKS = Array.from({ length: 120 }, (_, i) => 30 + (i % 7) * 10) // 20 a second, for the waveform
const STYLE = {
  version: 1, source: 'ref.mp4', title: null, duration: 6, width: 360, height: 640, shots: [3, 3], sheet: true,
  pace: { count: 2, mean: 3, median: 3, shortest: 3, longest: 3, p10: 3, p90: 3, trend: 'steady' },
  tempo: { bpm: null, onBeat: null }, sound: { loudness: -14 }, look: { brightness: 0.5, motion: 0.02 },
}

const started = Date.now()
const work = mkdtempSync(join(tmpdir(), 'edit-it-for-me-e2e-'))
let server
let outside
let browser

try {
  const site = join(work, 'site')
  await build({ root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error', build: { outDir: site, emptyOutDir: true } })
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30:duration=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', join(site, 'talk.mp4')])
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:duration=1', '-frames:v', '1', join(site, 'sheet.jpg')])
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=orange:size=400x300', '-frames:v', '1', join(site, 'chart.png')])

  server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost') // which also resolves any ".."
    const file = join(site, pathname === '/' ? 'index.html' : pathname)
    try {
      const body = await readFile(file)
      response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
      response.end(body)
    } catch {
      response.writeHead(404).end()
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

  // no audio output: a video with sound waits for it, so a Mac whose sound output is stuck would fail the check
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-device-for-media-stream', '--disable-audio-output'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, permissions: ['camera'] })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(`${message.text()} ${message.location().url}`))

  const transcript = { version: 1, clip: 'talk.mp4', size: 1, language: 'en', words: WORDS, peaks: PEAKS }
  await page.addInitScript(({ cuts, transcript }) => {
    window.blocked = [] // what the content security policy refused
    document.addEventListener('securitypolicyviolation', (event) => window.blocked.push(`${event.effectiveDirective} ${event.blockedURI}`))
    // The camera is Chrome's fake one, and anything else is refused. The microphone is a tone made here: asking
    // Chrome for one, even a fake one, can wait on the computer's own microphone permission
    const devices = navigator.mediaDevices
    const ask = devices.getUserMedia.bind(devices)
    devices.getUserMedia = async (wanted) => {
      const sound = new AudioContext()
      const tone = sound.createOscillator()
      const out = sound.createMediaStreamDestination()
      tone.connect(out)
      tone.start()
      const tracks = out.stream.getAudioTracks()
      if (wanted.video) {
        const [camera] = (await ask({ video: wanted.video })).getVideoTracks()
        if (!camera.label.startsWith('fake_device')) {
          camera.stop()
          throw new Error(`not the fake camera: ${camera.label}`)
        }
        tracks.push(camera)
      }
      return new MediaStream(tracks)
    }
    devices.getDisplayMedia = async () => {
      throw new Error('this check records no screen')
    }
    window.showDirectoryPicker = async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('interview', { create: true })
      const write = async (at, name, content) => {
        const writable = await (await at.getFileHandle(name, { create: true })).createWritable()
        await writable.write(content)
        await writable.close()
      }
      const clip = await (await fetch('/talk.mp4')).blob()
      await write(folder, 'talk.mp4', clip)
      await write(folder, 'guest.mp4', clip)
      await write(folder, 'cuts.txt', cuts)
      await write(await folder.getDirectoryHandle('transcripts', { create: true }), 'talk.mp4.json', transcript)
      return folder
    }
  }, { cuts: CUTS, transcript: JSON.stringify(transcript) })

  // null while the app is replacing the file: the browser refuses to read what was there before, or misses it
  const readCuts = () => page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('interview')
    const file = await (await folder.getFileHandle('cuts.txt')).getFile()
    return file.text().catch((error) => {
      if (error.name !== 'NotReadableError' && error.name !== 'NotFoundError') throw error
      return null
    })
  })
  const savedCuts = async (wanted) => {
    let cuts = ''
    for (let tries = 0; tries < 100; tries++) {
      cuts = (await readCuts()) ?? cuts
      if (wanted(cuts)) return cuts
      await page.waitForTimeout(50)
    }
    assert.fail(`cuts.txt did not change as expected:\n${cuts}`)
  }
  const word = (text) => page.locator('[data-w]', { hasText: new RegExp(`^${text}\\s*$`) })
  const deleteFiveToSeven = async () => {
    await word('five').click()
    await word('seven').click({ modifiers: ['Shift'] })
    await page.keyboard.press('Delete')
  }

  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.getByRole('button', { name: 'Open folder' }).first().click()
  await word('twelve.').waitFor()
  assert.equal(await page.locator('[data-w]').count(), WORDS.length, 'the script shows every word')

  await deleteFiveToSeven()
  const cut = await savedCuts((cuts) => cuts !== CUTS)
  assert.equal(cut, 'talk.mp4 0:00.00 0:01.95\ntalk.mp4 0:03.45 0:06.00\n', 'two cuts around the removed words')

  await page.keyboard.press('ControlOrMeta+z')
  await savedCuts((cuts) => cuts === CUTS)
  await deleteFiveToSeven()
  await savedCuts((cuts) => cuts === cut)

  // play it, noting the source time of every frame shown
  await page.getByRole('slider', { name: 'Position in the edit' }).fill('0')
  await page.evaluate(() => {
    const video = document.querySelector('.prev__frame video')
    window.shownTimes = []
    const note = (_, frame) => {
      window.shownTimes.push(frame.mediaTime)
      video.requestVideoFrameCallback(note)
    }
    video.requestVideoFrameCallback(note)
  })
  const button = page.locator('.prev__transport button')
  await button.focus()
  await page.keyboard.press('Space') // once: it must not also press the focused button
  await page.waitForTimeout(300)
  assert.equal(await button.textContent(), 'Pause', 'Space plays')
  await page.getByRole('button', { name: 'Play', exact: true }).waitFor({ timeout: 10000 })
  const frames = await page.evaluate(() => window.shownTimes)
  // the cuts are 0 to 1.95 s and 3.45 s on: not one frame from between them may show
  const removed = frames.filter((time) => time >= 1.95 && time < 3.4)
  assert.deepEqual(removed, [], 'no frame of the removed part was shown')
  assert.ok(frames.some((time) => time > 1.8 && time < 1.95) && frames.some((time) => time > 5.8), `both parts played: ${frames.join(' ')}`)

  await word('nine').click()
  await page.locator('[data-w][aria-current]', { hasText: 'nine' }).waitFor()

  // trim the second cut by dragging its end a second to the left, then undo
  const edge = (name) => page.getByRole('slider', { name, exact: true })
  const press = await edge('Cut 2 end').boundingBox()
  await page.mouse.move(press.x + press.width / 2, press.y + press.height / 2)
  await page.mouse.down()
  await page.mouse.move(press.x + press.width / 2 - 2, press.y + press.height / 2)
  await page.mouse.up()
  await edge('Cut 2 end').and(page.locator(':focus')).waitFor()
  await page.waitForTimeout(800) // longer than a save takes
  assert.equal(await readCuts(), cut, 'a press that barely moves is no edit')
  const perSecond = (await page.locator('.timeline__track').boundingBox()).width / 4.5
  const handle = await edge('Cut 2 end').boundingBox()
  const grab = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }
  await page.mouse.move(grab.x, grab.y)
  await page.mouse.down()
  // the first 3 px of a press are a click, so the pointer goes that much further
  await page.mouse.move(grab.x - perSecond - 3, grab.y, { steps: 5 })
  assert.equal(await readCuts(), cut, 'nothing is written during a drag')
  assert.equal(await page.evaluate(() => window.scrollY), 0, 'taking hold of an edge does not scroll the page')
  await page.mouse.up()
  await savedCuts((cuts) => /^talk\.mp4 0:03\.45 0:0(4\.99|5\.00|5\.01)$/m.test(cuts))
  await page.keyboard.press('ControlOrMeta+z')
  await savedCuts((cuts) => cuts === cut)
  // one frame back by keyboard, and Space on an edge still plays
  await edge('Cut 2 end').press('ArrowLeft')
  await savedCuts((cuts) => cuts.endsWith('talk.mp4 0:03.45 0:05.967\n'))
  await page.keyboard.press('Space')
  await page.getByRole('button', { name: 'Pause', exact: true }).waitFor()
  await page.keyboard.press('Space')
  await page.keyboard.press('ControlOrMeta+z')
  await savedCuts((cuts) => cuts === cut)
  // down and up move an edge like left and right; Page Up goes to the edge before it
  await edge('Cut 2 end').press('ArrowDown')
  await savedCuts((cuts) => cuts.endsWith('talk.mp4 0:03.45 0:05.967\n'))
  await page.keyboard.press('ArrowUp')
  await savedCuts((cuts) => cuts === cut)
  await page.keyboard.press('PageUp')
  await edge('Cut 2 start').and(page.locator(':focus')).waitFor()
  await word('nine').click()

  // correct a word: the transcript on disk changes, the cuts don't
  await word('nine').dblclick()
  await page.getByRole('textbox', { name: 'Correct the word nine' }).fill('Kampot')
  await page.keyboard.press('Enter')
  await page.waitForFunction(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('interview')
    const transcripts = await folder.getDirectoryHandle('transcripts')
    const file = await (await transcripts.getFileHandle('talk.mp4.json')).getFile()
    const text = await file.text().catch((error) => {
      if (error.name !== 'NotReadableError') throw error
      return null // being replaced: look again
    })
    return text !== null && JSON.parse(text).words[8].text === 'Kampot'
  })
  assert.equal(await readCuts(), cut, 'a correction leaves the cuts alone')
  // two cameras, then another one over two words
  const saved = (name) => page.evaluate(async (name) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('interview')
    try {
      return JSON.parse(await (await (await folder.getFileHandle(name)).getFile()).text())
    } catch {
      return null // not there yet, or being replaced
    }
  }, name)
  const savedAs = async (name, wanted) => {
    let found
    for (let tries = 0; tries < 100; tries++) {
      found = await saved(name)
      if (found && wanted(found)) return found
      await page.waitForTimeout(50)
    }
    assert.fail(`${name} was not saved as expected: ${JSON.stringify(found)}`)
  }
  // the side column's groups: folded ones hide their contents, keep them, and say when one needs a look
  const group = (name) => page.locator('summary', { hasText: name })
  const marked = (name) => group(name).evaluate((title) => getComputedStyle(title, '::after').content.includes('needs a look'))
  const language = page.getByRole('textbox', { name: 'Language' })
  assert.equal(await language.isVisible(), false, 'the groups start folded')
  await group('Sound').press('Enter')
  await language.fill('english')
  await group('Sound').press('Space') // on a group's title it folds, and does not play
  assert.equal(await language.isVisible(), false)
  assert.equal(await page.getByRole('button', { name: 'Pause', exact: true }).count(), 0)
  assert.equal(await marked('Sound'), true, 'a problem in a folded group shows on its title')
  assert.equal(await marked('Look'), false)
  await group('Sound').press('Enter')
  assert.equal(await language.inputValue(), 'english', 'what was typed is still there')
  await language.fill('')
  await language.press('Tab')
  await group('Sound').click()
  await group('Cameras').click()
  const cameras = page.getByRole('region', { name: 'Cameras' })
  await cameras.getByRole('checkbox', { name: 'guest.mp4' }).check()
  await cameras.getByRole('checkbox', { name: 'talk.mp4' }).check()
  const { angles } = await savedAs('reel.settings.json', (settings) => settings.angles.length === 2)
  assert.deepEqual(angles.map((angle) => angle.file), ['talk.mp4', 'guest.mp4'], 'the clip the edit is cut from is the main camera')
  await word('two').click()
  await word('three').click({ modifiers: ['Shift'] })
  await page.getByRole('button', { name: 'Change camera' }).click()
  await page.getByRole('button', { name: 'Save camera change' }).click()
  const { layers } = await savedAs('layers.json', (file) => file.layers.length === 1)
  assert.deepEqual({ ...layers[0], id: '' }, { id: '', file: 'talk.mp4', start: 0.5, end: 1.4, kind: 'angle', show: 'guest.mp4' })
  await page.getByRole('button', { name: /^Camera guest\.mp4/ }).waitFor()
  await page.screenshot({ path: SCREENSHOT })
  // however far the script scrolls, the preview stays in sight; this project is short, so it is made longer
  const sideStays = await page.evaluate(async () => {
    const board = document.querySelector('.project__board')
    document.querySelector('.aside').scrollTop = 0 // the groups clicked above scrolled the side itself
    board.style.minHeight = '4000px'
    scrollTo(0, 2000)
    await new Promise(requestAnimationFrame)
    const { top, bottom } = document.querySelector('.prev').getBoundingClientRect()
    board.style.minHeight = ''
    scrollTo(0, 0)
    return top >= 0 && bottom <= innerHeight
  })
  assert.equal(sideStays, true, 'the preview stays on screen while the script scrolls')

  // a short from three words: a cut list and options of its own, in shorts/
  const readText = (path) => page.evaluate(async (path) => {
    const [folder, name] = path.split('/')
    try {
      const at = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('interview')).getDirectoryHandle(folder)
      return await (await (await at.getFileHandle(name)).getFile()).text()
    } catch {
      return null // not there yet, or being replaced
    }
  }, path)
  const savedText = async (path, wanted) => {
    let found
    for (let tries = 0; tries < 100; tries++) {
      found = await readText(path)
      if (found !== null && wanted(found)) return found
      await page.waitForTimeout(50)
    }
    assert.fail(`${path} was not saved as expected:\n${found}`)
  }
  const spoken = async () => (await page.locator('[data-w]').allTextContents()).map((text) => text.trim())
  await word('two').click()
  await word('four').click({ modifiers: ['Shift'] })
  await page.getByRole('button', { name: 'Make a short' }).click()
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('teaser')
  await page.keyboard.press('Enter')
  const version = page.getByRole('combobox', { name: 'Version' })
  await page.locator('[data-w]').nth(2).waitFor()
  await version.and(page.locator(':focus')).waitFor()
  assert.equal(await version.inputValue(), 'teaser', 'the new short is open')
  await page.waitForFunction(() => document.querySelectorAll('[data-w]').length === 3)
  assert.deepEqual(await spoken(), ['two', 'three', 'four'], 'the short has exactly the selected words')
  const made = await savedText('shorts/teaser.txt', (text) => text !== '')
  const options = JSON.parse(await savedText('shorts/teaser.settings.json', () => true))
  assert.deepEqual([options.aspect, options.captions, options.angles.length], ['9:16', true, 2])

  await word('three').click()
  await page.keyboard.press('Delete')
  const edited = await savedText('shorts/teaser.txt', (text) => text !== made)
  assert.equal(await readCuts(), cut, 'editing a short leaves cuts.txt alone')
  await version.selectOption('')
  await word('Kampot').waitFor()
  assert.equal(await version.inputValue(), '', 'back on the main video')
  await page.keyboard.press('ControlOrMeta+z') // the main video has no edit of its own to undo yet since it opened
  await page.waitForTimeout(800)
  assert.equal(await readCuts(), cut, 'undo never crosses from one version to another')
  await version.selectOption('teaser')
  await page.waitForFunction(() => document.querySelectorAll('[data-w]').length === 2)
  assert.equal(await readText('shorts/teaser.txt'), edited, 'the edit is still there')
  await page.screenshot({ path: SHORT_SCREENSHOT })

  // record two seconds with the camera: the file in the folder is one ffprobe reads, and it is added to the edit
  await version.selectOption('')
  await word('Kampot').waitFor()
  const panel = page.getByRole('region', { name: 'Record' })
  const recordTwoSeconds = async () => {
    const before = await readCuts()
    await panel.getByRole('button', { name: 'Start recording' }).click()
    await panel.getByRole('status').filter({ hasText: 'Recording' }).waitFor()
    await page.waitForTimeout(2000)
    await panel.getByRole('button', { name: 'Stop recording' }).click()
    const added = (await savedCuts((cuts) => cuts !== before)).slice(before.length)
    assert.match(added, /^camera \d{4}-\d\d-\d\d \d\d\.\d\d( \(\d\))?\.(mp4|webm) 0:00\.00 end\n$/, 'added to the end of the edit')
    return added.replace(/ 0:00\.00 end\n$/, '')
  }
  const probed = async (name) => {
    const base64 = await page.evaluate(async (name) => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('interview')
      const file = await (await folder.getFileHandle(name)).getFile()
      return new Promise((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result.slice(reader.result.lastIndexOf('base64,') + 7))
        reader.readAsDataURL(file)
      })
    }, name)
    const path = join(work, `recorded${extname(name)}`)
    writeFileSync(path, Buffer.from(base64, 'base64'))
    return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', path]))
  }
  await panel.getByRole('button', { name: 'Record…' }).click()
  await panel.locator('video').waitFor()
  const mp4 = await recordTwoSeconds()
  const read = await probed(mp4)
  assert.deepEqual(read.streams.map((stream) => stream.codec_type).sort(), ['audio', 'video'])
  assert.ok(Math.abs(Number(read.format.duration) - 2) < 1, `recorded ${read.format.duration} s`)
  // where MP4 can't be recorded it is WebM, which doesn't say how long it is: the app finds out all the same
  await page.evaluate(() => (MediaRecorder.isTypeSupported = (type) => !type.startsWith('video/mp4')))
  const webm = await recordTwoSeconds()
  assert.ok(webm.endsWith('.webm'), webm)
  assert.equal((await probed(webm)).format.duration, undefined)
  await page.getByRole('button', { name: webm, exact: true }).filter({ hasText: /0:0[1-3]/ }).waitFor()

  // the reference's contact sheet, the one picture file the app shows
  await page.evaluate(async (style) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('interview')
    const write = async (name, content) => {
      const writable = await (await folder.getFileHandle(name, { create: true })).createWritable()
      await writable.write(content)
      await writable.close()
    }
    await write('style-sheet.jpg', await (await fetch('/sheet.jpg')).blob())
    await write('chart.png', await (await fetch('/chart.png')).blob())
    await write('style.json', style)
  }, JSON.stringify(STYLE))
  await group('Look').click()
  const reference = page.getByRole('textbox', { name: 'Reference link or file name' })
  await reference.fill('ref.mp4')
  await reference.press('Enter')
  const sheet = page.getByRole('img', { name: /frames from the reference/ })
  await sheet.waitFor()
  await page.waitForFunction(() => document.querySelector('.ref__sheet').naturalWidth === 360)

  // the creator look, in one click: the opening title, captions of a few words, and graphics
  await page.getByRole('group', { name: 'Creator look' }).getByRole('button', { name: 'Graphics above your head' }).click()
  const look = await savedAs('reel.settings.json', (settings) => settings.popups === 'above')
  assert.deepEqual([look.captions, look.captionLength, look.zoomCuts, look.hook, look.angles.length], [true, 'short', true, '', 2])
  const chosen = async (first, last) => {
    await word(first).click()
    await word(last).click({ modifiers: ['Shift'] })
  }
  const inFrame = (selector) => page.locator(selector).evaluate((element) => {
    const frame = element.closest('.prev__frame').getBoundingClientRect()
    const { left, top, right, bottom } = element.getBoundingClientRect()
    return { left: (left - frame.left) / frame.width, top: (top - frame.top) / frame.height, right: (right - frame.left) / frame.width, bottom: (bottom - frame.top) / frame.height }
  })
  const near = (found, wanted, what) => assert.ok(Math.abs(found - wanted) < 0.01, `${what}: ${found} instead of ${wanted}`)
  // a graphic is only its words until the render draws it
  await chosen('ten', 'eleven')
  await page.getByRole('button', { name: 'Add graphic' }).click()
  await page.getByRole('combobox', { name: 'Kind' }).selectOption({ label: 'Number' })
  await page.getByRole('textbox', { name: 'Words', exact: true }).fill('2\ncameras')
  await page.getByRole('button', { name: 'Save graphic' }).click()
  const { layers: [, graphic] } = await savedAs('layers.json', (file) => file.layers.length === 2)
  assert.match(graphic.media, /^graphics\/card-[\w-]+\.png$/)
  assert.deepEqual({ ...graphic, id: '', media: '' }, {
    id: '', file: 'talk.mp4', start: 4.5, end: 6.5, kind: 'media', media: '', from: 0, placement: 'popup', spot: 'top', card: { look: 'number', lines: ['2', 'cameras'] },
  })
  await word('ten').click()
  await page.locator('.sketch').waitFor()
  assert.deepEqual(await page.locator('.sketch__line').allTextContents(), ['2', 'cameras'])
  // a picture pops up between the title and the captions
  await chosen('eight', 'Kampot')
  await page.getByRole('button', { name: 'Add B-roll' }).click()
  await page.getByRole('listbox', { name: 'File' }).selectOption('chart.png')
  const placement = page.getByRole('combobox', { name: 'Placement' })
  await placement.selectOption({ label: 'Popup' })
  await page.getByRole('button', { name: 'Save B-roll' }).click()
  await word('eight').click()
  await page.locator('.broll--popup:not(.sketch)').waitFor()
  await page.locator('.caption--short').waitFor()
  assert.ok((await page.locator('.caption__text').textContent()).length <= 18, 'captions of a few words')
  const popup = await inFrame('.broll--popup:not(.sketch)')
  assert.ok(popup.top > (await inFrame('.title--hook .title__box')).bottom, 'a popup keeps off the title')
  assert.ok(popup.bottom < (await inFrame('.caption__text')).top, 'and off the captions')
  assert.ok(popup.left > 0.07 && popup.right < 0.93)
  near((popup.right - popup.left) * 9 / ((popup.bottom - popup.top) * 16), 4 / 3, 'the shape of the picture')
  // or it is behind whoever talks, who is in front of it, on the right
  await page.getByRole('button', { name: /^B-roll chart\.png/ }).click()
  await placement.selectOption({ label: 'Behind whoever talks' })
  await page.getByRole('button', { name: 'Save B-roll' }).click()
  const { layers: [, , behind] } = await savedAs('layers.json', (file) => file.layers[2]?.placement === 'behind')
  assert.deepEqual([behind.media, behind.spot], ['chart.png', 'right'])
  await word('eight').click()
  await page.locator('.broll--behind[data-on]').waitFor()
  await page.waitForTimeout(400) // they slide there
  const speaker = await inFrame('.prev__clip')
  for (const [side, wanted] of Object.entries({ left: 0.36, top: 0.5, right: 0.98, bottom: 1 })) near(speaker[side], wanted, `the ${side} of whoever talks`)
  assert.ok((await inFrame('.broll--behind')).bottom < speaker.top, 'the picture is above them')
  await page.locator('.prev__frame').screenshot({ path: LOOK_SCREENSHOT })

  // both fonts, the waveform and the cut rows' colours got through the policy
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready
    return [...document.fonts].filter((face) => face.status === 'loaded').map((face) => face.family)
  })
  for (const family of ['Figtree Variable', 'Bricolage Grotesque Variable']) assert.ok(fonts.includes(family), `${family} loaded: ${fonts}`)
  const drawn = await page.evaluate(() => {
    const canvas = document.querySelector('canvas')
    const probe = document.createElement('canvas').getContext('2d')
    probe.fillStyle = getComputedStyle(canvas).getPropertyValue('--t3').trim()
    probe.fillRect(0, 0, 1, 1)
    const [r, g, b] = probe.getImageData(0, 0, 1, 1).data
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    let count = 0
    for (let i = 0; i < data.length; i += 4) if (data[i] === r && data[i + 1] === g && data[i + 2] === b) count++
    return count
  })
  assert.ok(drawn > 500, `the waveform is drawn (${drawn} pixels)`)
  await page.getByRole('tab', { name: 'Storyboard' }).click()
  const colour = await page.locator('.shot__thumb').first().evaluate((thumb) => getComputedStyle(thumb).backgroundColor)
  assert.notEqual(colour, 'rgba(0, 0, 0, 0)', 'inline styles set by the app apply')
  assert.deepEqual(await page.evaluate(() => window.blocked), [], 'the policy got in the way of nothing')
  assert.deepEqual(errors, [], 'no console errors')

  // and nothing gets out: a server that would answer anyone hears nothing
  const heard = []
  outside = createServer((request, response) => {
    heard.push(request.url)
    response.writeHead(200, { 'access-control-allow-origin': '*' }).end()
  })
  outside.on('upgrade', (request, socket) => {
    heard.push(request.url)
    socket.destroy()
  })
  await new Promise((resolve) => outside.listen(0, '127.0.0.1', resolve))
  const refused = await page.evaluate(async (at) => {
    const attempt = (element, set) => new Promise((resolve) => {
      element.onload = element.onerror = element.onloadeddata = resolve
      set(element)
      setTimeout(resolve, 1000)
    })
    await fetch(`http://${at}/fetch`).catch(() => {})
    navigator.sendBeacon(`http://${at}/beacon`, 'x')
    try {
      new WebSocket(`ws://${at}/socket`)
    } catch {
      // refused at once
    }
    await attempt(new Image(), (image) => (image.src = `http://${at}/image`))
    await attempt(document.createElement('video'), (video) => (video.src = `http://${at}/video`))
    await attempt(document.createElement('script'), (script) => {
      script.src = `http://${at}/script`
      document.head.append(script)
    })
    await new Promise((resolve) => setTimeout(resolve, 500))
    return window.blocked
  }, `127.0.0.1:${outside.address().port}`)
  assert.deepEqual(heard, [], 'no request left the page')
  for (const what of ['/fetch', '/beacon', '/socket', '/image', '/video', '/script']) {
    assert.ok(refused.some((each) => each.endsWith(what)), `${what} was refused by the policy: ${refused}`)
  }
  console.log(`ok: script, delete, undo, playback, timeline trim, correction, cameras, shorts, recording and the creator look work, and the policy lets nothing out (${((Date.now() - started) / 1000).toFixed(1)} s). Screenshots: ${SCREENSHOT} ${SHORT_SCREENSHOT} ${LOOK_SCREENSHOT}`)
} finally {
  await browser?.close()
  server?.close()
  outside?.close()
  rmSync(work, { recursive: true, force: true })
}
