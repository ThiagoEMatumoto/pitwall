import { useEffect, useState } from 'react'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { AppShell } from './AppShell'
import { useProjects } from '@/features/projects/useProjects'
import { WelcomeDialog } from '@/features/settings/WelcomeDialog'
import { MinimalTitleBar } from '@/features/titlebar/TitleBar'
import { BootSplashGate, whenBootIdle } from '@/features/splash'
import { vaultApi } from '@/lib/ipc'
import { perfMark } from '@/lib/perf-probe'
import { useAppStore } from '@/store/appStore'
import { loadAndApplyTheme } from './useTheme'

export default function App() {
  const { projects } = useProjects()
  const [vaultConfigured, setVaultConfigured] = useState<boolean | null>(null)
  const [restored, setRestored] = useState(false)
  const activeProjectId = useAppStore((s) => s.activeProjectId)
  const setActiveProject = useAppStore((s) => s.setActiveProject)

  useEffect(() => {
    void loadAndApplyTheme()
  }, [])

  useEffect(() => {
    void vaultApi.isConfigured().then(setVaultConfigured)
  }, [])

  useEffect(() => {
    void useAppStore
      .getState()
      .initActiveProject()
      .then(async () => {
        setRestored(true)
        // PTYs, xterm e painéis só depois do app montado e de uma folga do main
        // thread: a intro (ou o app recém-pintado) não divide o frame com eles.
        await whenBootIdle()
        perfMark('restore-start')
        return useAppStore.getState().restoreWorkspace()
      })
  }, [])

  useEffect(() => {
    if (!restored) return
    if (activeProjectId && !projects.some((p) => p.id === activeProjectId)) {
      setActiveProject(null)
      return
    }
    if (!activeProjectId && projects.length > 0) {
      setActiveProject(projects[0].id)
    }
  }, [projects, activeProjectId, restored, setActiveProject])

  return (
    <BootSplashGate>
      {/* A toolbar mora no AppShell (coluna à direita da sidebar); sem o shell,
          a janela sem moldura ainda precisa de arrastar e dos controles: na
          boas-vindas e no fallback, se o próprio shell quebrar no render. */}
      <div className="flex h-full flex-col">
        {vaultConfigured === false && <MinimalTitleBar />}
        <div className="min-h-0 flex-1">
          <ErrorBoundary header={vaultConfigured === false ? undefined : <MinimalTitleBar />}>
            {vaultConfigured === false ? (
              <WelcomeDialog onDone={() => setVaultConfigured(true)} />
            ) : (
              <AppShell />
            )}
          </ErrorBoundary>
        </div>
      </div>
    </BootSplashGate>
  )
}
