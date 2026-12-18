// PURO: o que ficou fora da faixa do Pista. A faixa quebra linha (flex-wrap) e
// recorta tudo abaixo da 1ª: quem desceu de linha está fora, inteiro, e vira o
// "+N" que abre o seletor. Nada fica cortado pela metade nem pede rolagem.

export interface Box {
  top: number
  bottom: number
}

// Peso de um item no "+N": 1 sessão no card, N no chip "↳ N em 2º plano".
export interface Weight {
  count: number
  waiting: boolean
}

export interface Item extends Box, Weight {}

// Índices, na ordem do DOM, dos cards e dos chips agregados que ficaram fora. É a
// parte que precisa de medição; o resto do "+N" sai dos dados (summarize).
export interface Outside {
  cards: number[]
  groups: number[]
}

export interface Overflow extends Outside {
  // Sessões fora: os cards mais as filhas dos chips agregados fora.
  count: number
  // Alguma das que ficaram fora espera você.
  waiting: boolean
}

export const NO_OUTSIDE: Outside = { cards: [], groups: [] }
export const NO_OVERFLOW: Overflow = { ...NO_OUTSIDE, count: 0, waiting: false }

// Começa abaixo da borda de baixo da faixa = está numa linha que a faixa não
// mostra. O vão entre linhas é maior que a faixa, então nenhuma linha de baixo
// chega perto da borda (folga de 1px de arredondamento).
export function isOutside(track: Box, item: Box): boolean {
  return item.top > track.bottom + 1
}

export function outsideOf(track: Box, cards: Box[], groups: Box[]): Outside {
  const outside = (list: Box[]) => list.flatMap((item, i) => (isOutside(track, item) ? [i] : []))
  return { cards: outside(cards), groups: outside(groups) }
}

// Índice que a lista nova ainda não tem (a medição é do quadro anterior) não conta.
export function summarize(outside: Outside, cards: Weight[], groups: Weight[]): Overflow {
  const out = [
    ...outside.cards.map((i) => cards[i]),
    ...outside.groups.map((i) => groups[i]),
  ].filter((w): w is Weight => w !== undefined)
  return {
    cards: outside.cards,
    groups: outside.groups,
    count: out.reduce((sum, w) => sum + w.count, 0),
    waiting: out.some((w) => w.waiting),
  }
}

export function overflowOf(track: Box, cards: Item[], groups: Item[]): Overflow {
  return summarize(outsideOf(track, cards, groups), cards, groups)
}

export function sameOutside(a: Outside, b: Outside): boolean {
  return a.cards.join() === b.cards.join() && a.groups.join() === b.groups.join()
}

export function sameOverflow(a: Overflow, b: Overflow): boolean {
  return a.count === b.count && a.waiting === b.waiting && sameOutside(a, b)
}
