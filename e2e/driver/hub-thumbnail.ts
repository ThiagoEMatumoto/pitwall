// A dimensão geométrica é coberta pelo teste de thumbnailFrame. Aqui medimos
// os pixels desenhados. Um frame do Excalidraw pode ter margem interna: no
// Pipeline a faixa superior fica sem traço até o título "Dados". Exigir pelo
// menos 80% de altura útil no quadro mínimo (150 px) para cenas com frames.
// O panorama de cadastro que regrediu para 480 × 27 continua exigindo 50%.
export function editorThumbnailVisible(result: unknown, hasFrame: boolean): boolean {
  const p = result as {
    prefixo: string
    w: number
    h: number
    transparentePct: number
    alturaConteudo: number
  } | null
  if (!p || p.prefixo !== 'data:image/png;base64,' || p.w !== 480 || p.h !== 300) return false
  const minHeight = (p.h / 2) * (hasFrame ? 0.8 : 1)
  return p.transparentePct === 0 && p.alturaConteudo >= minHeight
}
