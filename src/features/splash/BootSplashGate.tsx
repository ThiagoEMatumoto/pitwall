import { startTransition, useCallback, useEffect, useState, type ReactNode } from 'react'
import { markAppMounted } from './boot-sequence'
import { Splash, type SplashMode } from './Splash'
import type { IntroVariant } from '../../../shared/boot-prefs'

interface Intro {
  variant: IntroVariant
  mode: SplashMode
}

// Reload e recuperação de crash recarregam a mesma janela com o mesmo argv; a
// sessionStorage vive enquanto a janela existir, então a marca segura a intro só
// na 1ª carga.
const INTRO_PLAYED_KEY = 'pitwall:intro-played'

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
  const [appOn, setAppOn] = useState(intro === null)
  const [appReady, setAppReady] = useState(false)
  const [splashOn, setSplashOn] = useState(intro !== null)

  useEffect(() => {
    if (intro) sessionStorage.setItem(INTRO_PLAYED_KEY, '1')
  }, [intro])

  // O app só entra depois que o 1º frame da intro pintou (2 rAF), e em
  // transition: o React fatia o render em vez de ocupar o main thread num bloco.
  useEffect(() => {
    if (appOn) return
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => startTransition(() => setAppOn(true)))
    })
    return () => {
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
    }
  }, [appOn])

  const onAppMounted = useCallback(() => {
    markAppMounted()
    setAppReady(true)
  }, [])
  const onSplashGone = useCallback(() => setSplashOn(false), [])

  return (
    <>
      {appOn && <Mounted onMounted={onAppMounted}>{children}</Mounted>}
      {splashOn && intro && (
        <Splash
          variant={intro.variant}
          mode={intro.mode}
          appReady={appReady}
          onGone={onSplashGone}
        />
      )}
    </>
  )
}
