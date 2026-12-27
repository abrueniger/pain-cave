export { formatDuration } from '../../core/format'

/** "5:30" -> 330, "90" -> 90, "1:02:05" -> 3725; null if invalid. */
export function parseDuration(text: string): number | null {
  if (!/^\d+(:\d{1,2}){0,2}$/.test(text.trim())) return null
  return text.trim().split(':').reduce((acc, part) => acc * 60 + Number(part), 0)
}
