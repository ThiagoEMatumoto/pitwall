import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
// @ts-expect-error — script .mjs sem tipos, usado só pelo `npm run lint:tokens`
import { lintContent, parseAddedLines, isLintTarget } from './lib/design-token-lint.mjs'
// @ts-expect-error — idem; importar não roda o main (só roda como entrypoint)
import { MIGRATED_DIRS, isMigratedPath } from './lint-design-tokens.mjs'

type Violation = { line: number; col: number; rule: string; match: string }

const rulesOf = (content: string, lines?: Set<number>) =>
  (lintContent(content, lines ? { lines } : {}) as Violation[]).map((v) => v.rule)

describe('lintContent — arbitrary-font-size', () => {
  it.each([
    'text-[13px]',
    'md:text-[13px]',
    '!text-[12px]',
    'hover:text-[1.1rem]',
    'text-[.75em]',
  ])('acusa %s', (cls) => {
    expect(rulesOf(`<div className="${cls}" />`)).toEqual(['arbitrary-font-size'])
  })

  it('reporta linha, coluna e trecho', () => {
    expect(lintContent('const a = 1\n<p className="flex text-[13px]" />')).toEqual([
      { line: 2, col: 20, rule: 'arbitrary-font-size', match: 'text-[13px]' },
    ])
  })

  it.each(['text-[var(--x)]', 'text-[color:var(--fg)]', 'text-sm', 'context-[13px]'])(
    'não acusa %s',
    (cls) => {
      expect(rulesOf(`<div className="${cls}" />`)).toEqual([])
    },
  )
})

describe('lintContent — hex-color', () => {
  it.each([
    ['bg-[#0f0e15]', '#0f0e15'],
    ["const c = '#FFB057'", '#FFB057'],
    ['color: #fff;', '#fff'],
    ["const c = '#ffff'", '#ffff'],
    ["const c = '#0f0e15cc'", '#0f0e15cc'],
  ])('acusa %s', (line, match) => {
    expect(lintContent(line)).toEqual([expect.objectContaining({ rule: 'hex-color', match })])
  })

  it.each([
    '&#123;',
    "const id = 'a#fff'",
    "const c = '#fffff'",
    "const c = '#ffg'",
    "const c = '#0f0e15z'",
    "href='#top'",
  ])('não acusa %s', (line) => {
    expect(rulesOf(line)).toEqual([])
  })
})

describe('lintContent — arbitrary-radius', () => {
  it.each([
    'rounded-[7px]',
    'rounded-t-[4px]',
    'rounded-tl-[4px]',
    'rounded-s-[2px]',
    'rounded-ee-[2px]',
    'md:rounded-[var(--r)]',
  ])('acusa %s', (cls) => {
    expect(rulesOf(`<div className="${cls}" />`)).toEqual(['arbitrary-radius'])
  })

  it.each(['rounded-md', 'rounded-t-lg', 'rounded', 'grounded-[4px]'])('não acusa %s', (cls) => {
    expect(rulesOf(`<div className="${cls}" />`)).toEqual([])
  })
})

describe('lintContent — spacing-numeric (só em pasta migrada)', () => {
  const migratedRulesOf = (content: string) =>
    (lintContent(content, { migrated: true }) as Violation[]).map((v) => v.rule)

  it.each([
    ['p-3', 'p-3'],
    ['px-2.5', 'px-2.5'],
    ['py-0.5', 'py-0.5'],
    ['-mt-2', '-mt-2'],
    ['md:gap-4', 'gap-4'],
    ['gap-x-1.5', 'gap-x-1.5'],
    ['space-y-2', 'space-y-2'],
    ['size-4', 'size-4'],
    ['h-8', 'h-8'],
    ['min-w-56', 'min-w-56'],
    ['max-h-96', 'max-h-96'],
    ['inset-x-2', 'inset-x-2'],
    ['top-1.5', 'top-1.5'],
    ['end-2', 'end-2'],
    ['leading-6', 'leading-6'],
  ])('acusa %s', (cls, match) => {
    expect(lintContent(`<div className="${cls}" />`, { migrated: true })).toEqual([
      expect.objectContaining({ rule: 'spacing-numeric', match }),
    ])
  })

  it.each([
    // tokens da grade
    'p-g3',
    'gap-g2',
    'h-g8',
    'size-g4',
    'px-g0h',
    '-mt-g1',
    // zero
    'p-0',
    'inset-0',
    'top-0',
    'min-w-0',
    // palavras
    'h-px',
    '-mt-px',
    'w-full',
    'leading-none',
    'max-w-2xl',
    'pt-BR',
    // valor arbitrário
    'w-[120px]',
    'p-[6px]',
    // número que não é espaçamento
    'z-10',
    'duration-200',
    'grid-cols-2',
    'line-clamp-2',
    'col-start-2',
    'opacity-50',
  ])('não acusa %s', (cls) => {
    expect(migratedRulesOf(`<div className="${cls}" />`)).toEqual([])
  })

  it.each(['left-1/2', 'w-1/2', '-translate-x-1/2', 'w-11/12', 'top-1/3', 'basis-1/2'])(
    'não acusa a fração %s',
    (cls) => {
      expect(migratedRulesOf(`<div className="${cls}" />`)).toEqual([])
    },
  )

  it('fora de pasta migrada não acusa, mesmo no arquivo inteiro', () => {
    expect(rulesOf('<div className="p-3 gap-1.5 h-8" />')).toEqual([])
  })

  it('respeita design-lint-ignore na linha', () => {
    const content =
      '<div className="h-8" /> // design-lint-ignore: altura do xterm\n<p className="p-3" />'
    expect(lintContent(content, { migrated: true })).toEqual([
      expect.objectContaining({ line: 2, rule: 'spacing-numeric', match: 'p-3' }),
    ])
  })
})

