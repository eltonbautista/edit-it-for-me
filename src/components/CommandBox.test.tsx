import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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

const FIND_TRIP =
  'F=$(find ~ -maxdepth 6 \\( -name Library -o -name node_modules -o -name .git \\) -prune -o -type d -name trip -print 2>/dev/null | head -1); ' +
  'if [ -n "$F" ]; then python3 reel_maker.py "$F" -o "$F/reel.mp4" --cuts "$F/cuts.txt"; ' +
  "else echo 'Folder trip not found under your home folder'; fi"

describe('CommandBox', () => {
  it('has the shell find the folder by its name, so there is nothing to type', () => {
    renderWithProject(<CommandBox />, loadedState(null))
    expect(screen.getByText(FIND_TRIP)).toBeInTheDocument()
    expect(screen.getByText(/looks for a folder named trip under your home folder/i)).toBeInTheDocument()
  })

  it('follows the settings', () => {
    renderWithProject(<CommandBox />, loadedState(null, { settings: { ...DEFAULT_SETTINGS, fit: 'blur', maxLength: 60 } }))
    expect(screen.getByText(/--fit blur --max-length 60;/)).toBeInTheDocument()
  })

  it('copies the command to the clipboard', async () => {
    const user = userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText')
    renderWithProject(<CommandBox />, loadedState(null))
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(write).toHaveBeenCalledWith(FIND_TRIP)
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })

  it('says so when the browser refuses to copy', async () => {
    const user = userEvent.setup()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    renderWithProject(<CommandBox />, loadedState(null))
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(await screen.findByText("Couldn't copy: select the command and copy it by hand")).toBeInTheDocument()
  })
})

describe('CommandBox: where the script is', () => {
  it('uses the location of reel_maker.py that the build found, with no typing', () => {
    script.path = '/Users/me/edit-it-for-me/assets/script/reel_maker.py'
    renderWithProject(<CommandBox />, loadedState(null))
    expect(screen.getByText(/python3 \/Users\/me\/edit-it-for-me\/assets\/script\/reel_maker\.py "\$F"/)).toBeInTheDocument()
    expect(screen.getByLabelText('Script path')).toHaveAttribute('placeholder', script.path)
  })

  it('lets a typed script path win, and remembers it', async () => {
    script.path = '/auto/reel_maker.py'
    const first = renderWithProject(<CommandBox />, loadedState(null))
    await userEvent.type(screen.getByLabelText('Script path'), '/mine/reel_maker.py')
    expect(screen.getByText(/python3 \/mine\/reel_maker\.py "\$F"/)).toBeInTheDocument()
    first.unmount()
    renderWithProject(<CommandBox />, loadedState(null))
    expect(screen.getByLabelText('Script path')).toHaveValue('/mine/reel_maker.py')
  })
})

describe('CommandBox: choosing the folder yourself', () => {
  it('uses a typed folder path instead of the lookup, which is for when several folders share the name', async () => {
    renderWithProject(<CommandBox />, loadedState(null))
    await userEvent.type(screen.getByLabelText('Folder path (optional)'), '~/Downloads/trip')
    expect(
      screen.getByText('python3 reel_maker.py ~/Downloads/trip -o ~/Downloads/trip/reel.mp4 --cuts ~/Downloads/trip/cuts.txt'),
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
