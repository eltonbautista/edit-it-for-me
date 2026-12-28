/** The creator looks: several options at once. A copy of LOOK and look_text in assets/script/settings.py: change them together. */
import type { ReelSettings } from './types'

/** Where the pictures and graphics of a look come up. */
export type Look = Exclude<ReelSettings['popups'], 'off'>

const LOOK = { captions: true, captionLength: 'short', zoomCuts: true, removeSilence: true, minSilence: 0.4 } as const

/** The settings with a creator look. An opening title the user has written stays. */
export const withLook = (settings: ReelSettings, popups: Look): ReelSettings => ({ ...settings, ...LOOK, popups, hook: settings.hook ?? '' })

/** Whether everything the look sets is as it set it. */
export const hasLook = (settings: ReelSettings, popups: Look): boolean => {
  const wanted = withLook(settings, popups)
  return (Object.keys(wanted) as (keyof ReelSettings)[]).every((key) => wanted[key] === settings[key])
}