describe('lintContent — escala nomeada de fonte e raio (só em pasta migrada)', () => {
  const migratedRulesOf = (content: string) =>
    (lintContent(content, { migrated: true }) as Violation[]).map((v) => v.rule)

  it.each([
    ['text-xs', 'text-xs'],
    ['text-sm', 'text-sm'],
    ['text-base', 'text-base'],
    ['md:text-lg', 'text-lg'],
    ['text-2xl', 'text-2xl'],
    ['text-sm/6', 'text-sm'],
  ])('acusa %s', (cls, match) => {
    expect(lintContent(`<div className="${cls}" />`, { migrated: true })).toEqual([
      expect.objectContaining({ rule: 'named-font-size', match }),
    ])
  })

  it.each(['text-caption', 'text-ui', 'text-title', 'text-left', 'text-text-dim', 'context-xs'])(
    'não acusa %s',
    (cls) => {
      expect(migratedRulesOf(`<div className="${cls}" />`)).toEqual([])
    },
  )

  it.each([
    ['rounded', 'rounded'],
    ['rounded-md', 'rounded-md'],
    ['rounded-sm', 'rounded-sm'],
    ['hover:rounded-xl', 'rounded-xl'],
    ['rounded-t-lg', 'rounded-t-lg'],
    ['rounded-b', 'rounded-b'],
  ])('acusa %s', (cls, match) => {
    expect(lintContent(`<div className="${cls}" />`, { migrated: true })).toEqual([
      expect.objectContaining({ rule: 'named-radius', match }),
    ])
  })

  it.each([
    'rounded-full',
    'rounded-none',
    'rounded-control',
    'rounded-card',
    'rounded-t-panel',
    'grounded',
  ])('não acusa %s', (cls) => {
    expect(migratedRulesOf(`<div className="${cls}" />`)).toEqual([])
  })

  it('rounded-[7px] continua só como arbitrary-radius', () => {
    expect(migratedRulesOf('<div className="rounded-[7px]" />')).toEqual(['arbitrary-radius'])
  })

  it('fora de pasta migrada não acusa', () => {
    expect(rulesOf('<div className="text-xs rounded-md" />')).toEqual([])
  })
})

describe('lintContent — escala nomeada de sombra (só em pasta migrada)', () => {
  const migratedRulesOf = (content: string) =>
    (lintContent(content, { migrated: true }) as Violation[]).map((v) => v.rule)

  it.each(['shadow-sm', 'shadow-md', 'shadow-lg', 'hover:shadow-xl', 'shadow-2xl', 'shadow-inner'])(
    'acusa %s',
    (cls) => {
      expect(migratedRulesOf(`<div className="${cls}" />`)).toEqual(['named-shadow'])
    },
  )

  it.each([
    'shadow-elevation-1',
    'shadow-elevation-3',
    'shadow-none',
    'box-shadow-lg',
    'drop-shadow-lg',
    "const shadow = readShadow(style)",
  ])('não acusa %s', (code) => {
    expect(migratedRulesOf(code.includes('=') ? code : `<div className="${code}" />`)).toEqual([])
  })

  it('fora de pasta migrada não acusa', () => {
    expect(rulesOf('<div className="shadow-lg" />')).toEqual([])
  })
})

describe('isMigratedPath', () => {
  it('casa pelo prefixo da pasta, com a barra', () => {
    expect(isMigratedPath('src/features/pista/PistaCard.tsx')).toBe(true)
    expect(isMigratedPath('src/appendix/x.ts')).toBe(false)
    expect(isMigratedPath('src/lib/x.ts')).toBe(false)
  })
})

