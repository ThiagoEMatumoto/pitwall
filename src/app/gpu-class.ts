import { gpuApi } from '@/lib/ipc'

// O material floating (tokens.css) usa backdrop-filter; sem aceleração de GPU o
// blur roda na CPU a cada quadro. html.gpu-off troca o vidro por fundo sólido.
// Vale hwAccelDisabled (o que está em vigor neste processo), não a pref, que só
// aplica no próximo boot — mesmo critério do Terminal para o WebGL.
export async function applyGpuClass(): Promise<void> {
  try {
    const status = await gpuApi.status()
    document.documentElement.classList.toggle('gpu-off', status.hwAccelDisabled)
  } catch (err) {
    console.warn('[gpu] sem gpu:status; o material floating mantém o blur:', String(err))
  }
}
