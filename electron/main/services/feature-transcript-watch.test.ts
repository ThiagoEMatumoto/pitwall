// @vitest-environment node
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FeatureTranscriptWatch } from './feature-transcript-watch'

const state = vi.hoisted(() => ({
  read: vi.fn<(path: string) => Promise<string>>(),
  prompt: vi.fn<(id: string) => string | null>(),
  watch: vi.fn(),
}))
vi.mock('chokidar', () => ({ default: { watch: state.watch } }))
vi.mock('./session-activity', () => ({ readTail: state.read }))
vi.mock('./session-purpose', () => ({ retryFirstPrompt: state.prompt }))

describe('mudanças de feature dirigidas pelo transcript', () => {
  const events = Object.assign(new EventEmitter(), {
    add: vi.fn(), unwatch: vi.fn(), close: vi.fn(),
  })
  const changed = vi.fn()
  let signals: FeatureTranscriptWatch
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    state.watch.mockReturnValue(events)
    state.prompt.mockReturnValue('pending')
    state.read.mockResolvedValue('{"gitBranch":"main"}')
    signals = new FeatureTranscriptWatch(changed)
  })
  afterEach(() => {
    signals.retain(new Set())
    events.removeAllListeners()
    vi.useRealTimers()
  })
  it('não trabalha em repouso e só avisa ao mudar de branch', async () => {
    signals.update('id', '/a', 'main', false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.read).not.toHaveBeenCalled()
    for (let i = 0; i < 50; i++) events.emit('change', '/a')
    await vi.advanceTimersByTimeAsync(500)
    expect(state.read).toHaveBeenCalledTimes(1)
    expect(changed).not.toHaveBeenCalled()
    state.read.mockResolvedValue('{"gitBranch":"feat/pista"}')
    events.emit('change', '/a')
    await vi.advanceTimersByTimeAsync(500)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(state.prompt).not.toHaveBeenCalled()
  })
  it('primeiro prompt anterior à cauda ainda acorda a resolução e só uma vez', async () => {
    signals.update('id', '/a', 'main', true)
    state.prompt.mockReturnValue('found')
    events.emit('add', '/a')
    await vi.advanceTimersByTimeAsync(500)
    events.emit('change', '/a')
    await vi.advanceTimersByTimeAsync(500)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(state.prompt).toHaveBeenCalledTimes(1)
  })
  it('um prefixo cheio sem pedido não é relido a cada token', async () => {
    signals.update('id', '/a', 'main', true)
    state.prompt.mockReturnValue('full')
    events.emit('add', '/a')
    await vi.advanceTimersByTimeAsync(500)
    signals.update('id', '/a', 'main', true)
    events.emit('change', '/a')
    await vi.advanceTimersByTimeAsync(500)
    expect(state.prompt).toHaveBeenCalledTimes(1)
    expect(changed).not.toHaveBeenCalled()
  })
  it('relê após uma alteração concorrente e ignora leituras de sessões encerradas', async () => {
    let finish!: (s: string) => void
    state.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    signals.update('id', '/a', 'main', false)
    events.emit('change', '/a')
    await vi.advanceTimersByTimeAsync(500)
    events.emit('change', '/a')
    finish('{"gitBranch":"main"}')
    await vi.advanceTimersByTimeAsync(500)
    expect(state.read).toHaveBeenCalledTimes(2)
    state.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    events.emit('change', '/a')
    await vi.advanceTimersByTimeAsync(500)
    signals.retain(new Set())
    finish('{"gitBranch":"feat/done"}')
    await vi.advanceTimersByTimeAsync(500)
    expect(changed).not.toHaveBeenCalled()
    expect(events.unwatch).toHaveBeenCalledWith('/a')
    expect(events.close).toHaveBeenCalledOnce()
  })
})
