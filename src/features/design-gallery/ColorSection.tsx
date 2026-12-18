import { contrastRatio } from '@/lib/contrast'
import type { ThemeTokenKey, ThemeTokens } from '@/lib/themes'
import {
  AA_RATIO,
  COLOR_TOKENS,
  CONTRAST_BACKGROUNDS,
  CONTRAST_FOREGROUNDS,
  DERIVED_COLOR_TOKENS,
} from './catalog'
import { GallerySection, TokenLabel } from './GallerySection'
import { readRootVar, useThemeTokens } from './hooks'

function Swatch({ name, value }: { name: string; value: string }) {
  return (
    <div className="flex items-center gap-g3">
      <span
        className="size-g10 shrink-0 rounded-control border border-hairline"
        style={{ background: `var(--color-${name})` }}
      />
      <TokenLabel name={name} value={value} />
    </div>
  )
}

// Lido no render: ColorSection re-renderiza a cada troca de tema, então os
// derivados (color-mix) também mostram o valor do tema ativo.
function SwatchGrid({ names }: { names: readonly string[] }) {
  const values = names.map((n) => readRootVar(`--color-${n}`))
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-g4">
      {names.map((n, i) => (
        <Swatch key={n} name={n} value={values[i]} />
      ))}
    </div>
  )
}

function ContrastCell({
  fg,
  bg,
  tokens,
}: {
  fg: ThemeTokenKey
  bg: ThemeTokenKey
  tokens: ThemeTokens
}) {
  const ratio = contrastRatio(tokens[fg], tokens[bg])
  const pass = ratio >= AA_RATIO
  return (
    <td
      data-testid={`contrast-${fg}-${bg}`}
      className="px-g3 py-g2 font-mono text-ui"
      style={{ background: `var(--color-${bg})`, color: `var(--color-${fg})` }}
    >
      <span className="flex items-center justify-between gap-g2">
        {ratio.toFixed(2)}
        <span
          className={`rounded-control border px-g1 text-caption ${
            pass ? 'border-success/50 text-success' : 'border-danger/50 text-danger'
          }`}
        >
          {pass ? 'AA' : 'falha'}
        </span>
      </span>
    </td>
  )
}

function ContrastTable({ tokens }: { tokens: ThemeTokens }) {
  return (
    <div className="overflow-hidden rounded-card border border-hairline">
      <table className="w-full border-collapse text-left">
        <thead className="bg-surface-2 text-label text-text-dim">
          <tr>
            <th className="px-g3 py-g2 font-medium">texto</th>
            {CONTRAST_BACKGROUNDS.map((bg) => (
              <th key={bg} className="px-g3 py-g2 font-medium">
                sobre {bg} <span className="font-mono">{tokens[bg]}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline">
          {CONTRAST_FOREGROUNDS.map((fg) => (
            <tr key={fg}>
              <th scope="row" className="bg-surface-2 px-g3 py-g2 font-normal">
                <TokenLabel name={fg} value={tokens[fg]} />
              </th>
              {CONTRAST_BACKGROUNDS.map((bg) => (
                <ContrastCell key={bg} fg={fg} bg={bg} tokens={tokens} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ColorSection() {
  const tokens = useThemeTokens()
  return (
    <GallerySection
      id="colors"
      title="Cores e contraste"
      description={`Valores lidos do tema ativo. Contraste WCAG ao vivo; AA = ${AA_RATIO}:1 para texto normal.`}
    >
      <h3 className="text-headline text-text">Tokens</h3>
      <div className="mt-g3">
        <SwatchGrid names={COLOR_TOKENS} />
      </div>
      <h3 className="mt-g8 text-headline text-text">Derivados</h3>
      <div className="mt-g3">
        <SwatchGrid names={DERIVED_COLOR_TOKENS} />
      </div>
      <h3 className="mt-g8 text-headline text-text">Contraste</h3>
      <div className="mt-g3">
        <ContrastTable tokens={tokens} />
      </div>
    </GallerySection>
  )
}
