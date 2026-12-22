// CLIs simuladas do `claude` e do `codex` que agem como agente de verdade: cada uma
// lê do próprio argv o endpoint MCP que o Pitwall injetou e chama as tools por ele.
// O cenário só manda a ordem (`act`), e o que vale como prova é o trace que elas gravam.
//
// Codex: `app-server` (Chat nativo), TUI (Terminal) e `queue`. A fila só vira mensagem
// quando o Terminal a grava no rollout, com as linhas do shape conferido na codex-cli
// 0.179.0 (test-support/codex-rollout.ts).
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { assistantLine, queuedTurn } from '../../electron/main/services/test-support/codex-rollout'
import type { FakeHome } from './fake-home'

export interface TraceEvent {
  t: number
  // sessions.id do Pitwall, tirado do endpoint MCP; null no processo `codex queue`.
  session: string | null
  ev: string
  [key: string]: any
}

// 'mcp': chama uma tool. 'command': pede aprovação e executa se for aceito.
// 'end': fecha o turno aberto.
// Só no Codex de Terminal: 'new' troca de conversa como o /new, 'prompt' é um turno do
// usuário na que está na tela, e 'unload' fecha as que saíram dela (o real leva ~1 min).
export type StubAction =
  | { kind: 'mcp'; tool: string; args: Record<string, unknown> }
  | { kind: 'command'; command: string }
  | { kind: 'end'; text: string }
  | { kind: 'new' }
  | { kind: 'prompt'; text: string }
  | { kind: 'unload' }

// Turnos com estes textos ficam abertos até o 'end': é neles que o agente trabalha.
const HOLD = /AGUARDE|Comece a tarefa do handoff|<pitwall-answer|<pitwall-handoff-update/

const PRELUDE = String.raw`
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const HOLD = new RegExp(__HOLD__)
const sleep = ms => new Promise(r => setTimeout(r, ms))
let session = null
const trace = (ev, data = {}) => fs.appendFileSync(__TRACE__, JSON.stringify({ t: Date.now(), session, ev, ...data }) + '\n')
const die = (code, why) => { trace('stub:error', { why }); process.exit(code) }
process.on('uncaughtException', err => die(9, String(err.stack)))
process.on('unhandledRejection', err => die(9, String(err && err.stack)))

let endpoint = null, rpcId = 0
async function rpc(method, params, notification) {
  const res = await fetch(endpoint.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + endpoint.token },
    body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(notification ? {} : { id: ++rpcId }) }),
  })
  const text = await res.text()
  if (notification) return
  return JSON.parse(text.includes('data: ') ? text.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('') : text)
}
async function connect(url, token) {
  endpoint = { url, token }
  session = new URL(url).searchParams.get('s')
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stub', version: '0' } })
  await rpc('notifications/initialized', {}, true)
  const tools = (await rpc('tools/list', {})).result.tools
  trace('mcp:connected', { tools: tools.length })
}
async function callTool(n, tool, args) {
  const { result, error } = await rpc('tools/call', { name: tool, arguments: args })
  const text = result && result.content && result.content[0] && result.content[0].text
  let value = result && result.structuredContent
  if (!value) { try { value = JSON.parse(text) } catch { value = text } }
  trace('mcp:result', { n, tool, isError: !!(error || result.isError), value: error ? error.message : value })
}
// Ordens do cenário, uma por arquivo, em ordem.
async function follow(run) {
  const dir = path.join(__CTL__, session)
  fs.mkdirSync(dir, { recursive: true })
  for (;;) {
    for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
      const file = path.join(dir, name)
      const action = JSON.parse(fs.readFileSync(file, 'utf8'))
      fs.rmSync(file)
      if (action.kind === 'mcp') await callTool(action.n, action.tool, action.args)
      else await run(action)
    }
    await sleep(60)
  }
}
`

