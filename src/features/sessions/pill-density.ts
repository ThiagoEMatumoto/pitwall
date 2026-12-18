import type { PanelTier } from './use-panel-tier'

// Regra ÚNICA de densidade dos controles da barra do composer, idêntica nos seis
// (Modelo, Esforço, Permissão, Voz, Resumir, Resumo auto):
//   wide   → rótulo completo + caret;
//   mid    → rótulo curto, sem caret;
//   narrow → só o ícone — e aí o valor PRECISA migrar pro title/aria-label, senão
//            o controle fica mudo pra quem usa leitor de tela.
export function pillDensity(tier: PanelTier) {
  return {
    pad: tier === 'wide' ? 'px-g2' : 'px-g1',
    showCaret: tier === 'wide',
    showLabel: tier !== 'narrow',
  }
}

// Forma ÚNICA dos controles da barra, que mora dentro da superfície do composer:
// pílula com fio hairline. Nos Buttons (ghost/destructive) o utilitário vence a
// borda transparente da variante.
export const TOOLBAR_PILL = 'rounded-full border-[var(--color-hairline)]'
