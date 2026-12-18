import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio } from '@/lib/contrast'
import { getPreset, type ThemeTokenKey } from '@/lib/themes'

// Abas do dockview no tema Claro. O abyss (dockview.css instalado) deriva os
// fundos da paleta --dv-color-abyss-* e fixa as cores de texto; o src/index.css
// troca as duas por tokens só em :root[data-scheme='light']. A cascata é refeita
// a partir dos dois arquivos: uma cor nova do abyss ou um token trocado que deixe
// uma aba sem contraste quebra aqui.

const AA = 4.5
const LIGHT_SELECTOR = ":root[data-scheme='light'] .dockview-theme-abyss"
const ABYSS_SELECTOR = '.dockview-theme-abyss'

const read = (path: string) =>
  readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
// O mesmo arquivo que o AppShell importa.
const DOCKVIEW_CSS = read('node_modules/dockview/dist/styles/dockview.css')
const INDEX_CSS = read('src/index.css')

const claro = getPreset('paper').tokens

// [seletor, corpo] de cada regra sem chaves aninhadas.
function rules(css: string): [string, string][] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]])
}

function dvDeclarations(css: string, selector: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const [sel, body] of rules(css)) {
    if (sel !== selector) continue
    for (const [, name, value] of body.matchAll(/(--dv-[\w-]+)\s*:\s*([^;]+);/g)) {
      out.set(name, value.replace(/\s+/g, ' ').trim())
    }
  }
  return out
}

// Claro = abyss com as declarações do bloco claro por cima (especificidade maior).
const lightVars = new Map([
  ...dvDeclarations(DOCKVIEW_CSS, ABYSS_SELECTOR),
  ...dvDeclarations(INDEX_CSS, LIGHT_SELECTOR),
])

// Segue var(--dv-…) até um token var(--color-…) do Claro. Cor fixa no caminho
// (white, rgba, hex do abyss) é erro: no claro ela é a cor escura de antes.
function resolveToken(name: string): string {
  const value = lightVars.get(name)
  if (value === undefined) throw new Error(`${name} não está definida`)
  const ref = /^var\( ?(--[\w-]+) ?\)$/.exec(value)
  if (!ref) throw new Error(`${name} = ${value}: cor fixa do abyss, não token do tema`)
  const target = ref[1]
  if (!target.startsWith('--color-')) return resolveToken(target)
  const key = target.slice('--color-'.length) as ThemeTokenKey
  if (!(key in claro)) throw new Error(`${target} não é token de cor do tema`)
  return claro[key]
}

const TABS = [
  ['activegroup-visiblepanel', 'aba visível do grupo ativo'],
  ['activegroup-hiddenpanel', 'aba oculta do grupo ativo'],
  ['inactivegroup-visiblepanel', 'aba visível de outro grupo'],
  ['inactivegroup-hiddenpanel', 'aba oculta de outro grupo'],
] as const

describe('dockview no tema Claro', () => {
  for (const [tab, label] of TABS) {
    it(`${label}: texto e fundo vêm de tokens e passam AA`, () => {
      const fg = resolveToken(`--dv-${tab}-tab-color`)
      const bg = resolveToken(`--dv-${tab}-tab-background-color`)
      expect(contrastRatio(fg, bg), `${fg} sobre ${bg}`).toBeGreaterThanOrEqual(AA)
    })
  }

  it('barra de abas, fundo do grupo e divisores vêm de tokens', () => {
    for (const name of [
      '--dv-tabs-and-actions-container-background-color',
      '--dv-group-view-background-color',
      '--dv-tab-divider-color',
      '--dv-separator-border',
      '--dv-paneview-header-border-color',
    ]) {
      expect(() => resolveToken(name), name).not.toThrow()
    }
  })

  // Os temas escuros seguem com o abyss como está: nenhuma outra regra do
  // index.css redefine --dv-*.
  it('só o esquema claro redefine variáveis --dv-*', () => {
    const selectors = rules(INDEX_CSS)
      .filter(([, body]) => /--dv-[\w-]+\s*:/.test(body))
      .map(([sel]) => sel)
    expect(selectors).toEqual([LIGHT_SELECTOR])
  })
})
