import type { Api } from '../../shared/types'
import { ios } from './ios'
import { mockApi } from './mockApi'

declare global {
  interface Window {
    api?: Api
  }
}

/** IPC in Electron, the native core on iOS; in-memory mock when the renderer runs in a plain browser (UI preview). */
export const api: Api = window.api ?? ios?.api ?? mockApi
