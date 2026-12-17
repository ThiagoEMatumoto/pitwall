import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './app/App'
import { applyGpuClass } from './app/gpu-class'
import { applyThemePref } from './app/useTheme'
import { loadKeyboardLayoutLabels } from './lib/keybindings'
import { startPerfProbe } from './lib/perf-probe'
import './index.css'

// Warm-up das fontes bundladas já no boot do renderer. JetBrains Mono destrava
// o gate de open do Terminal; Schibsted Grotesk é a fonte de UI (evita reflow
// da interface quando a família da marca termina de carregar).
void document.fonts.load('16px "JetBrains Mono"')
void document.fonts.load('400 16px "Schibsted Grotesk"')
void document.fonts.load('600 16px "Schibsted Grotesk"')
void document.fonts.load('700 16px "Schibsted Grotesk"')
// Rótulos dos atalhos no layout do teclado (ABNT2: Ctrl+' em vez de Ctrl+`).
void loadKeyboardLayoutLabels()
startPerfProbe()
// Tema antes do 1º render: a intro já pinta com o accent do usuário (o App relê
// a pref por IPC depois e cobre um reload com tema trocado).
applyThemePref(window.api?.boot?.theme)
// Sem GPU o vidro dos materiais vira sólido (html.gpu-off, ver tokens.css).
applyGpuClass(window.api?.boot?.gpuOff)

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
