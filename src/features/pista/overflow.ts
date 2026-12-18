// PURO: o que ficou fora da faixa do Pista. A faixa quebra linha (flex-wrap) e
// recorta tudo abaixo da 1ª: quem desceu de linha está fora, inteiro, e vira o
// "+N" que abre o seletor. Nada fica cortado pela metade nem pede rolagem.

export interface Box {
  top: number
  bottom: number
}

export interface Item extends Box {
  // Sessões que o item representa: 1 no card, N no chip "↳ N em 2º plano".
  count: number
  waiting: boolean
}

export interface Overflow {
  // Índices, na ordem do DOM, dos cards e dos chips agregados que ficaram fora.
  cards: number[]
  groups: number[]
  // Sessões fora: os cards mais as filhas dos chips agregados fora.
  count: number
  // Alguma das que ficaram fora espera você.
  waiting: boolean
}

export const NO_OVERFLOW: Overflow = { cards: [], groups: [], count: 0, waiting: false }

// Começa abaixo da borda de baixo da faixa = está numa linha que a faixa não
// mostra. O vão entre linhas é maior que a faixa, então nem no meio da animação
// de altura uma linha de baixo chega perto da borda (folga de 1px de arredondamento).
export function isOutside(track: Box, item: Box): boolean {
  return item.top > track.bottom + 1
}

export function overflowOf(track: Box, cards: Item[], groups: Item[]): Overflow {
  const outside = (list: Item[]) => list.flatMap((item, i) => (isOutside(track, item) ? [i] : []))
  const outCards = outside(cards)
  const outGroups = outside(groups)
  const out = [...outCards.map((i) => cards[i]), ...outGroups.map((i) => groups[i])]
  return {
    cards: outCards,
    groups: outGroups,
    count: out.reduce((sum, item) => sum + item.count, 0),
    waiting: out.some((item) => item.waiting),
  }
}

export function sameOverflow(a: Overflow, b: Overflow): boolean {
  return (
    a.count === b.count &&
    a.waiting === b.waiting &&
    a.cards.join() === b.cards.join() &&
    a.groups.join() === b.groups.join()
  )
}