const CLAUDE = String.raw`
const argv = process.argv.slice(2)
const flag = (...names) => { const i = argv.findIndex(a => names.includes(a)); return i < 0 ? null : argv[i + 1] }
const cc = flag('--session-id', '--resume'), name = flag('-n', '--name') || ''
const cwd = process.cwd()
const file = path.join(process.env.HOME, '.claude/sessions', process.pid + '.json')
const started = Date.now()
const setStatus = status => fs.writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId: cc, cwd, status, name, startedAt: started, updatedAt: Date.now(), statusUpdatedAt: Date.now() }))
const project = path.join(process.env.HOME, '.claude/projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
fs.mkdirSync(project, { recursive: true })
const transcript = path.join(project, cc + '.jsonl')
let n = 0
function record(role, text) {
  const base = { type: role, uuid: role[0] + '-' + process.pid + '-' + ++n, sessionId: cc, cwd, timestamp: new Date().toISOString() }
  fs.appendFileSync(transcript, JSON.stringify(role === 'user'
    ? { ...base, message: { role, content: text } }
    : { ...base, message: { id: 'm-' + process.pid + '-' + n, role, model: 'claude-e2e', content: [{ type: 'text', text }] } }) + '\n')
}
const rule = '─'.repeat(50)
const draw = (body = '') => process.stdout.write('\x1b[2J\x1b[H' + ('Fake Claude Code (stub e2e) ' + name + '\n' + body + '\n' + rule + '\n❯ \n' + rule + '\n').replaceAll('\n', '\r\n'))
let turns = Promise.resolve()
const message = text => { turns = turns.then(async () => {
  setStatus('busy')
  record('user', text)
  trace('message', { text })
  await sleep(300)
  record('assistant', 'Recebido.')
  draw('Recebido.')
  setStatus('idle')
}) }
trace('claude:argv', { name, cc, argv })
if (process.stdin.isTTY) process.stdin.setRawMode(true)
setStatus('idle')
draw()
// Colagem entre ESC[200~ e ESC[201~ é uma mensagem só; o Enter fora dela envia.
let input = '', draft = ''
process.stdin.on('data', chunk => {
  input += chunk.toString('utf8')
  for (;;) {
    if (input.startsWith('\x1b[200~')) {
      const end = input.indexOf('\x1b[201~')
      if (end < 0) return
      draft += input.slice(6, end)
      input = input.slice(end + 6)
    } else if (input.startsWith('\x1b')) {
      const seq = /^\x1b(?:\[[0-9;?]*[ -\/]*[@-~]|O.|[^\[O])/.exec(input)
      if (!seq) return
      input = input.slice(seq[0].length)
    } else if (!input) return
    else {
      const c = input[0]
      input = input.slice(1)
      if (c !== '\r') { draft += c; continue }
      const text = draft
      draft = ''
      if (text.trim() === '/exit') { fs.rmSync(file, { force: true }); process.exit(0) }
      if (text.trim()) message(text)
    }
  }
})
process.stdin.on('end', () => process.exit(0))
const kickoff = argv.at(-1)
if (/\s/.test(kickoff) && !argv.at(-2).startsWith('-')) message(kickoff)
else if (/^Comece a tarefa/.test(kickoff)) message(kickoff)
const config = flag('--mcp-config')
if (!config) die(3, 'claude sem --mcp-config')
const server = Object.values(JSON.parse(fs.readFileSync(config, 'utf8')).mcpServers)[0]
connect(server.url, server.headers.Authorization.replace(/^Bearer /, ''))
  .then(() => follow(async action => die(4, 'ação sem suporte no claude: ' + action.kind)))
`

