// @vitest-environment node
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  codexHistory,
  codexOriginator,
  codexPriorSessions,
  codexResumeTarget,
  codexRolloutPath,
  codexTerminalThread,
  codexTranscriptPath,
  saveCodexSessionTitle,
} from './codex-thread'

// Sem /proc (macOS): vale a marca da sessão no cabeçalho.
const NO_PROC = '/sem-proc'
let db: Database.Database
let home: string
let day: string
const started = new Date(2026, 4, 19, 23, 59).getTime()
vi.mock('./db', () => ({ getDb: () => db }))

function add(id: string, original?: string) {
  db.prepare(
    `INSERT INTO sessions (id,provider,repo_id,feature_id,title,started_at,launch_json,spawn_args)
      VALUES (?, 'codex', 'r', null, 'Dev', ?, ?, ?)`,
  ).run(
    id,
    started + (original ? 1000 : 0),
    original ? JSON.stringify({ codexOrigin: { session: original, started } }) : null,
    JSON.stringify({ cwd: home, permissionMode: 'plan' }),
  )
}
async function write(id: string, overrides = {}, folder = day) {
  const thread = randomUUID()
  const path = join(folder, 'rollout-2026-05-19T23-59-04-' + thread + '.jsonl')
  const payload = {
    id: thread,
    originator: codexOriginator(id),
    cwd: home,
    source: 'cli',
    ...overrides,
  }
  await writeFile(path, JSON.stringify({ type: 'session_meta', payload }) + '\n')
  return { path, thread }
}

beforeEach(async () => {
  db = new Database(':memory:')
  db.exec(`CREATE TABLE sessions(id,provider,repo_id,feature_id,title,started_at,launch_json,spawn_args,
    title_source,auto_title,auto_title_source,auto_title_at);
    CREATE TABLE repos(id,label);
    INSERT INTO repos VALUES ('r','App');`)
  home = await mkdtemp(join(tmpdir(), 'pitwall-thread-'))
  vi.stubEnv('CODEX_HOME', home)
  day = join(home, 'sessions', '2026', '05', '19')
  await mkdir(day, { recursive: true })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  db.close()
  await rm(home, { recursive: true, force: true })
})

it('distingue sessões simultâneas e não confia em forks, subagentes ou outra pasta', async () => {
  const a = randomUUID(),
    b = randomUUID(),
    c = randomUUID()
  add(a)
  add(b)
  add(c)
  const first = await write(a)
  const second = await write(b)
  await write(a, { forked_from_id: first.thread })
  await write(b, { parent_thread_id: second.thread })
  await write(c, { cwd: tmpdir() })
  expect(await codexTranscriptPath(a)).toBe(first.path)
  expect(await codexTranscriptPath(b)).toBe(second.path)
  expect(await codexTranscriptPath(c)).toBeNull()
  expect(await codexTranscriptPath(first.path)).toBeNull()
  await rm(first.path)
  await symlink(second.path, first.path)
  expect(await codexTranscriptPath(a)).toBeNull()
})
it('recusa origem ambígua, id diferente do nome e sessões de outro provedor', async () => {
  const a = randomUUID(),
    b = randomUUID(),
    c = randomUUID()
  add(a)
  add(b)
  add(c)
  await write(a)
  await write(a)
  await write(b, { id: randomUUID() })
  await write(c)
  db.prepare("UPDATE sessions SET provider='claude' WHERE id=?").run(c)
  for (const id of [a, b, c]) expect(await codexTranscriptPath(id)).toBeNull()
})
it('retoma após meia-noite, mantém a política e impede duas instâncias da mesma conversa', async () => {
  const a = randomUUID(),
    b = randomUUID()
  add(a)
  const tomorrow = join(day, '..', '20')
  await mkdir(tomorrow)
  const { thread } = await write(a, {}, tomorrow)
  expect(await codexResumeTarget(a, () => false)).toMatchObject({
    threadId: thread,
    args: { permissionMode: 'plan' },
  })
  add(b, a)
  expect(await codexHistory((id) => id === b)).toEqual([])
  await expect(codexResumeTarget(a, (id) => id === b)).rejects.toThrow(/já está aberta/)
  await expect(codexResumeTarget(a, () => false)).rejects.toThrow(/Atualize/)
  expect(await codexHistory(() => false)).toEqual([
    { sessionId: b, project: 'App', title: 'Dev', available: true, startedAt: started + 1000 },
  ])
  expect(await codexResumeTarget(b, () => false)).toMatchObject({ threadId: thread, prior: [b, a] })
})

