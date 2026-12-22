// Decide sozinho um pedido de aprovação de comando do Codex, ou o deixa para o
// humano. O Codex só entrega o texto, embrulhado no shell (`/usr/bin/zsh -lc '...'`).
//
//  - accept: TODOS os comandos da linha estão na lista curta (git add, git commit,
//    git push de branch de trabalho, gh pr create), lidos por argv. O push ainda depende
//    da configuração do git (codex-push-guard).
//  - decline: algum comando casa com a denylist recebida (só a filha de handoff tem).
//  - ask: todo o resto, inclusive o que não dá para analisar com segurança.
import { PROTECTED_BRANCHES } from './spawn-flags'

export type CodexCommandVerdict = 'accept' | 'decline' | 'ask'

const SHELL_NAMES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'])
const TRUSTED_SHELL = /^(?:\/(?:usr\/(?:local\/)?)?bin\/|\/opt\/homebrew\/bin\/)?(?:sh|bash|zsh)$/
const KEYWORDS = new Set(['{', '}', '!', 'if', 'then', 'elif', 'else', 'while', 'until', 'do'])
// Rodam o comando que vem nos argumentos. O valor lista as flags que consomem o
// próximo argumento.
const WRAPPERS = new Map<string, Set<string>>([
  ['sudo', new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U', '-r', '-t'])],
  ['env', new Set(['-u', '-C', '--unset', '--chdir'])],
  ['xargs', new Set(['-n', '-P', '-I', '-L', '-s', '-d', '-a', '-E'])],
  ['nice', new Set(['-n'])],
  ['command', new Set()],
  ['builtin', new Set()],
  ['exec', new Set(['-a'])],
  ['nohup', new Set()],
  ['time', new Set()],
])
const GIT_VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/
const MAX_DEPTH = 5

interface ShellLine {
  // Comandos simples, já sem aspas. Se a leitura parou no meio, os anteriores valem.
  commands: string[][]
  // Só palavras, aspas e `&&`: nada que o shell expanda, redirecione ou substitua.
  plain: boolean
  // Palavras escritas com barra invertida ou quebra de linha: a leitura vale, mas elas
  // só passam sozinhas como mensagem de commit.
  escaped: ReadonlySet<string>
}

// Controle, formatação invisível e os separadores de linha do Unicode, fora o \n.
const UNUSUAL_CHARS = /[^\P{C}\n]|[\p{Zl}\p{Zp}]/u

// Exportada para o teste que a compara com os shells de verdade.
export function parseShell(source: string): ShellLine {
  const commands: string[][] = [[]]
  const escaped = new Set<string>()
  let plain = !UNUSUAL_CHARS.test(source)
  let word: string | null = null
  let wordEscaped = false
  let redirectTarget = false
  const append = (text: string) => {
    word = (word ?? '') + text
  }
  const endWord = () => {
    if (word === null) return
    if (redirectTarget) redirectTarget = false
    else commands[commands.length - 1].push(word)
    if (wordEscaped) escaped.add(word)
    word = null
    wordEscaped = false
  }
  const stopped = (): ShellLine => ({ commands, plain: false, escaped })
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    const next = source[i + 1]
    if (c === "'") {
      const end = source.indexOf("'", i + 1)
      if (end < 0) return stopped()
      const text = source.slice(i + 1, end)
      if (/[\\\n]/.test(text)) wordEscaped = true
      append(text)
      i = end
    } else if (c === '"') {
      append('')
      for (i++; source[i] !== '"'; i++) {
        if (i >= source.length || source[i] === '`') return stopped()
        if (source[i] === '$') {
          if (source[i + 1] === '(') return stopped()
          plain = false
        }
        if (source[i] === '\\' || source[i] === '\n') wordEscaped = true
        if (source[i] === '\\' && source[i + 1] === '\n') {
          // O shell apaga as duas: `"\⏎--amend"` é a flag `--amend`.
          plain = false
          i++
          continue
        }
        if (source[i] === '\\' && /["\\$`]/.test(source[i + 1] ?? '')) i++
        append(source[i])
      }
    } else if (c === '\\') {
      if (next === undefined) return stopped()
      if (next === '\n') plain = false
      else {
        wordEscaped = true
        append(next)
      }
      i++
    } else if (c === '`' || ('$<>='.includes(c) && next === '(') || (c === '<' && next === '<')) {
      return stopped()
    } else if (c === '<' || c === '>' || (c === '&' && next === '>')) {
      plain = false
      // `2>`: o número é do redirecionamento, não um argumento.
      if (word !== null && /^\d+$/.test(word)) word = null
      endWord()
      while ('<>&|'.includes(source[i + 1] ?? ' ')) i++
      redirectTarget = true
    } else if (c === '#' && word === null) {
      plain = false
      const end = source.indexOf('\n', i)
      if (end < 0) break
      i = end - 1
    } else if (c === '&' && next === '&') {
      endWord()
      commands.push([])
      i++
    } else if (';|&\n()'.includes(c)) {
      plain = false
      endWord()
      commands.push([])
    } else if (c === ' ' || c === '\t') {
      endWord()
    } else {
      // Expansões (variável, glob, chaves, til, `=cmd` e `#` do zsh) e os espaços que
      // o shell lê como letra.
      if ('$*?[]{}~!^#'.includes(c) || (c === '=' && !word) || /\s/.test(c)) plain = false
      append(c)
    }
  }
  endWord()
  return { commands, plain, escaped }
}

function basename(word: string): string {
  return word.slice(word.lastIndexOf('/') + 1)
}

function skipFlags(words: string[], valueFlags: ReadonlySet<string>): string[] {
  let i = 0
  while (i < words.length && (words[i].startsWith('-') || ASSIGNMENT.test(words[i]))) {
    i += valueFlags.has(words[i]) ? 2 : 1
  }
  return words.slice(i)
}

const ADD_FLAGS = new Set(['-A', '--all', '-u', '--update', '-v', '--verbose', '-N', '--'])

function acceptsAdd(args: string[]): boolean {
  const end = args.indexOf('--')
  const checked = end < 0 ? args : args.slice(0, end)
  return args.length > 0 && checked.every((arg) => !arg.startsWith('-') || ADD_FLAGS.has(arg))
}

const COMMIT_FLAGS = new Set(['--all', '--quiet', '--signoff', '--verbose', '--allow-empty'])

// Lista do que passa, e não do que barra: o git aceita abreviações (`--no-veri`)
// e flags curtas agrupadas (`-anm`).
function acceptsCommit(args: string[], escaped: ReadonlySet<string>): boolean {
  let message = false
  let paths = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (escaped.has(arg)) return false
    if (paths) continue
    if (arg === '--') paths = true
    else if (arg === '--message' || /^-[aqsv]*m$/.test(arg)) {
      if (args[++i] === undefined) return false
      message = true
    } else if (arg.startsWith('--message=') || /^-[aqsv]*m/.test(arg)) message = true
    else if (arg.startsWith('-') && !COMMIT_FLAGS.has(arg) && !/^-[aqsv]+$/.test(arg)) return false
  }
  return message
}

// Só desta política: a das filhas (PROTECTED_BRANCHES) vale para o worktree também.
const PROTECTED = new Set<string>([...PROTECTED_BRANCHES, 'production', 'prod'])
const PUSH_UPSTREAM = new Set(['-u', '--set-upstream'])
// Não destroem nada, mas quem decide é o humano.
const PUSH_ASK_FLAGS = new Set(['--no-verify', '-n', '--dry-run', '-q', '--quiet', '-v', '--verbose'])

function isProtected(ref: string): boolean {
  return PROTECTED.has(ref.replace(/^refs\//, '').replace(/^heads\//, '').toLowerCase())
}

export interface CodexPushRef {
  branch: string
  // `x:x` em vez de `x`: a configuração do git não escolhe o destino.
  explicit: boolean
}

// `x`, `x:x` e as formas com refs/heads/. null = outro destino, ou não dá para saber.
function sameBranch(ref: string): CodexPushRef | null {
  const [source, target, ...rest] = ref.split(':')
  const explicit = target !== undefined
  const short = (name: string) => (explicit ? name.replace(/^refs\/heads\//, '') : name)
  const branch = short(source)
  if (rest.length || (explicit && short(target) !== branch)) return null
  const named =
    /^[A-Za-z0-9][\w./-]*$/.test(branch) && !/^(?:HEAD$|refs\/|heads\/|tags\/)|\.\./.test(branch)
  return named ? { branch, explicit } : null
}

// 'unsafe' = force, delete, várias branches, destino protegido ou flag que não
// conhecemos: segue para a denylist.
function pushVerdict(args: string[]): 'accept' | 'ask' | 'unsafe' {
  const flags = args.filter((arg) => arg.startsWith('-') && !PUSH_UPSTREAM.has(arg))
  const [remote, ...refs] = args.filter((arg) => !arg.startsWith('-'))
  const unsafeRef = (ref: string) => {
    const [source, target = source] = ref.split(':')
    return /^[+:]/.test(ref) || ref.includes('*') || isProtected(target)
  }
  if (flags.some((flag) => !PUSH_ASK_FLAGS.has(flag)) || refs.some(unsafeRef)) return 'unsafe'
  const named = refs.length === 1 && sameBranch(refs[0]) !== null
  return remote === 'origin' && named && !flags.length ? 'accept' : 'ask'
}

function acceptsCommand(words: string[], escaped: ReadonlySet<string>): boolean {
  const [program, ...args] = words
  if (program === 'git' && args[0] === 'commit') return acceptsCommit(args.slice(1), escaped)
  if (words.some((word) => escaped.has(word))) return false
  if (program === 'git') {
    if (args[0] === 'add') return acceptsAdd(args.slice(1))
    return args[0] === 'push' && pushVerdict(args.slice(1)) === 'accept'
  }
  // --repo abriria o PR em outro repositório.
  return (
    program === 'gh' &&
    args[0] === 'pr' &&
    args[1] === 'create' &&
    !args.some((arg) => /^(?:-[A-Za-z]*R|--repo(?:=|$))/.test(arg))
  )
}

// O comando sem o embrulho `zsh -lc '…'` que o Codex põe; sem ele, o próprio texto.
export function codexShellScript(command: string): string {
  const { plain, commands } = parseShell(command)
  const [first] = commands
  const wrapped =
    plain &&
    commands.length === 1 &&
    first.length === 3 &&
    TRUSTED_SHELL.test(first[0]) &&
    /^-l?c$/.test(first[1])
  return wrapped ? first[2] : command
}

function acceptsLine(command: string): boolean {
  const { plain, commands, escaped } = parseShell(codexShellScript(command))
  return plain && commands.every((words) => acceptsCommand(words, escaped))
}

// O que os pushes de uma linha aceita publicam. O texto não basta para o destino: a
// configuração do repositório também conta (codex-push-guard).
export function codexPushRefs(command: string): CodexPushRef[] {
  return parseShell(codexShellScript(command)).commands.flatMap(([program, action, ...args]) => {
    if (program !== 'git' || action !== 'push') return []
    const [, ref] = args.filter((arg) => !arg.startsWith('-'))
    return sameBranch(ref ?? '') ?? []
  })
}

// `Bash(git reset --hard:*)`: programa e subcomando na ordem, flags em qualquer posição.
function matchesRule(words: string[], rule: string): boolean {
  const spec = /^Bash\((.+):\*\)$/.exec(rule)?.[1].split(' ')
  if (!spec) return false
  const names = spec.filter((token) => !token.startsWith('-'))
  return (
    names.every((name, i) => words[i] === name) &&
    spec.every((token) => !token.startsWith('-') || words.includes(token))
  )
}

function isDenied(command: string, denylist: readonly string[], depth = 0): boolean {
  if (depth > MAX_DEPTH) return false
  const nested = (text: string) => isDenied(text, denylist, depth + 1)
  return parseShell(command).commands.some((segment) => {
    // A denylist proíbe todo `git push`; o que não é destrutivo sai dela aqui.
    if (segment[0] === 'git' && segment[1] === 'push' && pushVerdict(segment.slice(2)) !== 'unsafe')
      return false
    let words = segment
    for (;;) {
      while (words.length && (KEYWORDS.has(words[0]) || ASSIGNMENT.test(words[0])))
        words = words.slice(1)
      if (!words.length) return false
      const valueFlags = WRAPPERS.get(basename(words[0]))
      if (!valueFlags) break
      words = skipFlags(words.slice(1), valueFlags)
    }
    const program = basename(words[0])
    const args = words.slice(1)
    if (program === 'eval') return nested(args.join(' '))
    if (SHELL_NAMES.has(program)) {
      const flag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg))
      return flag >= 0 && args[flag + 1] !== undefined && nested(args[flag + 1])
    }
    const normalized = [program, ...(program === 'git' ? skipFlags(args, GIT_VALUE_FLAGS) : args)]
    return denylist.some((rule) => matchesRule(normalized, rule))
  })
}

export function codexCommandPolicy(
  command: string,
  denylist: readonly string[] = [],
): CodexCommandVerdict {
  if (isDenied(command, denylist)) return 'decline'
  return acceptsLine(command) ? 'accept' : 'ask'
}
