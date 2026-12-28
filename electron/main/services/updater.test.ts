// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'

const app = Object.assign(new EventEmitter(), {
  isPackaged: true,
  getVersion: () => '1.0.0',
})
const powerMonitor = new EventEmitter()
const native = Object.assign(new EventEmitter(), { checkForUpdates: vi.fn() })
const send = vi.fn()
const handlers = new Map<string, () => unknown>()
const request = vi.fn<typeof fetch>()
vi.mock('electron', () => ({
  app,
  powerMonitor,
  ipcMain: { handle: (key: string, fn: () => unknown) => handlers.set(key, fn) },
  BrowserWindow: { getAllWindows: () => [{ webContents: { send } }] },
}))
vi.mock('electron-updater', () => ({ default: { autoUpdater: native } }))

const release = (version: string) =>
  Response.json({ tag_name: 'v' + version, assets: [] }, { headers: { etag: version } })

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubGlobal('fetch', request)
  vi.stubEnv('APPIMAGE', 'fixture.AppImage')
  app.isPackaged = true
})

afterEach(() => {
  for (const emitter of [app, native, powerMonitor]) emitter.removeAllListeners()
  handlers.clear()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function start() {
  const { initUpdater } = await import('./updater')
  initUpdater()
  await vi.advanceTimersByTimeAsync(0)
}

const status = () => handlers.get('updates:get-status')!()
const check = () => handlers.get('updates:check')!()

it('replays an update found before the renderer subscribed and only announces newer versions', async () => {
  request.mockResolvedValueOnce(release('1.0.1'))
  await start()
  expect(status()).toMatchObject({ state: 'available', version: '1.0.1' })
  request.mockResolvedValueOnce(new Response(null, { status: 304 }))
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[1][1]?.headers).toMatchObject({ 'If-None-Match': '1.0.1' })
  request.mockResolvedValueOnce(release('1.0.1'))
  await check()
  expect(send).toHaveBeenCalledTimes(1)
  request.mockResolvedValueOnce(release('1.0.2'))
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(send).toHaveBeenCalledTimes(2)
  expect(status()).toMatchObject({ state: 'available', version: '1.0.2' })
})

it('shares the boot request, throttles focus and checks on wake', async () => {
  let finish!: (response: Response) => void
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await start()
  const result = check()
  app.emit('browser-window-focus')
  expect(request).toHaveBeenCalledTimes(1)
  finish(release('1.0.0'))
  expect(await result).toBe('current')
  app.emit('browser-window-focus')
  expect(request).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(120_000)
  request.mockResolvedValueOnce(release('1.0.1'))
  powerMonitor.emit('resume')
  app.emit('browser-window-focus')
  await vi.advanceTimersByTimeAsync(0)
  expect(request).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenCalledOnce()
})

it('reports a failed manual check without emitting a download error and can retry', async () => {
  request.mockRejectedValueOnce(new Error('offline'))
  await start()
  request.mockResolvedValueOnce(new Response(null, { status: 403 }))
  expect(await check()).toBe('error')
  expect(send).not.toHaveBeenCalled()
  request.mockResolvedValueOnce(release('1.0.0'))
  expect(await check()).toBe('current')
})

it('never interrupts an update in progress with a late response or polling', async () => {
  request.mockResolvedValueOnce(release('1.0.1'))
  await start()
  request.mockResolvedValueOnce(release('1.0.2'))
  const late = check()
  native.emit('download-progress', { percent: 33 })
  await late
  expect(status()).toEqual({ state: 'downloading', percent: 33 })
  native.emit('update-downloaded', { version: '1.0.1' })
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(status()).toEqual({ state: 'downloaded', version: '1.0.1' })
  expect(request).toHaveBeenCalledTimes(2)
})

it('keeps the status API available without contacting GitHub in development', async () => {
  app.isPackaged = false
  await start()
  expect(status()).toBeNull()
  expect(await check()).toBe('disabled')
  expect(request).not.toHaveBeenCalled()
})

it('starts a native download once and permits a retry when the installer is missing', async () => {
  request.mockResolvedValueOnce(release('1.0.1'))
  await start()
  const apply = handlers.get('updates:apply')!
  native.checkForUpdates.mockResolvedValueOnce(null)
  await Promise.all([apply(), apply()])
  expect(native.checkForUpdates).toHaveBeenCalledOnce()
  expect(status()).toMatchObject({ state: 'error' })
  native.checkForUpdates.mockResolvedValueOnce({ downloadPromise: Promise.resolve([]) })
  await apply()
  expect(native.checkForUpdates).toHaveBeenCalledTimes(2)
  native.emit('update-downloaded', { version: '1.0.1' })
  expect(status()).toEqual({ state: 'downloaded', version: '1.0.1' })
})
