import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { perfMark } from '@/lib/perf-probe'
import { onSteadyFrames } from './steady-frames'
import type { IntroVariant } from '../../../shared/boot-prefs'
import './Splash.css'
import './intro-lights.css'
import './intro-streaks.css'

// full: a abertura inteira. lite: GPU desligada (raster em software), só a marca
// e o wordmark. reduced: prefers-reduced-motion, só um fade.
export type SplashMode = 'full' | 'lite' | 'reduced'

interface Props {
  variant: IntroVariant
  mode: SplashMode
  // O app já montou e pintou por baixo: a saída só começa com ele pronto, senão
  // revelaria uma tela vazia.
  appReady: boolean
  onEnded: () => void
  onGone: () => void
}

// A coreografia inteira vive no CSS (uma linha do tempo de delays, no compositor);
// o fim é o animationend do .spl-clock. Estes tetos só cobrem o evento que não
// chega (animações suspensas), para a intro nunca prender a tela.
const CLOCK_FALLBACK_MS = 3_500
const EXIT_FALLBACK_MS = 700
// A cena só entra (e as animações nascem) quando a janela apresenta quadros no
// ritmo: até lá, só o fundo. Inserir em vez de pausar: animation-play-state
// alternado fez o animationend do relógio chegar no 1º quadro.
const START_CEILING_MS = 400

export const Splash = memo(function Splash({ variant, mode, appReady, onEnded, onGone }: Props) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [running, setRunning] = useState(false)
  const [ended, setEnded] = useState(false)
  const leaving = ended && appReady

  useEffect(() => onSteadyFrames(() => setRunning(true), START_CEILING_MS), [])
  useEffect(() => {
    if (running) perfMark('intro-start')
  }, [running])
  useEffect(() => {
    if (!ended) return
    perfMark('intro-end')
    onEnded()
  }, [ended, onEnded])

  // finish() leva cada animação ao quadro final: pular cai no mesmo estado do fim
  // natural, e a saída segue igual.
  const endBy = useCallback((why: string) => {
    perfMark(`intro-end-by:${why}`)
    setEnded(true)
  }, [])
  const skip = useCallback(
    (why: string) => {
      rootRef.current?.getAnimations?.({ subtree: true }).forEach((a) => a.finish())
      endBy(why)
    },
    [endBy],
  )

  // Qualquer tecla pula, sem vazar para o app (que monta no fim da intro).
  useEffect(() => {
    if (leaving) return
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      skip(`key:${e.key}:${e.code}:${e.isTrusted}`)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [leaving, skip])

  useEffect(() => {
    if (!running || ended) return
    const t = setTimeout(() => endBy('fallback'), CLOCK_FALLBACK_MS)
    return () => clearTimeout(t)
  }, [running, ended, endBy])

  const gone = useCallback(() => {
    perfMark('intro-gone')
    onGone()
  }, [onGone])

  useEffect(() => {
    if (!leaving) return
    perfMark('intro-leave')
    const t = setTimeout(gone, EXIT_FALLBACK_MS)
    return () => clearTimeout(t)
  }, [leaving, gone])

  const full = mode === 'full'

  return (
    <div
      ref={rootRef}
      className="spl"
      data-variant={variant}
      data-mode={mode}
      data-leaving={leaving || undefined}
      onPointerDown={
        leaving ? undefined : (e) => skip(`pointer:${e.pointerType}:${e.isTrusted}`)
      }
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === 'opacity') gone()
      }}
      aria-hidden
    >
      <div className="spl-drag" />
      {running && <Scene variant={variant} full={full} />}
      {running && <span
          className="spl-clock"
          onAnimationEnd={(e) =>
            endBy(`clock:${e.animationName}:${Math.round(e.elapsedTime * 1000)}`)
          }
        />}
    </div>
  )
})

function Scene({ variant, full }: { variant: IntroVariant; full: boolean }) {
  return (
    <div className="spl-stage">
      {full && <div className="spl-aura" />}
      {full && variant === 'lights' && <StartLights />}
      {full && variant === 'streaks' && <LightStreaks />}
      {full && <div className="spl-bloom" />}
      <div className="spl-lockup">
        <div className="spl-lockup-depth">
          <div className="spl-mark">
            {full && <span className="spl-dot-glow" />}
            <span className="spl-wall spl-wall-l" />
            <span className="spl-wall spl-wall-r" />
            <span className="spl-dot" />
          </div>
          <div className="spl-word">
            Pitwall
            {full && (
              <span className="spl-shine">
                <span className="spl-shine-text">Pitwall</span>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

const LAMPS = [0, 1, 2, 3, 4]

// Variante A: as 5 luzes de largada acendem uma a uma e apagam juntas; o logo
// nasce no "lights out".
function StartLights() {
  return (
    <>
      <div className="spl-gantry">
        <div className="spl-gantry-recede">
          <div className="spl-lenses">
            {LAMPS.map((i) => (
              <span key={i} className="spl-lens" />
            ))}
          </div>
          <div className="spl-lamps">
            {LAMPS.map((i) => (
              <span key={i} className="spl-lamp" style={{ '--i': i } as CSSProperties}>
                <span className="spl-lamp-glow" />
                <span className="spl-lamp-core" />
              </span>
            ))}
          </div>
        </div>
      </div>
      <span className="spl-launch" />
    </>
  )
}

// Variante B: rastros de farol convergem em V para o centro e viram os muros do
// logo. Cada faixa sai espelhada dos dois lados; as finas e apagadas são as
// distantes, por isso mais lentas (paralaxe).
const STREAKS = [
  { angle: 0, thickness: 2, durationMs: 700, opacity: 1 },
  { angle: 4, thickness: 1, durationMs: 820, opacity: 0.7 },
  { angle: 8, thickness: 1.5, durationMs: 760, opacity: 0.55 },
  { angle: 13, thickness: 1, durationMs: 900, opacity: 0.4 },
]

function LightStreaks() {
  return (
    <>
      {STREAKS.flatMap((s, i) =>
        [1, -1].map((side) => (
          <span
            key={`${i}:${side}`}
            className="spl-lane"
            style={
              {
                '--angle': `${s.angle * side}deg`,
                '--side': side,
                opacity: s.opacity,
              } as CSSProperties
            }
          >
            <span
              className="spl-streak"
              style={{ height: s.thickness, '--dur': `${s.durationMs}ms` } as CSSProperties}
            />
          </span>
        )),
      )}
      <span className="spl-horizon" />
    </>
  )
}
