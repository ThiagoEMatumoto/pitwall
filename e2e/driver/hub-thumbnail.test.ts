import { expect, it } from 'vitest'
import { editorThumbnailVisible } from './hub-thumbnail'

it('mantém o mínimo de 50% no panorama e distingue quadro de conteúdo do frame', () => {
  const png = {
    prefixo: 'data:image/png;base64,',
    w: 480,
    h: 300,
    transparentePct: 0,
    alturaConteudo: 150,
  }
  expect(editorThumbnailVisible(png, false)).toBe(true)
  expect(editorThumbnailVisible({ ...png, alturaConteudo: 149 }, false)).toBe(false)
  expect(editorThumbnailVisible({ ...png, alturaConteudo: 130 }, true)).toBe(true)
  expect(editorThumbnailVisible({ ...png, alturaConteudo: 27 }, true)).toBe(false)
  expect(editorThumbnailVisible({ ...png, transparentePct: 1 }, false)).toBe(false)
})
