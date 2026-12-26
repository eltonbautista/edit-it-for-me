import { SettingsFile } from './SettingsFile'

describe('SettingsFile', () => {
  it('keeps what it does not know, and a part-written file stays part-written', () => {
    const file = new SettingsFile()
    const read = file.read('{"fit":"blur","later":{"deep":[1]}}')!
    const { text, all } = file.merge('{"fit":"blur","later":{"deep":[1]}}', { ...read, fps: 25 })
    expect(JSON.parse(text)).toEqual({ fit: 'blur', later: { deep: [1] }, fps: 25 })
    expect(all).toBe(true)
  })
})
