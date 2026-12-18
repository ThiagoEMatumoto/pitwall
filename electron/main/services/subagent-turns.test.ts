import {
  appendFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseSubagentTurns } from './chat-transcript'
import {
  clearSubagentCountCacheForTest,
  countSubagentTurns,
  readSubagentTurns,
} from './subagent-turns'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'subagent-turns-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function writeSubagentFile(sessionId: string, file: string, lines: object[]): void {
  const dir = join(root, sessionId, 'subagents')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, file), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

describe('countSubagentTurns', () => {
  it('conta linhas assistant em todos os arquivos da pasta subagents/', async () => {
    writeSubagentFile('sess1', 'agent-a.jsonl', [
      { type: 'assistant' },
      { type: 'user' },
      { type: 'assistant' },
    ])
    writeSubagentFile('sess1', 'agent-b.jsonl', [{ type: 'assistant' }, { type: 'system' }])
    expect(await countSubagentTurns(root, 'sess1')).toBe(3)
  })

  it('retorna 0 quando a pasta subagents/ não existe (degrada, não quebra)', async () => {
    expect(await countSubagentTurns(root, 'no-such-session')).toBe(0)
  })

  it('retorna 0 quando a pasta existe mas não há linhas assistant', async () => {
    writeSubagentFile('sess2', 'agent-a.jsonl', [{ type: 'user' }, { type: 'system' }])
    expect(await countSubagentTurns(root, 'sess2')).toBe(0)
  })

  it('ignora linhas inválidas (JSON parcial) sem quebrar', async () => {
    const dir = join(root, 'sess3', 'subagents')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'agent-a.jsonl'),
      '{"type":"assistant"}\n{ broken json\n{"type":"assistant"}\n',
    )
    expect(await countSubagentTurns(root, 'sess3')).toBe(2)
  })
})

// A contagem de antes, literal: arquivo inteiro, split por '\n', trim e JSON.parse.
function countSubagentTurnsWholeFile(dir: string, sessionId: string): number {
  const subDir = join(dir, sessionId, 'subagents')
  let count = 0
  for (const file of readdirSync(subDir).filter((f) => f.endsWith('.jsonl'))) {
    for (const raw of readFileSync(join(subDir, file), 'utf8').split('\n')) {
      const line = raw.trim()
      if (!line) continue
      try {
        if ((JSON.parse(line) as { type?: string }).type === 'assistant') count += 1
      } catch {
        // linha inválida ou parcial
      }
    }
  }
  return count
}

describe('countSubagentTurns — em blocos, com cache por arquivo', () => {
  beforeEach(() => clearSubagentCountCacheForTest())

  it('conta igual à leitura do arquivo inteiro, a cada append (CRLF, parcial, multibyte, linha maior que o bloco de leitura)', async () => {
    const dir = join(root, 'sess', 'subagents')
    mkdirSync(dir, { recursive: true })
    const a = join(dir, 'agent-a.jsonl')
    const b = join(dir, 'agent-b.jsonl')
    const big = JSON.stringify({ type: 'assistant', message: { content: 'é'.repeat(700_000) } })
    const steps: Array<[string, string]> = [
      [a, '{"type":"assistant"}\n{"type":"user"}\r\n'],
      [b, '{"type":"assistant","x":"ação"}\r\n{ broken\n'],
      [a, big + '\n'],
      [a, '{"type":"assistant"}'],
      [a, '\n{"type":"system","note":"assistant"}\n'],
      [b, '{"type":"assistant"}\n\n   \n{"type":"assistant"}'],
    ]
    for (const [file, text] of steps) {
      appendFileSync(file, text)
      expect(await countSubagentTurns(root, 'sess')).toBe(countSubagentTurnsWholeFile(root, 'sess'))
    }
    expect(await countSubagentTurns(root, 'sess')).toBe(6)
  })

  it('arquivo sem mudança sai do cache; append invalida', async () => {
    writeSubagentFile('s', 'agent-a.jsonl', [{ type: 'assistant' }])
    expect(await countSubagentTurns(root, 's')).toBe(1)
    const path = join(root, 's', 'subagents', 'agent-a.jsonl')
    expect(await countSubagentTurns(root, 's')).toBe(1)
    appendFileSync(path, JSON.stringify({ type: 'assistant' }) + '\n')
    expect(await countSubagentTurns(root, 's')).toBe(2)
  })
})

describe('readSubagentTurns — leitura incremental', () => {
  // Linhas no formato do .jsonl de subagente do claude (isSidechain, content em blocos).
  const assistant = (content: object[]) =>
    JSON.stringify({ type: 'assistant', isSidechain: true, message: { role: 'assistant', content } })
  const toolResult = JSON.stringify({
    type: 'user',
    isSidechain: true,
    message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] },
  })

  it('a cada append dá o mesmo resultado que reler o arquivo inteiro', () => {
    const dir = join(root, 'sess-inc', 'subagents')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'agent-a.jsonl')
    writeFileSync(file, '')
    const appends = [
      `${assistant([{ type: 'text', text: 'Vou ler o arquivo.' }])}\n`,
      `${assistant([{ type: 'tool_use', name: 'Read', input: { file_path: '/tmp/x.ts' } }])}\n${toolResult}\n`,
      assistant([{ type: 'text', text: 'Achei o problema.' }]).slice(0, 25),
      `${assistant([{ type: 'text', text: 'Achei o problema.' }]).slice(25)}\n`,
      assistant([{ type: 'text', text: 'Última, sem quebra de linha.' }]),
    ]
    let previous = readSubagentTurns(file)
    for (const piece of appends) {
      appendFileSync(file, piece)
      const now = readSubagentTurns(file)
      expect(now).toEqual(parseSubagentTurns(readFileSync(file, 'utf8')))
      // O chat compara o publicado com o novo: mudança = objeto novo.
      expect(now).not.toBe(previous)
      previous = now
    }
    expect(readSubagentTurns(file)).toBe(previous)
  })
})
