// Núcleo puro do lint de tokens de design: sem fs nem git, para ser testável.

export const IGNORE_MARKER = 'design-lint-ignore'

// Fontes de token: é aqui que os valores crus devem morar.
const EXEMPT_FILES = new Set(['src/styles/tokens.css', 'src/lib/themes.ts'])
const TARGET_EXT = /\.(tsx?|css)$/
const TEST_FILE = /\.test\.tsx?$/

const RULES = [
  {
    id: 'arbitrary-font-size',
    // Só tamanhos com unidade: text-[var(--x)] e text-[color:...] passam.
    pattern: /(?<![\w-])text-\[\d*\.?\d+(?:px|rem|em)\]/g,
  },
  {
    id: 'hex-color',
    // Sem `&` antes (entidade HTML como &#123;) e sem letra/dígito depois.
    pattern: /(?<![&\w])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-zA-Z])/g,
  },
  {
    id: 'arbitrary-radius',
    pattern: /(?<![\w-])rounded(?:-(?:ss|se|es|ee|tl|tr|br|bl|s|e|t|r|b|l))?-\[[^\]\s]*\]/g,
  },
  {
    // Com o html a 14px, 1 unidade do Tailwind vale 3,5px e sai da grade de 4:
    // nas pastas migradas o espaçamento é gN ou [Npx]. Zero, frações (w-1/2) e
    // palavras (w-full, h-px) passam. Exceção real: design-lint-ignore na linha,
    // com o porquê.
    id: 'spacing-numeric',
    migratedOnly: true,
    pattern:
      /(?<![\w-])-?(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy]|size|[wh]|min-[wh]|max-[wh]|inset(?:-[xy])?|top|right|bottom|left|start|end|leading)-(?!0(?![.\d]))\d+(?:\.\d+)?(?![\w./-])/g,
  },
  {
    // Escala de fonte do Tailwind (text-xs = 10,5px com o html a 14px): nas
    // pastas migradas só text-caption/label/ui/body/headline/title.
    id: 'named-font-size',
    migratedOnly: true,
    pattern: /(?<![\w-])text-(?:xs|sm|base|lg|[2-9]?xl)(?![\w-])/g,
  },
  {
    // rounded, rounded-md, rounded-t-lg…: nas pastas migradas só
    // rounded-control/card/panel/sheet. rounded-full e rounded-none passam.
    id: 'named-radius',
    migratedOnly: true,
    pattern:
      /(?<![\w-])rounded(?:-(?:ss|se|es|ee|tl|tr|br|bl|s|e|t|r|b|l))?(?:-(?:xs|sm|md|lg|[2-4]?xl))?(?![\w[-])/g,
  },
  {
    // shadow-sm…2xl e shadow-inner: nas pastas migradas só shadow-elevation-1/2/3.
    // O shadow puro fica de fora porque colide com identificador ('shadow').
    id: 'named-shadow',
    migratedOnly: true,
    pattern: /(?<![\w-])shadow-(?:2xs|xs|sm|md|lg|2?xl|inner)(?![\w-])/g,
  },
]

const COMMENT_LINE_PREFIXES = ['//', '*', '/*', '{/*']

export function isLintTarget(path) {
  if (!path.startsWith('src/')) return false
  if (!TARGET_EXT.test(path)) return false
  if (TEST_FILE.test(path)) return false
  return !EXEMPT_FILES.has(path)
}

// Devolve o trecho da linha que é código, ou null se a linha inteira é comentário.
function codePart(line) {
  const trimmed = line.trimStart()
  if (COMMENT_LINE_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) return null
  const trailing = line.indexOf(' //')
  return trailing === -1 ? line : line.slice(0, trailing)
}

// `migrated`: o arquivo está numa pasta de MIGRATED_DIRS, onde valem também as
// regras migratedOnly.
export function lintContent(content, { lines, migrated = false } = {}) {
  const rules = RULES.filter((rule) => migrated || !rule.migratedOnly)
  const violations = []
  content.split(/\r?\n/).forEach((rawLine, index) => {
    const lineNumber = index + 1
    if (lines && !lines.has(lineNumber)) return
    if (rawLine.includes(IGNORE_MARKER)) return
    const code = codePart(rawLine)
    if (code === null) return
    for (const rule of rules) {
      for (const match of code.matchAll(rule.pattern)) {
        violations.push({ line: lineNumber, col: match.index + 1, rule: rule.id, match: match[0] })
      }
    }
  })
  return violations.sort((a, b) => a.line - b.line || a.col - b.col)
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/

// Lê a saída de `git diff -U0 --src-prefix=a/ --dst-prefix=b/` e devolve, por
// arquivo de destino, os números das linhas adicionadas na versão nova.
export function parseAddedLines(diff) {
  const added = new Map()
  let current = null
  // `+++ ` só é cabeçalho antes do primeiro `@@`; dentro do hunk pode ser conteúdo.
  let inHeader = true
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = null
      inHeader = true
    } else if (inHeader && line.startsWith('+++ ')) {
      const target = line.slice(4).replace(/\t.*$/, '')
      current = target === '/dev/null' ? null : target.replace(/^b\//, '')
      if (current !== null && !added.has(current)) added.set(current, new Set())
    } else {
      const hunk = HUNK_HEADER.exec(line)
      if (!hunk) continue
      inHeader = false
      if (current === null) continue
      const start = Number(hunk[1])
      const count = hunk[2] === undefined ? 1 : Number(hunk[2])
      const set = added.get(current)
      for (let n = start; n < start + count; n++) set.add(n)
    }
  }
  return added
}
