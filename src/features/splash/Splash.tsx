import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type AnimationEvent,
  type CSSProperties,
} from 'react'
import { perfMark } from '@/lib/perf-probe'
import { createIntroSound, type IntroSound } from './intro-sound'
import { onSteadyFrames } from './steady-frames'
import './Splash.css'
import './intro-streaks.css'

// full: a abertura inteira. lite: GPU desligada (raster em software), só a marca
// e o wordmark. reduced: prefers-reduced-motion, só um fade.
export type SplashMode = 'full' | 'lite' | 'reduced'

interface Props {
  mode: SplashMode
  // O "ta-dum" (pref app.introSound, desligada por padrão).
  sound: boolean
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
// A cena é pintada no quadro inicial, antes da largada. O relógio entra
// separado só quando a janela estabiliza, para nunca contar o preparo da GPU.
const START_CEILING_MS = 400
// Em monitores de 240 Hz, três intervalos cabem em 13 ms. O primeiro quadro
// da janela no Wayland ainda pode bloquear o compositor logo em seguida.
const START_STABLE_MS = 80
// Quem pula quer silêncio logo; no fim natural o som acompanha o fade da tela.
// O fade da saída termina antes da saída mais curta (240ms no lite e no reduced):
// o contexto fecha quando a intro desmonta, e fechar com som no ar dá estalo.
const SKIP_SOUND_FADE_MS = 150
const LEAVE_SOUND_FADE_MS = 200

// A largada do som: o clarão no full; a entrada do logo no lite e no reduced. No
// full o logo entra 22ms depois do clarão, e o som só toca uma vez.
function isSoundCue(e: AnimationEvent<HTMLDivElement>): boolean {
  return (
    e.animationName === 'spl-flash' ||
    (e.target instanceof Element && e.target.classList.contains('spl-lockup'))
  )
}

export const Splash = memo(function Splash({ mode, sound, appReady, onEnded, onGone }: Props) {
  const rootRef = useRef<HTMLDivElement>(null)
  const soundRef = useRef<IntroSound | null>(null)
  const endedRef = useRef(false)
  const [running, setRunning] = useState(false)
  const [ended, setEnded] = useState(false)
  const leaving = ended && appReady

  // O AudioContext nasce na montagem, com só o fundo na tela: abrir o dispositivo
  // de áudio no meio da cena custaria quadros.
  useEffect(() => {
    if (!sound) return
    const s = createIntroSound()
    soundRef.current = s
    return () => {
      soundRef.current = null
      s?.dispose()
    }
  }, [sound])

  useEffect(() => {
    if (ended) return
    return onSteadyFrames(() => setRunning(true), START_CEILING_MS, START_STABLE_MS)
  }, [ended])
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
  // O motivo vai na marca de perf: separa o fim natural do pulo e do teto.
  const endBy = useCallback((why: 'clock' | 'key' | 'pointer' | 'fallback') => {
    perfMark(`intro-end-by:${why}`)
    endedRef.current = true
    setEnded(true)
  }, [])
  const skip = useCallback(
    (why: 'key' | 'pointer') => {
      endBy(why)
      soundRef.current?.fadeOut(SKIP_SOUND_FADE_MS)
      rootRef.current?.getAnimations?.({ subtree: true }).forEach((a) => a.finish())
    },
    [endBy],
  )

  // Qualquer tecla pula, sem vazar para o app (que monta no fim da intro).
  useEffect(() => {
    // Fica até desmontar: a tecla segurada para pular repete durante o fade e não
    // pode chegar ao app. Tecla nova na saída já é do app.
    const onKey = (e: KeyboardEvent) => {
      if (leaving && !e.repeat) return
      e.preventDefault()
      e.stopPropagation()
      if (!leaving) skip('key')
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
    soundRef.current?.fadeOut(LEAVE_SOUND_FADE_MS)
    const t = setTimeout(gone, EXIT_FALLBACK_MS)
    return () => clearTimeout(t)
  }, [leaving, gone])

  const full = mode === 'full'

  return (
    <div
      ref={rootRef}
      className="spl"
      data-mode={mode}
      data-preparing={!running && !ended ? '' : undefined}
      data-leaving={leaving || undefined}
      onPointerDown={leaving ? undefined : () => skip('pointer')}
      onAnimationStart={(e) => {
        // O finish() do pulo também dispara animationstart nas que nem tinham
        // começado: depois do fim, não é largada.
        if (endedRef.current || !isSoundCue(e)) return
        const played = soundRef.current?.play()
        if (played && played !== 'repeat') perfMark(`intro-sound:${played}`)
      }}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === 'opacity') gone()
      }}
      aria-hidden
    >
      <div className="spl-drag" />
      <Scene full={full} />
      {running && <span className="spl-clock" onAnimationEnd={() => endBy('clock')} />}
    </div>
  )
})

// Rastros de farol convergem em V para o centro e viram os muros do logo; antes,
// outros cruzam a tela inteira. A câmera recua de leve enquanto o logo nasce no
// clarão.
function Scene({ full }: { full: boolean }) {
  return (
    <div className="spl-stage">
      <div className="spl-camera">
        {full && <div className="spl-aura" />}
        {full && <LightStreaks />}
        {full && <div className="spl-flash" />}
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
    </div>
  )
}

// Cada faixa sai espelhada dos dois lados; as finas e apagadas são as distantes,
// por isso mais lentas (paralaxe). core = espessura do núcleo, em px.
const STREAKS = [
  { angle: 0, core: 3, durationMs: 385, opacity: 1 },
  { angle: 4, core: 2, durationMs: 451, opacity: 0.8 },
  { angle: 8, core: 2.5, durationMs: 418, opacity: 0.65 },
  { angle: 13, core: 1.5, durationMs: 495, opacity: 0.5 },
]

// De passagem: cruzam a tela de ponta a ponta em alturas diferentes e saem antes
// da convergência.
const FLYBYS = [
  { y: '-26vh', angle: -3, side: 1, core: 2, delayMs: 61, durationMs: 308, opacity: 0.8 },
  { y: '19vh', angle: 2, side: -1, core: 3, delayMs: 105, durationMs: 297, opacity: 0.9 },
  { y: '-12vh', angle: 1.5, side: -1, core: 1.5, delayMs: 154, durationMs: 308, opacity: 0.55 },
  { y: '31vh', angle: -2, side: 1, core: 2, delayMs: 198, durationMs: 264, opacity: 0.7 },
]

function LightStreaks() {
  return (
    <>
      {FLYBYS.map((f, i) => (
        <span
          key={`f${i}`}
          className="spl-flyby-lane"
          style={
            {
              '--y': f.y,
              '--angle': `${f.angle}deg`,
              '--side': f.side,
              opacity: f.opacity,
            } as CSSProperties
          }
        >
          <span
            className="spl-trail spl-flyby"
            style={
              {
                '--core': `${f.core}px`,
                '--delay': `${f.delayMs}ms`,
                '--dur': `${f.durationMs}ms`,
              } as CSSProperties
            }
          />
        </span>
      ))}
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
              className="spl-trail spl-streak"
              style={{ '--core': `${s.core}px`, '--dur': `${s.durationMs}ms` } as CSSProperties}
            />
          </span>
        )),
      )}
      <span className="spl-horizon" />
    </>
  )
}
