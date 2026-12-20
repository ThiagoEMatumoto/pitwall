// Dois processos de CLI simulados. A descoberta MCP usa o servidor HTTP real,
// assim como os relatórios das filhas. Nenhum perfil existente é copiado.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp, REPO_ROOT, writeCopyPrefs } from '../driver/launch'
import { randomUUID } from 'node:crypto'
import { createFakeHome } from '../driver/fake-home'
import { cleanCopy, mcpAs, waitFor } from '../driver/crew-seed'
import { writeRoomClaudeStub, roomStubLogs } from '../driver/room-stub'

const fake = createFakeHome()
const userDataDir = join(fake.root, 'userdata')
const repo = join(fake.root, 'demo')
mkdirSync(repo)
mkdirSync(userDataDir)
const options = { userDataDir, env: fake.env }
try {
  const boot = await launchApp(options)
  await boot.app.close()
  const now = Date.now()
  const [mother, child, motherCc, childCc, handoffId] = Array.from({ length: 5 }, () =>
    randomUUID(),
  )
  const dir = join(fake.home, '.claude/projects/demo')
  mkdirSync(dir, { recursive: true })
  for (const id of [motherCc, childCc]) {
    writeFileSync(
      join(dir, id + '.jsonl'),
      JSON.stringify({
        type: 'user',
        sessionId: id,
        message: { role: 'user', content: 'Original request' },
      }) + '\n',
    )
  }
  await cleanCopy(userDataDir, (db) => {
    db.run('INSERT INTO projects (id,name,created_at,updated_at,position) VALUES (?,?,?,?,?)', [
      'demo',
      'Demo',
      now,
      now,
      0,
    ])
    db.run(
      'INSERT INTO repos (id,project_id,label,path,position,created_at) VALUES (?,?,?,?,?,?)',
      ['repo', 'demo', 'Projeto', repo, 0, now],
    )
    for (const [id, cc, title] of [
      [mother, motherCc, 'parent'],
      [child, childCc, 'review'],
    ]) {
      db.run(
        "INSERT INTO sessions (id,repo_id,cc_session_id,title,title_source,status,started_at,ended_at) VALUES (?, 'repo', ?, ?, 'manual', 'ended', ?, ?)",
        [id, cc, title, now, now],
      )
    }
    db.run(
      "INSERT INTO handoffs (id,mother_session_id,child_session_id,target_repo_id,task,composed_prompt,status,mode,created_at,updated_at) VALUES (?,?,?,'repo','review','review','running','plan',?,?)",
      [handoffId, mother, child, now, now],
    )
  })
  writeCopyPrefs(userDataDir, {
    vault_root: fake.root,
    claude_command: writeRoomClaudeStub(
      fake,
      join(REPO_ROOT, 'shared/tui/__fixtures__/claude-2.1.286-permission-bash.ansi'),
    ),
    codex_command: fake.fakeCliPath('codex'),
    'app.showIntroOnBoot': 'false',
    'handoffs.requireApproval': 'false',
  })
  const { app, page } = await launchApp(options)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  try {
    const transfer = page
      .evaluate(
        (ccSessionId) =>
          window.api.baton.pass({ ccSessionId, provider: 'codex', briefing: 'Review pending' }),
        motherCc,
      )
      .then(
        (value) => ({ value }),
        (error) => ({ error }),
      )
    let successor = ''
    assert(
      await waitFor(
        page,
        'Codex',
        async () => {
          const graph = await page.evaluate(() => window.api.sessionGraph.get())
          successor = graph.nodes.find((n) => n.provider === 'codex')?.sessionId ?? ''
          return Boolean(successor)
        },
        15000,
      ),
    )
    const client = await mcpAs(userDataDir, fake.root, successor)
    await client.listTools()
    const outcome = await transfer
    if ('error' in outcome) throw outcome.error
    assert.equal(outcome.value.relinkedChildren, 1)
    const before = await client.call('handoff_result', { handoffId })
    assert.equal(before.status, 'interrupted')
    assert.equal(before.canResumeForMessage, true)
    const result = await client.call('handoff_message', {
      handoffId,
      resumeInterrupted: true,
      text: 'RECOVERY-PROBE',
    })
    assert.equal(result.resumed, true)
    assert(
      await waitFor(
        page,
        'MCP delivery',
        async () =>
          roomStubLogs(fake).some(
            (log) =>
              log.text.includes('--resume ' + childCc) && log.text.includes('line:RECOVERY-PROBE'),
          ),
        15000,
      ),
    )
    const resumed = (await page.evaluate(() => window.api.handoffs.list())).find(
      (h) => h.id === handoffId,
    )
    assert(resumed?.childSessionId && resumed.childSessionId !== child)
    const worker = await mcpAs(userDataDir, fake.root, resumed.childSessionId)
    await worker.call('handoff_report', { handoffId, summary: 'RECOVERY-REPLY' })
    const response = await client.call('handoff_result', { handoffId })
    assert.equal(response.summary, 'RECOVERY-REPLY')
    assert.deepEqual(errors, [])
    console.log('PASS interrupted Claude child resumed by Codex and replied over MCP')
  } finally {
    await app.close()
  }
} finally {
  fake.cleanup()
}
