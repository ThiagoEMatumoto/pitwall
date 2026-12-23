// `codex app-server` simulado por stdio, para testes que sobem a sessão nativa de
// verdade. Cada chamada recebida vai para um JSONL; `fail` faz o método responder erro.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SCRIPT = `
const fs = require('node:fs'), dir = __dirname
const write = msg => process.stdout.write(JSON.stringify(msg) + '\\n')
let threadId
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params: p } = JSON.parse(line)
  if (!method || id === undefined) return
  fs.appendFileSync(dir + '/calls.jsonl', JSON.stringify({ method, params: p, cwd: process.cwd() }) + '\\n')
  if (fs.existsSync(dir + '/fail-' + method.replace('/', '-')))
    return write({ id, error: { code: -1, message: 'stub' } })
  if (method === 'model/list') return write({ id, result: { data: [
    {model:'codex-test',supportedReasoningEfforts:[{reasoningEffort:'high'}, {reasoningEffort:'xhigh'}]},
  ] } })
  if (method === 'thread/start' || method === 'thread/resume') {
    threadId = p.threadId || require('node:crypto').randomUUID()
    return write({ id, result: { model: p.model || 'codex-test', thread: { id: threadId, turns: [] } } })
  }
  if (method === 'turn/start') {
    const turn = { id: 'v1', status: 'inProgress', items: [] }
    write({ id, result: { turn } })
    return write({ method: 'turn/completed', params: { threadId, turn: { ...turn, status: 'completed' } } })
  }
  write({ id, result: {} })
})
`

export interface StubCall {
  method: string
  cwd: string
  params: Record<string, unknown> & { input?: { text: string }[] }
}

export function installCodexStub(dir: string) {
  const script = join(dir, 'codex.cjs')
  writeFileSync(script, SCRIPT)
  const log = join(dir, 'calls.jsonl')
  return {
    command: `${process.execPath} ${script}`,
    fail: (method: string) => writeFileSync(join(dir, `fail-${method.replace('/', '-')}`), ''),
    calls: (method: string): StubCall[] =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as StubCall)
            .filter((call) => call.method === method)
        : [],
  }
}
