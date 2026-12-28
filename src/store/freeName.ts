/** `name`, or the first of "name (2)", "name (3)"... that no file has: a recording never writes over anything. */
export async function freeName(name: string, taken: (name: string) => boolean | Promise<boolean>): Promise<string> {
  const dot = name.lastIndexOf('.')
  let free = name
  for (let n = 2; await taken(free); n++) free = `${name.slice(0, dot)} (${n})${name.slice(dot)}`
  return free
}