it.each([
  ['Dev', 'manual'],
  ['App', null],
])('preserves legacy Codex name %s without locking the default', (name, source) => {
  const original = randomUUID()
  const resumed = randomUUID()
  add(original)
  db.prepare('UPDATE sessions SET title=? WHERE id=?').run(name, original)
  add(resumed, original)
  expect(saveCodexSessionTitle(resumed, name, { previousId: original })).toBe(source)
})

it('keeps the title and its source when resuming the same conversation', async () => {
  const original = randomUUID()
  const resumed = randomUUID()
  add(original)
  await write(original)
  expect(saveCodexSessionTitle(original, 'Dev', {})).toBeNull()
  db.prepare(
    "UPDATE sessions SET auto_title='Fix login', auto_title_source='self', auto_title_at=42 WHERE id=?",
  ).run(original)
  const target = await codexResumeTarget(original, () => false)
  add(resumed, original)
  expect(
    saveCodexSessionTitle(resumed, target.row.title!, {
      manual: true,
      previousId: target.prior[0],
    }),
  ).toBeNull()
  expect(db.prepare('SELECT * FROM sessions WHERE id=?').get(resumed)).toMatchObject({
    title: 'Dev',
    title_source: null,
    auto_title: 'Fix login',
    auto_title_source: 'self',
    auto_title_at: 42,
  })
  expect(await codexHistory(() => false)).toMatchObject([
    { sessionId: resumed, title: 'Fix login' },
  ])
})

it('explicit names remain manual on resume and take priority over generated titles', async () => {
  const original = randomUUID()
  const resumed = randomUUID()
  add(original)
  expect(saveCodexSessionTitle(original, 'User name', { manual: true })).toBe('manual')
  db.prepare("UPDATE sessions SET auto_title='Generated' WHERE id=?").run(original)
  add(resumed, original)
  expect(saveCodexSessionTitle(resumed, 'User name', { previousId: original })).toBe('manual')
  expect(await codexHistory(() => false)).toMatchObject([
    { sessionId: resumed, title: 'User name' },
  ])
})

it('keeps the handoff alias in Codex history', async () => {
  const id = randomUUID()
  add(id)
  db.prepare("UPDATE sessions SET auto_title='Generated', spawn_args=? WHERE id=?").run(
    JSON.stringify({ cwd: home, handoffChild: true }),
    id,
  )
  expect(await codexHistory(() => false)).toMatchObject([{ title: 'Dev' }])
})

it('lista as outras sessões da mesma conversa, e nada para outro provedor', () => {
  const [a, b, c, other] = Array.from({ length: 4 }, () => randomUUID())
  add(a)
  add(b, a)
  add(c, a)
  add(other)
  expect(codexPriorSessions(c).sort()).toEqual([a, b].sort())
  expect(codexPriorSessions(other)).toEqual([])
  db.prepare("UPDATE sessions SET provider='claude' WHERE id=?").run(c)
  expect(codexPriorSessions(c)).toEqual([])
  expect(codexPriorSessions(randomUUID())).toEqual([])
})

it('resolves a stale workspace ID only within its original Codex conversation', async () => {
  const original = randomUUID()
  const latest = randomUUID()
  const other = randomUUID()
  add(original)
  add(latest, original)
  add(other)
  const { thread } = await write(original)
  await write(other)
  await expect(codexResumeTarget(original, () => false)).rejects.toThrow(/Atualize/)
  expect(await codexResumeTarget(original, () => false, 'workspace')).toMatchObject({
    threadId: thread,
    row: { id: latest },
    prior: [latest, original],
  })
  await expect(codexResumeTarget(original, (id) => id === latest, 'workspace')).rejects.toThrow(
    /já está aberta/,
  )
})

