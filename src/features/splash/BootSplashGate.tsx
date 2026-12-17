import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { markBootSettled } from './boot-sequence'
import { Splash, type SplashMode } from './Splash'
import { onSteadyFrames } from './steady-frames'
import type { IntroVariant } from '../../../shared/boot-prefs'

interface Intro {
  variant: IntroVariant
  mode: SplashMode
}

// Reload e recuperação de crash recarregam a mesma janela com o mesmo argv; a
// sessionStorage vive enquanto a janela existir, então a marca segura a intro só
// na 1ª carga.
const INTRO_PLAYED_KEY = 'pitwall:intro-played'
const APP_SETTLE_CEILING_MS = 700

// window.api.boot chega síncrono do main (shared/boot-prefs.ts): a decisão sai
// no 1º render, sem cobertura nem espera de IPC.
function resolveIntro(): Intro | null {
  const boot = window.api?.boot
  if (!boot?.showIntro || sessionStorage.getItem(INTRO_PLAYED_KEY)) return null
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  const mode: SplashMode = reduced ? 'reduced' : boot.gpuOff ? 'lite' : 'full'
  return { variant: boot.introVariant, mode }
}

// Avisa quando a árvore do app já está no DOM (effect = depois do commit).
function Mounted({ children, onMounted }: { children: ReactNode; onMounted: () => void }) {
  useEffect(onMounted, [onMounted])
  return <>{children}</>
}

export function BootSplashGate({ children }: { children: ReactNode }) {
  const [intro] = useState(resolveIntro)
  const [introEnded, setIntroEnded] = useState(intro === null)
  const [appReady, setAppReady] = useState(false)
  const [appSettled, setAppSettled] = useState(false)
  const [splashOn, setSplashOn] = useState(intro !== null)

  useEffect(() => {
    if (intro) sessionStorage.setItem(INTRO_PLAYED_KEY, '1')
  }, [intro])

  // O app só monta quando a intro termina (fim natural ou pulo), com ela parada
  // no quadro final. Montado durante a animação, ele dispara na mesma hora o IPC
  // de boot (restore, PTYs, métricas, grafo de sessões), e no Wayland quem entrega
  // os quadros ao compositor do sistema é a thread principal do processo main:
  // cada handler longo lá congela a intro inteira, por mais que ela rode no
  // compositor do Chromium. O fade de saída só começa com o app pintado e a
  // rajada de IPC da montagem já passada (quadros estáveis de novo).
  useEffect(() => {
    if (!intro || !introEnded || !appReady) return
    return onSteadyFrames(() => setAppSettled(true), APP_SETTLE_CEILING_MS)
  }, [intro, introEnded, appReady])

  const onAppMounted = useCallback(() => {
    if (!intro) markBootSettled()
    setAppReady(true)
  }, [intro])
  const onIntroEnded = useCallback(() => setIntroEnded(true), [])
  const onSplashGone = useCallback(() => {
    markBootSettled()
    setSplashOn(false)
  }, [])

  return (
    <>
      {introEnded && <Mounted onMounted={onAppMounted}>{children}</Mounted>}
      {splashOn && intro && (
        <Splash
          variant={intro.variant}
          mode={intro.mode}
          appReady={appSettled}
          onEnded={onIntroEnded}
          onGone={onSplashGone}
        />
      )}
    </>
  )
}
