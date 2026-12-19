// Lint de tokens de design: acusa tamanho de fonte, cor hex e raio arbitrários
// em src/. Pastas já migradas são checadas inteiras e só nelas vale o espaçamento
// numérico (spacing-numeric); no resto do código só o que é novo em relação à
// base, para que trilhas que mexem em arquivos legados não quebrem por linhas que
// nem tocaram.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isLintTarget, lintContent, parseAddedLines } from './lib/design-token-lint.mjs'

// Pastas que já usam só tokens (ex.: 'src/components/session/'). A Wave 2
// adiciona aqui a pasta que migrou.
export const MIGRATED_DIRS = [
  'src/app/',
  'src/features/titlebar/',
  'src/features/overview/',
  'src/features/session-switcher/',
  'src/features/pista/',
  'src/features/metrics/',
  'src/features/sessions/',
  'src/features/feature-room/',
  'src/features/session-canvas/',
  'src/features/design/',
  'src/features/diagrams/',
]

export function isMigratedPath(path) {
  return MIGRATED_DIRS.some((dir) => path.startsWith(dir))
}

function git(root, args) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function tryGit(root, args) {
  try {
    return git(root, args).trim()
  } catch {
    return null
  }
}

function listLines(output) {
  return output.split('\n').filter(Boolean)
}

function resolveBase(root) {
  const fromEnv = process.env.DESIGN_LINT_BASE
  if (fromEnv) {
    const verified = tryGit(root, ['rev-parse', '--verify', '--quiet', `${fromEnv}^{commit}`])
    if (verified) return verified
    console.error(`design-tokens lint: DESIGN_LINT_BASE=${fromEnv} is not a valid commit`)
    return null
  }
  const base = tryGit(root, ['merge-base', 'HEAD', 'origin/main'])
  if (!base) console.error('design-tokens lint: no merge-base with origin/main')
  return base
}

// Map<path, Set<number> | null>: null = arquivo inteiro.
function collectTargets(root, base) {
  const targets = new Map()
  const whole = (path) => targets.set(path, null)

  for (const dir of MIGRATED_DIRS) {
    const out = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '--', dir])
    listLines(out).forEach(whole)
  }

  if (base) {
    const diffArgs = ['diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/']
    const added = git(root, [...diffArgs, '--name-only', '--diff-filter=A', base, '--', 'src'])
    const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '--', 'src'])
    ;[...listLines(added), ...listLines(untracked)].forEach(whole)

    const changed = parseAddedLines(git(root, [...diffArgs, '-U0', base, '--', 'src']))
    for (const [path, lines] of changed) {
      if (!targets.has(path)) targets.set(path, lines)
    }
  } else {
    console.error('design-tokens lint: checking only MIGRATED_DIRS')
  }

  return [...targets].filter(([path]) => isLintTarget(path) && existsSync(join(root, path)))
}

function main() {
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim()
  const base = resolveBase(root)
  // Sem base e sem allowlist não há nada a checar: um verde aqui seria mentira.
  if (!base && MIGRATED_DIRS.length === 0) {
    console.error('design-tokens lint: no base to diff against and MIGRATED_DIRS is empty')
    process.exitCode = 2
    return
  }
  const targets = collectTargets(root, base)

  let violationCount = 0
  for (const [path, lines] of targets.sort(([a], [b]) => a.localeCompare(b))) {
    const content = readFileSync(join(root, path), 'utf8')
    const migrated = isMigratedPath(path)
    for (const v of lintContent(content, lines ? { lines, migrated } : { migrated })) {
      console.log(`${path}:${v.line}:${v.col}  ${v.rule}  ${v.match}`)
      violationCount++
    }
  }

  console.log(
    `design-tokens lint: ${targets.length} file(s) checked, ${violationCount} violation(s)`,
  )
  process.exitCode = violationCount > 0 ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