it('binds native resume to the server id and never falls back to a terminal in the same directory', async () => {
  const id = randomUUID()
  add(id)
  await write(id)
  const save = (threadId: string | null, codexEmpty = false) =>
    db.prepare('UPDATE sessions SET launch_json=?, spawn_args=? WHERE id=?').run(
      JSON.stringify({
        codexOrigin: { session: id, started },
        codexThreadId: threadId,
        codexEmpty,
      }),
      JSON.stringify({
        cwd: home,
        codexNative: true,
        codexEffort: 'high',
        model: 'codex-test',
        permissionMode: 'plan',
      }),
      id,
    )
  save(null)
  await expect(codexResumeTarget(id, () => false)).rejects.toThrow()
  const threadId = randomUUID()
  save(threadId, true)
  expect(await codexResumeTarget(id, () => false, 'workspace')).toMatchObject({ empty: true })
  save(threadId)
  expect((await codexResumeTarget(id, () => false, 'workspace')).empty).toBe(false)
  expect(await codexResumeTarget(id, () => false)).toMatchObject({
    threadId,
    args: { codexNative: true, codexEffort: 'high', model: 'codex-test', permissionMode: 'plan' },
  })
  expect(await codexHistory(() => false)).toMatchObject([{ sessionId: id, available: true }])
  expect(await codexTranscriptPath(id)).toBeNull()
  await expect(codexResumeTarget(id, () => true)).rejects.toThrow()
})

it('codexTerminalThread devolve o id só depois do primeiro turno e nunca para o Chat', async () => {
  const id = randomUUID()
  add(id)
  expect(await codexTerminalThread(id, 1, NO_PROC)).toBeNull()
  const { thread } = await write(id)
  expect(await codexTerminalThread(id, 1, NO_PROC)).toEqual({ threadId: thread, cwd: home })
  db.prepare('UPDATE sessions SET spawn_args=? WHERE id=?').run(
    JSON.stringify({ cwd: home, codexNative: true }),
    id,
  )
  expect(await codexTerminalThread(id, 1, NO_PROC)).toBeNull()
})

it('codexRolloutPath acha o arquivo pelo id da conversa (UUIDv7 leva a data)', async () => {
  // Mesma forma do id real: os 48 bits iniciais são o instante em ms.
  const v7 = (at: number) => {
    const hex = at.toString(16).padStart(12, '0')
    return `${hex.slice(0, 8)}-${hex.slice(8)}-7b81-ad41-c0c4fe979432`
  }
  const id = v7(started)
  const path = join(day, `rollout-2026-05-19T23-59-04-${id}.jsonl`)
  expect(codexRolloutPath(id)).toBeNull()
  await writeFile(path, '')
  expect(codexRolloutPath(id)).toBe(path)
  // cc do claude (v4) nunca é procurado aqui.
  expect(codexRolloutPath(randomUUID())).toBeNull()
  expect(codexRolloutPath('../../etc/passwd')).toBeNull()
})

it.each<[string, (id: string) => Promise<unknown>]>([
  ['/new no mesmo dia', (id) => write(id)],
  [
    '/new dias depois',
    async (id) => {
      const later = join(home, 'sessions', '2026', '06', '02')
      await mkdir(later, { recursive: true })
      return write(id, {}, later)
    },
  ],
  ['/fork ou edição de uma mensagem', (id) => write(id, { forked_from_id: randomUUID() })],
  ['/new em outra pasta', (id) => write(id, { cwd: tmpdir() })],
])('não escolhe o destino da entrega depois de %s', async (_name, change) => {
  const id = randomUUID()
  add(id)
  const { thread, path } = await write(id)
  expect(await codexTerminalThread(id, 1, NO_PROC)).toEqual({ threadId: thread, cwd: home })
  expect(await codexTranscriptPath(id)).toBe(path)
  await change(id)
  expect(await codexTerminalThread(id, 1, NO_PROC)).toBe('undecidable')
  // O histórico e a retomada seguem na conversa já identificada.
  expect(await codexTranscriptPath(id)).toBe(path)
  expect(await codexResumeTarget(id, () => false)).toMatchObject({ threadId: thread })
})

it('conta também o /new feito depois de retomar, e ignora outras sessões e subagentes', async () => {
  const [original, resumed, other] = [randomUUID(), randomUUID(), randomUUID()]
  add(original)
  add(resumed, original)
  add(other)
  const { thread } = await write(original)
  await write(other)
  await write(original, { parent_thread_id: thread, forked_from_id: thread })
  expect(await codexTerminalThread(resumed, 1, NO_PROC)).toEqual({ threadId: thread, cwd: home })
  await write(resumed)
  expect(await codexTerminalThread(resumed, 1, NO_PROC)).toBe('undecidable')
})

