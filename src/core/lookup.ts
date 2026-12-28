/**
 * The value of a key that came from disk, such as a clip name. A plain `record[key]` finds what every object has
 * under names like "constructor" or "__proto__".
 */
export function lookup<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}
