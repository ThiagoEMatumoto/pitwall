import { describe, expect, it } from 'vitest'
import { createIntroSound, DUM, TA, TA_DUM_GAP_S } from './intro-sound'

type Call = [string, ...number[]]

class FakeParam {
  value = 0
  calls: Call[] = []
  setValueAtTime(v: number, t: number) {
    this.calls.push(['set', v, t])
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.calls.push(['linear', v, t])
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    this.calls.push(['exp', v, t])
  }
  cancelScheduledValues(t: number) {
    this.calls.push(['cancel', t])
  }
}

class FakeNode {
  connect() {}
}

class FakeOsc extends FakeNode {
  type = 'sine'
  frequency = new FakeParam()
  startAt: number | null = null
  stopAt: number | null = null
  start(t: number) {
    this.startAt = t
  }
  stop(t: number) {
    this.stopAt = t
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam()
}

class FakeFilter extends FakeNode {
  type = 'lowpass'
  frequency = new FakeParam()
}

function fakeAudio(state: AudioContextState = 'running') {
  const made = { contexts: [] as FakeContext[] }
  class FakeContext {
    state = state
    currentTime = 5
    destination = new FakeNode()
    oscillators: FakeOsc[] = []
    gains: FakeGain[] = []
    closed = false
    constructor() {
      made.contexts.push(this)
    }
    createGain() {
      const g = new FakeGain()
      this.gains.push(g)
      return g
    }
    createOscillator() {
      const o = new FakeOsc()
      this.oscillators.push(o)
      return o
    }
    createBiquadFilter() {
      return new FakeFilter()
    }
    close() {
      this.closed = true
      return Promise.resolve()
    }
  }
  return { Ctor: FakeContext as unknown as typeof AudioContext, made }
}

describe('createIntroSound', () => {
  it('sem Web Audio, a intro fica muda', () => {
    expect(createIntroSound(undefined)).toBeNull()
  })

  it('construtor que falha (sem dispositivo de áudio) também fica mudo', () => {
    const Broken = function () {
      throw new Error('no device')
    } as unknown as typeof AudioContext
    expect(createIntroSound(Broken)).toBeNull()
  })

  it('o "ta" e o "dum" saem agendados de uma vez, com o intervalo do próprio som', () => {
    const { Ctor, made } = fakeAudio()
    createIntroSound(Ctor)!.play()
    const ctx = made.contexts[0]
    const starts = [...new Set(ctx.oscillators.map((o) => o.startAt))]
    expect(ctx.oscillators).toHaveLength(TA.partials.length + DUM.partials.length)
    expect(starts).toHaveLength(2)
    expect(starts[0]).toBeGreaterThan(ctx.currentTime)
    expect(starts[1]! - starts[0]!).toBeCloseTo(TA_DUM_GAP_S)
    for (const o of ctx.oscillators) expect(o.stopAt!).toBeGreaterThan(o.startAt!)
  })

  it('o "dum" cai da nota acima até a fundamental', () => {
    const { Ctor, made } = fakeAudio()
    createIntroSound(Ctor)!.play()
    const fundamental = made.contexts[0].oscillators[TA.partials.length]
    expect(fundamental.frequency.calls[0][1]).toBeCloseTo(DUM.freq * DUM.pitchDrop!.from)
    expect(fundamental.frequency.calls[1]).toEqual(['exp', DUM.freq, expect.any(Number)])
  })

  it('toca uma vez só', () => {
    const { Ctor, made } = fakeAudio()
    const sound = createIntroSound(Ctor)!
    expect(sound.play()).toBe('played')
    expect(sound.play()).toBe('repeat')
    expect(made.contexts[0].oscillators).toHaveLength(TA.partials.length + DUM.partials.length)
  })

  it('contexto suspenso não toca atrasado', () => {
    const { Ctor, made } = fakeAudio('suspended')
    expect(createIntroSound(Ctor)!.play()).toBe('suspended')
    expect(made.contexts[0].oscillators).toHaveLength(0)
  })

  it('fadeOut leva o volume geral a zero no tempo pedido', () => {
    const { Ctor, made } = fakeAudio()
    const sound = createIntroSound(Ctor)!
    sound.play()
    sound.fadeOut(300)
    const master = made.contexts[0].gains[0]
    expect(master.gain.calls.at(-1)).toEqual(['linear', 0, 5.3])
  })

  it('o fade da saída não adia o silêncio que o pulo já agendou', () => {
    const { Ctor, made } = fakeAudio()
    const sound = createIntroSound(Ctor)!
    sound.play()
    const ctx = made.contexts[0]
    const master = ctx.gains[0]
    sound.fadeOut(150)
    ctx.currentTime = 5.06
    sound.fadeOut(200)
    expect(master.gain.calls.filter((c) => c[0] === 'linear')).toEqual([['linear', 0, 5.15]])
  })

  it('dispose fecha o contexto', () => {
    const { Ctor, made } = fakeAudio()
    createIntroSound(Ctor)!.dispose()
    expect(made.contexts[0].closed).toBe(true)
  })
})
