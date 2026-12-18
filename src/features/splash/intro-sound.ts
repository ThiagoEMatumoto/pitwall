// O "ta-dum" da intro: duas notas sintetizadas no Web Audio, sem arquivo de som.
// As duas saem agendadas de uma vez no relógio do áudio, que roda fora da thread
// principal: um quadro atrasado não desalinha o "dum". O intervalo entre as notas
// é do próprio som; a cena só dá a largada (Splash.tsx).

export const TA_DUM_GAP_S = 0.22
const MASTER_GAIN = 0.35
// Folga para o agendamento não cair num instante que o áudio já passou.
const SCHEDULE_AHEAD_S = 0.01
const SILENCE = 0.0001

interface Overtone {
  ratio: number
  gain: number
  type: OscillatorType
}

export interface Voice {
  freq: number
  partials: Overtone[]
  attackS: number
  decayS: number
  peak: number
  // Começa um pouco acima e cai até a nota: o "baque" do dum.
  pitchDrop?: { from: number; overS: number }
  lowpassHz?: number
}

// "ta": um toque curto e claro (Mi 5).
export const TA: Voice = {
  freq: 659.25,
  partials: [
    { ratio: 1, gain: 1, type: 'sine' },
    { ratio: 2, gain: 0.25, type: 'sine' },
  ],
  attackS: 0.005,
  decayS: 0.18,
  peak: 0.22,
}

// "dum": grave e quente, com a quinta e a oitava por cima (Lá 2).
export const DUM: Voice = {
  freq: 110,
  partials: [
    { ratio: 1, gain: 1, type: 'sine' },
    { ratio: 2, gain: 0.5, type: 'triangle' },
    { ratio: 3, gain: 0.18, type: 'sine' },
  ],
  attackS: 0.012,
  decayS: 1.3,
  peak: 0.4,
  pitchDrop: { from: 1.04, overS: 0.07 },
  lowpassHz: 2400,
}

// repeat: já tinha tocado (o som sai uma vez só).
export type PlayResult = 'played' | 'suspended' | 'repeat'

export interface IntroSound {
  play(): PlayResult
  fadeOut(ms: number): void
  dispose(): void
}

function scheduleVoice(ctx: AudioContext, out: AudioNode, voice: Voice, at: number): void {
  const env = ctx.createGain()
  env.gain.setValueAtTime(SILENCE, at)
  env.gain.exponentialRampToValueAtTime(voice.peak, at + voice.attackS)
  env.gain.exponentialRampToValueAtTime(SILENCE, at + voice.attackS + voice.decayS)
  let tail: AudioNode = env
  if (voice.lowpassHz) {
    const lowpass = ctx.createBiquadFilter()
    lowpass.type = 'lowpass'
    lowpass.frequency.value = voice.lowpassHz
    env.connect(lowpass)
    tail = lowpass
  }
  tail.connect(out)

  const end = at + voice.attackS + voice.decayS + 0.05
  for (const p of voice.partials) {
    const osc = ctx.createOscillator()
    osc.type = p.type
    const freq = voice.freq * p.ratio
    if (voice.pitchDrop) {
      osc.frequency.setValueAtTime(freq * voice.pitchDrop.from, at)
      osc.frequency.exponentialRampToValueAtTime(freq, at + voice.pitchDrop.overS)
    } else {
      osc.frequency.setValueAtTime(freq, at)
    }
    const level = ctx.createGain()
    level.gain.value = p.gain
    osc.connect(level)
    level.connect(env)
    osc.start(at)
    osc.stop(end)
  }
}

// null quando não há Web Audio: a intro segue muda.
export function createIntroSound(
  Ctor: typeof AudioContext | undefined = globalThis.AudioContext,
): IntroSound | null {
  if (!Ctor) return null
  let ctx: AudioContext
  try {
    ctx = new Ctor({ latencyHint: 'interactive' })
  } catch {
    return null
  }
  const master = ctx.createGain()
  master.gain.value = MASTER_GAIN
  master.connect(ctx.destination)
  let played = false
  let fadeEndS = Infinity

  return {
    play() {
      if (played) return 'repeat'
      played = true
      // Suspenso (política de autoplay): só tocaria depois, fora do tempo da cena.
      if (ctx.state !== 'running') return 'suspended'
      const at = ctx.currentTime + SCHEDULE_AHEAD_S
      scheduleVoice(ctx, master, TA, at)
      scheduleVoice(ctx, master, DUM, at + TA_DUM_GAP_S)
      return 'played'
    },
    fadeOut(ms) {
      const now = ctx.currentTime
      const end = now + ms / 1000
      // O pulo agenda 150ms e, logo depois, a saída pede 200ms: refazer a rampa a
      // partir do valor atual adiaria o silêncio que o pulo prometeu.
      if (end >= fadeEndS) return
      fadeEndS = end
      master.gain.cancelScheduledValues(now)
      master.gain.setValueAtTime(master.gain.value, now)
      master.gain.linearRampToValueAtTime(0, end)
    },
    dispose() {
      void ctx.close().catch(() => undefined)
    },
  }
}
