// O material floating (tokens.css) usa backdrop-filter; sem aceleração de GPU o
// blur roda na CPU a cada quadro. html.gpu-off troca o vidro por fundo sólido.
// gpuOff vem de window.api.boot (shared/boot-prefs.ts): é o hwAccelDisabled em
// vigor neste processo, não a pref, e chega síncrono, então o 1º quadro já pinta
// o material certo sem IPC durante a intro.
export function applyGpuClass(gpuOff: boolean | undefined): void {
  document.documentElement.classList.toggle('gpu-off', gpuOff === true)
}