// Árvore de /proc com o shape medido em sessões reais (codex 0.179): a PTY é o próprio
// codex, que mantém abertos para escrita o rollout da conversa e os dos subagentes.
describe('conversa aberta pelo processo do Codex', () => {
  const PTY = 100
  let proc: string
  async function run(pid: number, ppid: number, comm: string, open: string[] = [], flags = '02102002') {
    const dir = join(proc, String(pid))
    await mkdir(join(dir, 'fd'), { recursive: true })
    await mkdir(join(dir, 'fdinfo'), { recursive: true })
    await writeFile(join(dir, 'stat'), `${pid} (${comm}) S ${ppid} 0 0`)
    await symlink('socket:[1]', join(dir, 'fd', '3'))
    for (const [i, path] of open.entries()) {
      await symlink(path, join(dir, 'fd', String(10 + i)))
      await writeFile(join(dir, 'fdinfo', String(10 + i)), `pos:\t0\nflags:\t${flags}\nmnt_id:\t1\n`)
    }
  }
  const at = (id: string) => codexTerminalThread(id, PTY, proc)
  const subagent = (parent: string) => ({
    parent_thread_id: parent,
    forked_from_id: parent,
    source: { subagent: { thread_spawn: { parent_thread_id: parent } } },
  })
  let id: string
  beforeEach(async () => {
    proc = join(home, 'proc')
    id = randomUUID()
    add(id)
    await run(1, 0, 'electron')
  })

  it('a conversa atual, com os subagentes abertos', async () => {
    const main = await write(id)
    const sub = await write(id, subagent(main.thread))
    await run(PTY, 1, 'codex', [main.path, sub.path])
    expect(await at(id)).toEqual({ threadId: main.thread, cwd: home })
  })

  it('acha o codex abaixo do shell da PTY, e não o de outra aba', async () => {
    const main = await write(id)
    const other = await write(randomUUID())
    await run(PTY, 1, 'zsh')
    await run(101, PTY, 'node')
    await run(102, 101, 'codex', [main.path])
    await run(200, 1, 'codex', [other.path])
    expect(await at(id)).toEqual({ threadId: main.thread, cwd: home })
  })

  it.each([
    ['de outra sessão do Pitwall', {}],
    ['aberta fora do Pitwall, em outra pasta', { originator: 'codex-tui', cwd: '/tmp' }],
    ['do VS Code', { originator: 'codex_vscode', source: 'vscode' }],
  ])('/resume para uma conversa %s: vai para a que está na tela', async (_name, meta) => {
    await write(id)
    const resumed = await write(randomUUID(), meta)
    await run(PTY, 1, 'codex', [resumed.path])
    expect(await at(id)).toEqual({ threadId: resumed.thread, cwd: home })
  })

  it('/new: a nova quando só ela está aberta, e nada enquanto não tem turno', async () => {
    await write(id)
    await run(PTY, 1, 'codex')
    expect(await at(id)).toBeNull()
    const next = await write(id)
    await rm(join(proc, String(PTY)), { recursive: true })
    await run(PTY, 1, 'codex', [next.path])
    expect(await at(id)).toEqual({ threadId: next.thread, cwd: home })
  })

  // Shape medido na TUI 0.179: a trava da conversa abre com ela, o rollout só no 1º turno.
  const lock = (thread: string) => join(home, 'thread-writer-locks', `${thread}.lock`)
  async function reopen(rollouts: string[], locks: string[]) {
    await rm(join(proc, String(PTY)), { recursive: true, force: true })
    await run(PTY, 1, 'codex', rollouts)
    for (const [i, path] of locks.entries()) {
      await symlink(path, join(proc, String(PTY), 'fd', String(50 + i)))
      await writeFile(join(proc, String(PTY), 'fdinfo', String(50 + i)), 'flags:\t02100002\n')
    }
  }

  it('/new sem turno: só a antiga tem rollout, mas não é ela que está na tela', async () => {
    const [old, next] = [await write(id), await write(id)]
    const coordination = join(home, 'thread-writer-locks', '.coordination.lock')
    await reopen([old.path], [lock(old.thread), coordination])
    expect(await at(id)).toEqual({ threadId: old.thread, cwd: home })
    await reopen([old.path], [lock(old.thread), lock(next.thread)])
    expect(await at(id)).toBe('ambiguous')
    await reopen([old.path, next.path], [lock(old.thread), lock(next.thread)])
    expect(await at(id)).toBe('ambiguous')
    await reopen([next.path], [lock(next.thread)])
    expect(await at(id)).toEqual({ threadId: next.thread, cwd: home })
  })

  it('/resume: espera a anterior fechar', async () => {
    const [left, resumed] = [await write(id), await write(randomUUID())]
    await reopen([left.path, resumed.path], [lock(left.thread), lock(resumed.thread)])
    expect(await at(id)).toBe('ambiguous')
    await reopen([resumed.path], [lock(resumed.thread)])
    expect(await at(id)).toEqual({ threadId: resumed.thread, cwd: home })
  })

  it('subagente: com trava e rollout não atrapalha; só com a trava, ainda não se sabe', async () => {
    const main = await write(id)
    const sub = await write(id, subagent(main.thread))
    await reopen([main.path], [lock(main.thread), lock(sub.thread)])
    expect(await at(id)).toBe('ambiguous')
    await reopen([main.path, sub.path], [lock(main.thread), lock(sub.thread)])
    expect(await at(id)).toEqual({ threadId: main.thread, cwd: home })
  })

  it('sessão nova sem nenhum turno, mesmo sem a pasta de conversas', async () => {
    await rm(join(home, 'sessions'), { recursive: true })
    await reopen([], [lock(randomUUID())])
    expect(await at(id)).toBe('ambiguous')
  })

  it('/fork do usuário é conversa principal', async () => {
    const forked = await write(id, { forked_from_id: randomUUID() })
    await run(PTY, 1, 'codex', [forked.path])
    expect(await at(id)).toEqual({ threadId: forked.thread, cwd: home })
  })

  it.each(['exec', 'mcp'])('ignora um `codex %s` rodando dentro da sessão', async (source) => {
    const main = await write(id)
    const nested = await write(id, { source })
    await run(PTY, 1, 'codex')
    await run(101, PTY, 'codex', [nested.path])
    // Logo depois de um /new só o aninhado está aberto.
    expect(await at(id)).toBeNull()
    await rm(join(proc, String(PTY)), { recursive: true })
    await run(PTY, 1, 'codex', [main.path])
    expect(await at(id)).toEqual({ threadId: main.thread, cwd: home })
  })

  it('duas principais abertas, ou uma que não dá para ler: não escolhe', async () => {
    const [a, b] = [await write(id), await write(id)]
    await run(PTY, 1, 'codex', [a.path, b.path])
    expect(await at(id)).toBe('ambiguous')
    await rm(join(proc, String(PTY)), { recursive: true })
    await run(PTY, 1, 'codex', [a.path, b.path + ' (deleted)'])
    expect(await at(id)).toBe('ambiguous')
  })

  it('ignora quem só lê um rollout', async () => {
    const [mine, read] = [await write(id), await write(randomUUID())]
    await run(PTY, 1, 'codex', [mine.path])
    await run(101, PTY, 'tail', [read.path], '0100000')
    expect(await at(id)).toEqual({ threadId: mine.thread, cwd: home })
  })

  it('processo morto: nada a entregar, mesmo com a marca no disco', async () => {
    await write(id)
    expect(await at(id)).toBeNull()
    expect(await codexTerminalThread(id, null, proc)).toBeNull()
  })

  it('sem permissão para ver os arquivos do processo: vale a marca', async () => {
    const main = await write(id)
    await run(PTY, 1, 'codex', [main.path])
    await chmod(join(proc, String(PTY), 'fd'), 0)
    expect(await at(id)).toEqual({ threadId: main.thread, cwd: home })
    await chmod(join(proc, String(PTY), 'fd'), 0o700)
  })

  it.skipIf(process.platform !== 'linux')('lê o /proc de verdade', async () => {
    const [mine, resumed] = [await write(id), await write(randomUUID())]
    const child = spawn(
      'sh',
      ['-c', '"$0" -e "$1" "$2"; :', process.execPath, "require('fs').openSync(process.argv[1],'a+');console.log(1);setInterval(()=>{},1e3)", resumed.path],
      { stdio: ['ignore', 'pipe', 'ignore'], detached: true },
    )
    try {
      await once(child.stdout, 'data')
      expect(await codexTerminalThread(id, child.pid!)).toEqual({ threadId: resumed.thread, cwd: home })
      expect(mine.thread).not.toBe(resumed.thread)
    } finally {
      process.kill(-child.pid!)
    }
  })
})
