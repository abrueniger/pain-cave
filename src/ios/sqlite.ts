import type { SqlDb } from '../core/db'
import type { Native } from './native'

/** node:sqlite's interface on top of the system SQLite (same synchronous calls, so the store is shared as is). */
export function nativeDb(sql: Native['sql']): SqlDb {
  const run = (text: string, params: unknown[]) => {
    const res = JSON.parse(sql(text, JSON.stringify(params))) as { rows: Record<string, any>[]; rowid: number; error?: string }
    if (res.error) throw new Error(`SQLite: ${res.error}`)
    return res
  }
  return {
    exec: (text) => void run(text, []),
    prepare: (text) => ({
      run: (...p) => ({ lastInsertRowid: run(text, p).rowid }),
      get: (...p) => run(text, p).rows[0],
      all: (...p) => run(text, p).rows
    }),
    close() {}
  }
}
