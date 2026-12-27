import type { Api, Workout } from '../../shared/types'
import { parseZwo } from '../../shared/zwo'

// Stand-in for Electron's native dialog: a hidden file input
const pickFiles = () =>
  new Promise<File[]>(resolve => {
    const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true, accept: '.zwo' })
    input.onchange = () => resolve([...(input.files ?? [])])
    input.oncancel = () => resolve([])
    input.click()
  })

/** Lets the user pick .zwo files and saves the workouts in them. */
export async function importZwoFiles(saveWorkout: Api['workouts']['save']): ReturnType<Api['workouts']['importZwo']> {
  const result = { imported: [] as Workout[], errors: [] as { file: string; message: string }[] }
  for (const f of await pickFiles()) {
    try {
      result.imported.push(await saveWorkout(parseZwo(await f.text(), f.name)))
    } catch (err) {
      result.errors.push({ file: f.name, message: err instanceof Error ? err.message : String(err) })
    }
  }
  return result
}
