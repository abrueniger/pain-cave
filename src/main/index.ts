import { app, BrowserWindow, dialog, ipcMain, Menu, shell, type OpenDialogOptions } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openStore } from '../core/db'
import { rideToFit } from '../core/fit'
import { parseZwo } from '../shared/zwo'
import type { BluetoothCandidate, Workout } from '../shared/types'

app.whenReady().then(() => {
  const dbPath = join(app.getPath('userData'), 'paincave.db')
  const db = openStore(new DatabaseSync(dbPath), dbPath)
  for (const group of ['workouts', 'rides', 'stats', 'achievements', 'settings'] as const) {
    for (const [name, fn] of Object.entries(db[group])) {
      ipcMain.handle(`${group}:${name}`, (_e, ...args) => (fn as (...a: unknown[]) => unknown)(...args))
    }
  }
  app.on('will-quit', () => db.close())
  ipcMain.handle('workouts:importZwo', async e => {
    const opts: OpenDialogOptions = {
      title: 'Import Zwift workouts',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Zwift workouts', extensions: ['zwo'] }]
    }
    const win = BrowserWindow.fromWebContents(e.sender)
    const { canceled, filePaths } = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts))
    const result = { imported: [] as Workout[], errors: [] as { file: string; message: string }[] }
    for (const path of canceled ? [] : filePaths) {
      try {
        result.imported.push(db.workouts.save(parseZwo(readFileSync(path, 'utf8'), basename(path))))
      } catch (err) {
        result.errors.push({ file: basename(path), message: err instanceof Error ? err.message : String(err) })
      }
    }
    return result
  })
  ipcMain.handle('rides:exportFit', async (e, id: number) => {
    const data = db.rides.get(id)
    if (!data) throw new Error('Ride not found')
    const { name, bytes } = rideToFit(data.ride, data.samples)
    const opts = {
      defaultPath: join(app.getPath('downloads'), name),
      filters: [{ name: 'FIT activity', extensions: ['fit'] }]
    }
    const win = BrowserWindow.fromWebContents(e.sender)
    const { canceled, filePath } = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts))
    if (canceled || !filePath) return false
    writeFileSync(filePath, bytes)
    return true
  })

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1280,
    minHeight: 800,
    backgroundColor: '#111110',
    // No native title bar: the app's own top bar is the drag region, window controls sit on top of it
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 20, y: 24 } }
      : { titleBarOverlay: { color: '#00000000', symbolColor: '#b8b5ac', height: 64 } }),
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false }
  })
  // Links (target=_blank) open in the browser, never in an app window
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // Windows/Linux: drop the default File/Edit/View menu bar. macOS keeps its system menu (⌘Q, copy/paste).
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)

  // Web Bluetooth: Electron has no chooser UI, the renderer shows the candidates and picks one.
  // A new requestDevice() makes Chromium drop the pending chooser, so keeping the latest callback is enough.
  let pick: ((id: string) => void) | null = null
  win.webContents.on('select-bluetooth-device', (event, devices, callback) => {
    event.preventDefault()
    pick = callback
    const list: BluetoothCandidate[] = devices.map(d => ({ id: d.deviceId, name: d.deviceName }))
    win.webContents.send('bt:candidates', list)
  })
  ipcMain.on('bt:select', (_e, id: string) => {
    pick?.(id)
    pick = null
  })
  ipcMain.handle('bt:gesture', async e => {
    await e.sender.executeJavaScript(
      'Promise.resolve(window.__paincaveGesture && window.__paincaveGesture()).then(() => undefined)',
      true
    )
  })
  win.webContents.session.setBluetoothPairingHandler((_details, callback) => callback({ confirmed: true }))

  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
})

app.on('window-all-closed', () => app.quit())