const CODEX = String.raw`
const argv = process.argv.slice(2)
const home = process.env.CODEX_HOME
const queueDir = thread => path.join(home, 'stub-queue', thread)
const configs = Object.fromEntries(argv.flatMap((a, i) => argv[i - 1] === '-c' ? [[a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]] : []))
const mcp = () => connect(JSON.parse(configs['mcp_servers.pitwall.url']), process.env[JSON.parse(configs['mcp_servers.pitwall.bearer_token_env_var'])])
// UUIDv7: o Pitwall acha a pasta do rollout pelo instante que ele carrega.
function uuid7() {
  const hex = Date.now().toString(16).padStart(12, '0'), rest = crypto.randomUUID()
  return hex.slice(0, 8) + '-' + hex.slice(8) + '-7' + rest.slice(15)
}

if (argv[0] === 'queue') {
  const thread = argv[argv.indexOf('--thread') + 1], text = argv[argv.indexOf('--message') + 1]
  const id = uuid7(), dir = queueDir(thread)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, id + '.tmp'), text)
  fs.renameSync(path.join(dir, id + '.tmp'), path.join(dir, id + '.txt'))
  trace('queue:accepted', { thread, text })
  console.log('Queued message ' + id + ' for thread ' + thread + '.')
} else if (argv[0] === 'app-server') appServer()
else terminal()

function appServer() {
  const write = msg => process.stdout.write(JSON.stringify(msg) + '\n')
  const waiting = new Map()
  let thread = null, turns = [], current = null, seq = 0
  const store = () => {
    fs.mkdirSync(path.join(home, 'stub-threads'), { recursive: true })
    fs.writeFileSync(path.join(home, 'stub-threads', thread + '.json'), JSON.stringify({ cwd: process.cwd(), turns }))
  }
  const event = (method, params) => write({ method, params: { threadId: thread, turnId: current.id, ...params } })
  function end(text) {
    if (!current) return die(5, 'end fora de um turno')
    const answer = { type: 'agentMessage', id: 'answer-' + ++seq, text }
    event('item/completed', { item: answer })
    current.items.push(answer)
    current.status = 'completed'
    store()
    const turn = current
    event('turn/completed', { turn })
    current = null
    trace('turn:completed', { thread, text })
  }
  async function command(action) {
    if (!current) return die(5, 'comando fora de um turno')
    const id = 'cmd-' + ++seq, cwd = process.cwd(), command = '/bin/bash -lc ' + JSON.stringify(action.command)
    event('item/started', { item: { type: 'commandExecution', id, command, cwd, status: 'inProgress' } })
    trace('approval:requested', { n: action.n, command: action.command })
    write({ id, method: 'item/commandExecution/requestApproval', params: { threadId: thread, turnId: current.id, itemId: id, command, cwd,
      reason: 'Precisa sair da sandbox.', commandActions: [{ type: 'unknown', command: action.command }], availableDecisions: ['accept', 'acceptForSession', 'cancel'] } })
    // Sem await no laço das ordens: o turno segue recebendo as próximas.
    new Promise(resolve => waiting.set(id, resolve)).then(({ decision }) => {
      let run = null
      if (decision === 'accept') {
        const r = require('node:child_process').spawnSync('/bin/bash', ['-c', action.command], { cwd, encoding: 'utf8' })
        run = { status: r.status, out: (r.stdout + r.stderr).slice(0, 2000) }
      }
      if (current) event('item/completed', { item: { type: 'commandExecution', id, command, cwd, status: run ? 'completed' : 'declined' } })
      trace('approval:decided', { n: action.n, command: action.command, decision, run })
    })
  }
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params: p, result } = JSON.parse(line)
    const reply = result => write({ id, result })
    if (!method) return waiting.get(id)?.(result ?? {})
    if (method === 'initialize') return reply({ userAgent: 'fake-codex' })
    if (method === 'initialized') return
    if (method === 'model/list') return reply({ data: [] })
    if (method === 'thread/start' || method === 'thread/resume') {
      thread = p.threadId || uuid7()
      if (method === 'thread/resume') {
        turns = JSON.parse(fs.readFileSync(path.join(home, 'stub-threads', thread + '.json'), 'utf8')).turns
        for (const turn of turns) if (turn.status === 'inProgress') turn.status = 'interrupted'
      }
      reply({ model: 'codex-e2e', cwd: process.cwd(), approvalPolicy: p.approvalPolicy, approvalsReviewer: p.approvalsReviewer,
        sandbox: { type: p.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite' }, thread: { id: thread, cwd: process.cwd(), turns } })
      return mcp().then(() => {
        trace(method, { thread, sandbox: p.sandbox, cwd: process.cwd(), instructions: p.developerInstructions })
        return follow(action => action.kind === 'end' ? end(action.text) : command(action))
      })
    }
    if (method === 'turn/start') {
      if (current || p.threadId !== thread) return die(6, 'turn/start inesperado')
      const text = p.input[0].text
      const user = { type: 'userMessage', id: 'user-' + ++seq, content: p.input }
      current = { id: uuid7(), status: 'inProgress', items: [user] }
      turns.push(current)
      store()
      reply({ turn: { ...current, items: [] } })
      event('turn/started', { turn: current })
      event('item/completed', { item: user })
      trace('message', { via: 'turn/start', thread, text })
      if (!HOLD.test(text)) end('Recebido.')
      return
    }
    die(7, 'método inesperado: ' + method)
  })
  process.stdin.on('end', () => process.exit(0))
}

async function terminal() {
  let prompt = null, resume = null
  for (let i = 0; i < argv.length; i++) {
    if (['-s', '-a', '-c', '-m'].includes(argv[i])) i++
    else if (argv[i] === 'resume') resume = argv[++i]
    else if (!argv[i].startsWith('--')) prompt = argv[i]
  }
  // Como a codex-cli 0.179.0: cada conversa carregada mantém a trava aberta desde o começo
  // e o rollout desde o primeiro turno. É por eles que o Pitwall acha a que está na tela.
  const locks = path.join(home, 'thread-writer-locks')
  fs.mkdirSync(locks, { recursive: true })
  function load(thread) {
    const d = new Date(parseInt(thread.slice(0, 8) + thread.slice(9, 13), 16)), two = v => String(v).padStart(2, '0')
    const dir = path.join(home, 'sessions', String(d.getFullYear()), two(d.getMonth() + 1), two(d.getDate()))
    const rollout = path.join(dir, 'rollout-' + d.toISOString().slice(0, 19).replaceAll(':', '-') + '-' + thread + '.jsonl')
    return { thread, dir, rollout, lock: fs.openSync(path.join(locks, thread + '.lock'), 'w+'), file: fs.existsSync(rollout) ? fs.openSync(rollout, 'a+') : null }
  }
  let screen = load(resume ?? uuid7()), loaded = [screen]
  const write = ({ file }, row) => fs.appendFileSync(file, JSON.stringify(row) + '\n')
  function append(chat, template, text, trigger) {
    for (const line of template.trim().split('\n')) {
      const row = JSON.parse(line, (_k, v) => v === '@@TEXT@@' ? text : v)
      row.timestamp = new Date().toISOString()
      if (row.payload.turn_attribution) row.payload.turn_attribution.turn_trigger = trigger
      write(chat, row)
    }
  }
  let current = null
  function turn(chat, text, trigger) {
    const { thread, dir, rollout } = chat
    if (chat.file === null) {
      fs.mkdirSync(dir, { recursive: true })
      chat.file = fs.openSync(rollout, 'a+')
      write(chat, { timestamp: new Date().toISOString(), type: 'session_meta', payload: { id: thread, cwd: process.cwd(), source: 'cli', originator: process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE } })
    }
    append(chat, __USER_TURN__, text, trigger)
    trace('message', { via: trigger, thread, text })
    current = chat
    if (!HOLD.test(text)) end('Recebido.')
  }
  function end(text) {
    if (!current) return die(5, 'end fora de um turno')
    const { thread } = current
    append(current, __ASSISTANT__, text)
    current = null
    process.stdout.write('\r• ' + text + '\r\n› ')
    trace('turn:completed', { thread, text })
  }
  function order(action) {
    if (action.kind === 'end') return end(action.text)
    if (action.kind === 'prompt') return turn(screen, action.text, 'user')
    if (action.kind === 'new') {
      screen = load(uuid7())
      loaded.push(screen)
    } else if (action.kind === 'unload') {
      for (const chat of loaded) if (chat !== screen) for (const fd of [chat.lock, chat.file]) if (fd !== null) fs.closeSync(fd)
      loaded = [screen]
    } else return die(4, 'ação sem suporte no Terminal: ' + action.kind)
    trace('terminal:' + action.kind, { n: action.n, thread: screen.thread, rollout: screen.rollout })
  }
  process.stdout.write('>_ OpenAI Codex (stub e2e)\r\ndirectory: ' + process.cwd() + '\r\n› ')
  // Nada pode ser digitado neste terminal: um Enter aprovaria um comando.
  process.stdin.on('data', chunk => trace('terminal:typed', { text: chunk.toString('utf8') }))
  setInterval(() => { if (current) process.stdout.write('\r• Working (' + process.uptime().toFixed(1) + 's • esc to interrupt)') }, 500)
  await mcp()
  trace(resume ? 'terminal:resume' : 'terminal:start', { thread: screen.thread, rollout: screen.rollout })
  if (prompt) turn(screen, prompt, 'user')
  void follow(async action => order(action))
  for (;;) {
    await sleep(150)
    // Uma conversa carregada fora da tela também executa o que chega na fila dela.
    for (const chat of loaded) {
      const queue = queueDir(chat.thread)
      // RETIDA: aceita pela fila e nunca gravada, como com uma aprovação aberta na TUI.
      if (current || fs.existsSync(path.join(__CTL__, 'retain-' + chat.thread)) || !fs.existsSync(queue)) continue
      const next = fs.readdirSync(queue).filter(f => f.endsWith('.txt')).sort()[0]
      if (!next) continue
      const text = fs.readFileSync(path.join(queue, next), 'utf8')
      fs.rmSync(path.join(queue, next))
      turn(chat, text, 'queue')
    }
  }
}
`

