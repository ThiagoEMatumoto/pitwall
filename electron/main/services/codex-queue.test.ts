/** @vitest-environment node */
// Fila do Codex no Terminal com um executável de verdade (script), sem a CLI real: o
// que importa é o argv que sai daqui e como cada desfecho do processo é lido.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const seam = vi.hoisted(() => ({
  command: '',
  thread: null as { threadId: string; cwd: string } | 'ambiguous' | 'undecidable' | null,
  onLookup: null as null | (() => void),
}))
vi.mock('./db', () => ({
  getDb: () => ({ prepare: () => ({ get: () => ({ value: seam.command }) }) }),
}))
vi.mock('./custom-env', () => ({ sessionSpawnEnv: () => process.env }))
vi.mock('./codex-thread', () => ({
  codexTerminalThread: async () => (seam.onLookup?.(), seam.thread),
}))

import { codexCliQueue } from './codex-queue'

const THREAD = '01a29c18-f54a-7b81-ad41-c0c4fe979432'
let dir: string

function fakeCodex(body: string): void {
  seam.command = join(dir, 'codex')
  writeFileSync(
    seam.command,
    `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a" >> '${dir}/argv'; done\n${body}\n`,
  )
  chmodSync(seam.command, 0o755)
}
async function cliQueue(timeout?: number) {
  const cli = await codexCliQueue('s1', 1, timeout)
  if (!cli || !('submit' in cli)) throw new Error('sem fila')
  return cli
}
const argv = () => readFileSync(join(dir, 'argv'), 'utf8').split('\0').slice(0, -1)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pitwall-codex-queue-'))
  seam.thread = { threadId: THREAD, cwd: dir }
  seam.onLookup = null
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

describe('codexCliQueue', () => {
  it('entrega o texto como um argumento só, sem passar por shell', async () => {
    fakeCodex(`echo "Queued message 01a29c19-10ca-7460-b2f6-9064286314ba for thread ${THREAD}."`)
    const text = `linha 1\n$(touch ${dir}/pwned) "aspas" 'simples'; fim`
    const cli = await cliQueue()
    expect(cli.threadId).toBe(THREAD)
    expect(await cli.submit(text)).toBe('accepted')
    expect(argv()).toEqual(['queue', '--thread', THREAD, '--message', text])
    expect(existsSync(join(dir, 'pwned'))).toBe(false)
  })

  it('texto que começa com hífen não vira opção da CLI', async () => {
    fakeCodex('exit 0')
    await (await cliQueue()).submit('--help')
    expect(argv().at(-1)).toBe(' --help')
  })

  it('leva os argumentos que o usuário pôs em codex_command', async () => {
    fakeCodex('exit 0')
    seam.command += ' --profile trabalho'
    await (await cliQueue()).submit('oi')
    expect(argv().slice(0, 3)).toEqual(['--profile', 'trabalho', 'queue'])
  })

  it('sem conversa identificada (nenhum turno ainda) não há fila', async () => {
    seam.thread = null
    expect(await codexCliQueue('s1', 1)).toBeNull()
  })

  it('conversa ainda sem definição: pede para segurar, sem procurar o binário', async () => {
    seam.command = 'codex-de-teste'
    const mark = join(dir, 'procurou')
    const shell = join(dir, 'shell')
    writeFileSync(shell, `#!/bin/sh\ntouch '${mark}'\n`)
    chmodSync(shell, 0o755)
    vi.stubEnv('SHELL', shell)
    seam.thread = 'ambiguous'
    expect(await codexCliQueue('s1', 1)).toEqual({ held: 'thread-ambiguous' })
    expect(existsSync(mark)).toBe(false)
  })

  it('um /new enquanto o binário é procurado: segura', async () => {
    fakeCodex('exit 0')
    let lookups = 0
    seam.onLookup = () => {
      if (++lookups === 2) seam.thread = 'ambiguous'
    }
    expect(await codexCliQueue('s1', 1)).toEqual({ held: 'thread-ambiguous' })
    expect(existsSync(join(dir, 'argv'))).toBe(false)
  })

  it('sem como saber qual conversa está aberta: recusa com o motivo, sem chamar a CLI', async () => {
    fakeCodex('exit 0')
    seam.thread = 'undecidable'
    expect(await codexCliQueue('s1', 1)).toEqual({ refused: expect.stringMatching(/mais de uma/) })
    expect(existsSync(join(dir, 'argv'))).toBe(false)
  })

  // Achar o binário passa pelo shell de login e pode levar segundos.
  it('um /resume enquanto o binário é procurado: vale a conversa de agora', async () => {
    fakeCodex('exit 0')
    const bin = seam.command
    seam.command = 'codex-de-teste'
    const mark = join(dir, 'procurando')
    const shell = join(dir, 'shell')
    writeFileSync(shell, `#!/bin/sh\nsleep 0.2\ntouch '${mark}'\necho '${bin}'\n`)
    chmodSync(shell, 0o755)
    vi.stubEnv('SHELL', shell)
    seam.onLookup = () => {
      if (existsSync(mark)) seam.thread = { threadId: 'depois-do-resume', cwd: dir }
    }
    const cli = await cliQueue()
    expect(cli.threadId).toBe('depois-do-resume')
    rmSync(shell)
    expect(await cli.submit('oi')).toBe('accepted')
    expect(argv()).toEqual(['queue', '--thread', 'depois-do-resume', '--message', 'oi'])
  })

  it('CLI antiga (subcomando desconhecido) ou ausente: recusada', async () => {
    fakeCodex('echo "error: unrecognized subcommand" >&2; exit 2')
    expect(await (await cliQueue()).submit('oi')).toBe('rejected')
    seam.command = join(dir, 'nao-existe')
    expect(await (await cliQueue()).submit('oi')).toBe('rejected')
  })

  it('CLI que não termina: incerta, porque pode ter aceitado antes de travar', async () => {
    fakeCodex('exec sleep 30')
    expect(await (await cliQueue(200)).submit('oi')).toBe('uncertain')
  })
})
