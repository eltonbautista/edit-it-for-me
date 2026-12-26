import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { buildCommand } from '../core/command'
import { DEFAULT_SETTINGS } from '../core/types'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { CommandBox } from './CommandBox'

const script = vi.hoisted(() => ({ path: '' }))
vi.mock('../core/scriptPath', () => ({
  get DEFAULT_SCRIPT_PATH() {
    return script.path
  },
}))
afterEach(() => {
  script.path = ''
})

/** buildCommand's own tests say what the lookup is; here it matters which command the box shows. */
const FIND = (run: string) => buildCommand({ folder: 'trip', findByName: true })!.replace('python3 reel.py "$F"', run)
const FIND_TRIP = FIND('python3 reel.py "$F"')
const FIND_TRIP_WATCH = FIND('python3 reel.py "$F" --watch')

describe('CommandBox', () => {
  it('has the shell find the folder by its name, so there is nothing to type', () => {
    renderWithProject(<CommandBox />, loadedState(null))
    expect(screen.getByText(FIND_TRIP)).toBeInTheDocument()
    expect(screen.getByText(/looks for a folder named trip under your home folder/i)).toBeInTheDocument()
  })

  it('offers a command that keeps rendering while you edit, and one that renders once', () => {
    renderWithProject(<CommandBox />, loadedState(null))
    expect(screen.getByText(FIND_TRIP_WATCH)).toBeInTheDocument()
    expect(screen.getByText('Keep rendering while I edit')).toBeInTheDocument()
    expect(screen.getByText('Render once')).toBeInTheDocument()
  })

  it('has no options in the command: changing the options does not change it', () => {
    renderWithProject(<CommandBox />, loadedState(null, { settings: { ...DEFAULT_SETTINGS, fit: 'blur', maxLength: 60, music: 'a.mp3' } }))
    expect(screen.getByText(FIND_TRIP)).toBeInTheDocument()
    expect(screen.queryByText(/--fit|--music|--max-length/)).not.toBeInTheDocument()
  })

  it('copies the command to the clipboard', async () => {
    const user = userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText')
    renderWithProject(<CommandBox />, loadedState(null))
    await user.click(screen.getByRole('button', { name: 'Copy: Render once' }))
    expect(write).toHaveBeenCalledWith(FIND_TRIP)
    expect(await screen.findByRole('button', { name: 'Copy: Render once' })).toHaveTextContent('Copied')
    expect(screen.getByRole('button', { name: 'Copy: Keep rendering while I edit' })).toHaveTextContent('Copy')
  })

  it('copies the watch command from its own button', async () => {
    const user = userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText')
    renderWithProject(<CommandBox />, loadedState(null))
    await user.click(screen.getByRole('button', { name: 'Copy: Keep rendering while I edit' }))
    expect(write).toHaveBeenCalledWith(FIND_TRIP_WATCH)
  })

  it('says so when the browser refuses to copy', async () => {
    const user = userEvent.setup()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    renderWithProject(<CommandBox />, loadedState(null))
    await user.click(screen.getByRole('button', { name: 'Copy: Render once' }))
    expect(await screen.findByText("Couldn't copy: select the command and copy it by hand")).toBeInTheDocument()
  })
})

describe('CommandBox: where the script is', () => {
  it('uses the location of reel.py that the build found, with no typing', () => {
    script.path = '/Users/me/edit-it-for-me/assets/script/reel.py'
    renderWithProject(<CommandBox />, loadedState(null))
    expect(screen.getAllByText(/python3 \/Users\/me\/edit-it-for-me\/assets\/script\/reel\.py "\$F"/)).toHaveLength(2)
    expect(screen.getByLabelText('Script path')).toHaveAttribute('placeholder', script.path)
  })

  it('lets a typed script path win, and remembers it', async () => {
    script.path = '/auto/reel.py'
    const first = renderWithProject(<CommandBox />, loadedState(null))
    await userEvent.type(screen.getByLabelText('Script path'), '/mine/reel.py')
    expect(screen.getAllByText(/python3 \/mine\/reel\.py "\$F"/)).toHaveLength(2)
    first.unmount()
    renderWithProject(<CommandBox />, loadedState(null))
    expect(screen.getByLabelText('Script path')).toHaveValue('/mine/reel.py')
  })
})

describe('CommandBox: choosing the folder yourself', () => {
  it('uses a typed folder path instead of the lookup, which is for when several folders share the name', async () => {
    renderWithProject(<CommandBox />, loadedState(null))
    await userEvent.type(screen.getByLabelText('Folder path (optional)'), '~/Downloads/trip')
    expect(
      screen.getByText('python3 reel.py ~/Downloads/trip'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/looks for a folder named/i)).not.toBeInTheDocument()
  })

  it("remembers the folder path for that folder only", async () => {
    const first = renderWithProject(<CommandBox />, loadedState(null))
    await userEvent.type(screen.getByLabelText('Folder path (optional)'), '/clips/a')
    first.unmount()
    renderWithProject(<CommandBox />, loadedState(null))
    expect(screen.getByLabelText('Folder path (optional)')).toHaveValue('/clips/a')
    screen.getByLabelText('Folder path (optional)')
  })

  it('does not reuse one folder\'s path for a folder with another name', async () => {
    const first = renderWithProject(<CommandBox />, loadedState(null))
    await userEvent.type(screen.getByLabelText('Folder path (optional)'), '/clips/a')
    first.unmount()
    renderWithProject(<CommandBox />, loadedState(null, { storeName: 'other' }))
    expect(screen.getByLabelText('Folder path (optional)')).toHaveValue('')
  })

  it('warns that ~ will not expand when the folder path has spaces', async () => {
    renderWithProject(<CommandBox />, loadedState(null))
    await userEvent.type(screen.getByLabelText('Folder path (optional)'), '~/My Clips')
    expect(screen.getByText(/spaces/i)).toBeInTheDocument()
  })

  it('warns when the typed path does not end in the folder you opened', async () => {
    renderWithProject(<CommandBox />, loadedState(null))
    await userEvent.type(screen.getByLabelText('Folder path (optional)'), '/clips/other')
    expect(screen.getByText(/ends in "other", but the open folder is "trip"/)).toBeInTheDocument()
  })
})

describe('CommandBox: a folder name that could run a command of its own', () => {
  it('gives no command to copy, and says why', () => {
    renderWithProject(<CommandBox />, loadedState(null, { storeName: 'trip\x03\ntouch canary' }))
    expect(screen.queryByRole('button', { name: /copy/i })).not.toBeInTheDocument()
    expect(screen.getByText(/no command: .*rename the folder/i)).toBeInTheDocument()
  })
})
