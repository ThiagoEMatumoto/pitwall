// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { markBatonReady, waitForBatonClient } from './readiness'

afterEach(() => {
  vi.useRealTimers()
})

it('ignora outro cliente e não transfere só porque a PTY continua aberta', async () => {
  vi.useFakeTimers()
  const ready = waitForBatonClient('nova', () => true)
  markBatonReady('antiga')
  const failed = expect(ready).rejects.toThrow('30 s')
  await vi.advanceTimersByTimeAsync(30_000)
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