export interface CrossProviderStubs {
  claude: string
  codex: string
  codexHome: string
  events(filter?: Partial<TraceEvent>): TraceEvent[]
  // Dá uma ordem à CLI daquela sessão. O número volta no evento que ela gerar.
  act(session: string, action: StubAction): number
  // Liga/desliga a retenção da fila do Codex no Terminal.
  retain(thread: string, on: boolean): void
}

export function installCrossProviderStubs(fake: FakeHome, traceFile: string): CrossProviderStubs {
  const ctl = join(fake.root, 'ctl')
  const codexHome = join(fake.home, '.codex')
  for (const dir of [ctl, codexHome]) mkdirSync(dir, { recursive: true })
  const install = (name: string, body: string) => {
    const values: Record<string, string> = {
      __HOLD__: HOLD.source,
      __TRACE__: traceFile,
      __CTL__: ctl,
      __USER_TURN__: queuedTurn(0, '@@TEXT@@'),
      __ASSISTANT__: assistantLine(0, '@@TEXT@@'),
    }
    const script = (PRELUDE + body).replace(/__[A-Z_]+__/g, (key) => JSON.stringify(values[key]))
    const file = join(fake.root, 'bin', name)
    writeFileSync(file, `#!${process.execPath}\n${script}`)
    chmodSync(file, 0o755)
    return file
  }
  let n = 0
  return {
    claude: install('stub-claude.cjs', CLAUDE),
    codex: install('stub-codex.cjs', CODEX),
    codexHome,
    events(filter = {}) {
      if (!existsSync(traceFile)) return []
      return readFileSync(traceFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as TraceEvent)
        .filter((e) => Object.entries(filter).every(([key, value]) => e[key] === value))
    },
    act(session, action) {
      const file = join(ctl, session, `${String(++n).padStart(4, '0')}.json`)
      mkdirSync(join(ctl, session), { recursive: true })
      writeFileSync(`${file}.tmp`, JSON.stringify({ n, ...action }))
      renameSync(`${file}.tmp`, file)
      return n
    },
    retain(thread, on) {
      const file = join(ctl, `retain-${thread}`)
      if (on) writeFileSync(file, '')
      else rmSync(file, { force: true })
    },
  }
}
