// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import {
  cancelBatonConnection,
  finishCodexTerminalResume,
  markBatonReady,
  trackCodexTerminalResume,
  waitForBatonClient,
} from './readiness'

afterEach(() => {
  vi.useRealTimers()
})

it('ignora outro cliente e não transfere só porque a PTY continua aberta', async () => {
  vi.useFakeTimers()
  const ready = waitForBatonClient('nova', () => true)
  markBatonReady('antiga')
  const failed = expect(ready).rejects.toThrow('5 minutos')
  await vi.advanceTimersByTimeAsync(300_000)
  await failed
  markBatonReady('nova')
  expect(vi.getTimerCount()).toBe(0)
})

it('preserva os vínculos quando a CLI sai durante o login', async () => {
  vi.useFakeTimers()
  let running = true
  const ready = waitForBatonClient('nova', () => running)
  await vi.advanceTimersByTimeAsync(2000)
  running = false
  const failed = expect(ready).rejects.toThrow('encerrou')
  await vi.advanceTimersByTimeAsync(250)
  await failed
  expect(vi.getTimerCount()).toBe(0)
})

it('tracks late terminal connections independently of the leadership timeout', async () => {
  vi.useFakeTimers()
  trackCodexTerminalResume('late')
  trackCodexTerminalResume('interrupted')
  const timedOut = expect(waitForBatonClient('late', () => true)).rejects.toThrow('5 minutos')
  await vi.advanceTimersByTimeAsync(300_000)
  await timedOut
  markBatonReady('late')
  expect(finishCodexTerminalResume('late')).toBe(false)
  expect(finishCodexTerminalResume('interrupted')).toBe(true)
  expect(finishCodexTerminalResume('interrupted')).toBe(false)
})

it('permite confirmar a pasta depois de 30s e recusa cancelar uma transferência concluída', async () => {
  vi.useFakeTimers()
  const ready = waitForBatonClient('codex', () => true)
  await vi.advanceTimersByTimeAsync(65_000)
  markBatonReady('codex')
  await ready
  expect(cancelBatonConnection('codex')).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('cancelar só afeta a sucessora em espera e uma conexão tardia não muda o resultado', async () => {
  vi.useFakeTimers()
  const ready = waitForBatonClient('nova', () => true)
  expect(cancelBatonConnection('origem')).toBe(false)
  expect(cancelBatonConnection('nova')).toBe(true)
  markBatonReady('nova')
  await expect(ready).rejects.toThrow('cancelada')
  expect(vi.getTimerCount()).toBe(0)
})