describe('lintContent — comentários, escape e filtro', () => {
  it.each([
    '// fundo era #fff',
    ' * cor #0f0e15',
    '/* #fff */',
    '  {/* text-[13px] rounded-[7px] #fff */}',
  ])('ignora linha de comentário: %s', (line) => {
    expect(rulesOf(line)).toEqual([])
  })

  it('ignora o trecho após " //" mas checa o código antes', () => {
    expect(rulesOf("const a = 'rounded-[7px]' // antes era #fff")).toEqual(['arbitrary-radius'])
  })

  it('não trata "://" de URL como comentário', () => {
    expect(rulesOf("const u = 'https://x.dev/#fff'")).toEqual(['hex-color'])
  })

  it('pula a linha com o marcador design-lint-ignore', () => {
    const content = "const a = '#fff' // design-lint-ignore\nconst b = '#000'"
    expect(lintContent(content)).toEqual([expect.objectContaining({ line: 2, match: '#000' })])
  })

  it('acusa várias violações na mesma linha, em ordem de coluna', () => {
    const v = lintContent('<div className="text-[13px] rounded-[7px] bg-[#fff]" />') as Violation[]
    expect(v.map((x) => x.rule)).toEqual(['arbitrary-font-size', 'arbitrary-radius', 'hex-color'])
  })

  it('com `lines`, checa só as linhas pedidas', () => {
    const content = ["const a = '#111'", "const b = '#222'", "const c = '#333'"].join('\n')
    const v = lintContent(content, { lines: new Set([2]) }) as Violation[]
    expect(v).toEqual([{ line: 2, col: 12, rule: 'hex-color', match: '#222' }])
  })
})

describe('parseAddedLines', () => {
  const diff = [
    'diff --git a/src/a.tsx b/src/a.tsx',
    'index 1111111..2222222 100644',
    '--- a/src/a.tsx',
    '+++ b/src/a.tsx',
    '@@ -3 +3 @@ export function A() {',
    "-  const c = '#000'",
    "+  const c = '#fff'",
    '@@ -10,0 +11,2 @@',
    '+const x = 1',
    '+const y = 2',
    '@@ -20,3 +22,0 @@',
    '-a',
    '-b',
    '-c',
    'diff --git a/src/old.css b/src/new.css',
    'similarity index 80%',
    'rename from src/old.css',
    'rename to src/new.css',
    'index 3333333..4444444 100644',
    '--- a/src/old.css',
    '+++ b/src/new.css',
    '@@ -1,2 +1,3 @@',
    '-.a {}',
    '-.b {}',
    '+++ b/not-a-header',
    '+.b {}',
    '+.c {}',
    'diff --git a/src/gone.ts b/src/gone.ts',
    'deleted file mode 100644',
    'index 5555555..0000000',
    '--- a/src/gone.ts',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-export const a = 1',
    '-export const b = 2',
    '',
  ].join('\n')

  it('numera as linhas novas de múltiplos hunks em múltiplos arquivos', () => {
    const added = parseAddedLines(diff) as Map<string, Set<number>>
    expect([...added.keys()]).toEqual(['src/a.tsx', 'src/new.css'])
    expect([...added.get('src/a.tsx')!]).toEqual([3, 11, 12])
    expect([...added.get('src/new.css')!]).toEqual([1, 2, 3])
  })

  it('ignora arquivos deletados (+++ /dev/null)', () => {
    const added = parseAddedLines(diff) as Map<string, Set<number>>
    expect(added.has('src/gone.ts')).toBe(false)
    expect(added.has('not-a-header')).toBe(false)
  })

  it('diff vazio → mapa vazio', () => {
    expect((parseAddedLines('') as Map<string, Set<number>>).size).toBe(0)
  })
})

describe('isLintTarget', () => {
  it.each(['src/App.tsx', 'src/lib/x.ts', 'src/index.css'])('checa %s', (path) => {
    expect(isLintTarget(path)).toBe(true)
  })

  it.each([
    'src/styles/tokens.css',
    'src/lib/themes.ts',
    'src/lib/x.test.ts',
    'src/App.test.tsx',
    'electron/main/index.ts',
    'src/assets/logo.svg',
  ])('pula %s', (path) => {
    expect(isLintTarget(path)).toBe(false)
  })
})

describe('CLI sem base', () => {
  // cwd do vitest = raiz do repo; o URL global do jsdom não serve ao fileURLToPath.
  const runWithInvalidBase = () =>
    spawnSync(process.execPath, [resolve('scripts/lint-design-tokens.mjs')], {
      env: { ...process.env, DESIGN_LINT_BASE: 'nao-existe' },
      encoding: 'utf8',
    })

  it.runIf((MIGRATED_DIRS as string[]).length === 0)(
    'sem MIGRATED_DIRS: erro no stderr e exit 2, nunca um verde vazio',
    () => {
      const r = runWithInvalidBase()
      expect(r.status).toBe(2)
      expect(r.stderr).toContain('MIGRATED_DIRS is empty')
      expect(r.stdout).not.toContain('file(s) checked')
    },
  )

  it.runIf((MIGRATED_DIRS as string[]).length > 0)(
    'com MIGRATED_DIRS: avisa e checa só a allowlist',
    () => {
      const r = runWithInvalidBase()
      expect(r.status).not.toBe(2)
      expect(r.stderr).toContain('checking only MIGRATED_DIRS')
    },
  )
})
