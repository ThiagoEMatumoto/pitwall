// Real Electron, renderer, IPC and queue. Only the Codex stdio peer is simulated.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { captureLogs } from '../driver/capture'
import { cleanCopy, waitFor } from '../driver/crew-seed'
import { createFakeHome } from '../driver/fake-home'
import { launchApp, REPO_ROOT, writeCopyPrefs } from '../driver/launch'
import { goToArea, waitReady } from '../driver/nav'

const fake = createFakeHome()
const repo = join(fake.root, 'repo')
const cli = join(fake.root, 'codex-stub')
const userDataDir = join(fake.root, 'userdata')
const out = join(REPO_ROOT, '.cm-drive', 'screenshots', 'codex-native')
const logs = join(REPO_ROOT, '.cm-drive', 'logs')
const trace = join(logs, `codex-native-${Date.now()}.jsonl`)
const options = {
  userDataDir,
  env: { ...fake.env, CODEX_HOME: join(fake.home, '.codex'), CM_DRIVE_SAFE: '1' },
}
const threadId = '12345678-0000-4000-8000-000000000001'
const model = 'codex-test'
const prompt = 'Confira as alterações.'
const followUp = 'Resuma a revisão.'
const afterRestart = 'A conversa continuou?'

// Persist actual completed turns in the disposable home. A new thread cannot
// accidentally pass the resume check by returning a prebuilt conversation.
const stub = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const rl = require('node:readline').createInterface({ input: process.stdin })
const history = path.join(__dirname, 'turns.json')
const threadId = ${JSON.stringify(threadId)}
const record = (...fields) => fs.appendFileSync(${JSON.stringify(
  trace,
)}, JSON.stringify(fields) + '\n')
const write = msg => process.stdout.write(JSON.stringify(msg) + '\n')
let turns = [], current = null
const event = (method, params) => write({method, params:{threadId,turnId:current.id,...params}})
function complete(text) {
  const answer = {type:'agentMessage', id:'answer', text}
  event('item/completed', {item:answer})
  current.items.push(answer)
  current.status = 'completed'
  turns.push(current)
  fs.writeFileSync(history, JSON.stringify(turns))
  record('completed', current.id)
  event('turn/completed', {turn:current})
  current = null
}
rl.on('line', line => {
  const {id, method, params:p, result} = JSON.parse(line)
  const reply = result => write({id,result})
  if (method === 'initialize') return reply({userAgent:'fake-codex'})
  if (method === 'initialized') return
  if (method === 'model/list') return reply({
    data:[{
      id:'m1', model:${JSON.stringify(model)}, displayName:'Codex Demo',
      supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}],
      defaultReasoningEffort:'low',
    }]
  })
  if (method === 'thread/start' || method === 'thread/resume') {
    record(method, p.threadId ?? null, p.model, p.sandbox, p.approvalPolicy, p.approvalsReviewer)
    if (method === 'thread/resume') {
      if (p.threadId !== threadId) process.exit(2)
      turns = JSON.parse(fs.readFileSync(history,'utf8'))
    }
    return reply({model:p.model,thread:{id:threadId,turns}})
  }
  if (method === 'turn/start') {
    record(method,p.threadId,p.effort,p.input[0].text)
    if (current || p.threadId !== threadId) process.exit(3)
    const user = {type:'userMessage', id:'user', content:p.input}
    current = {id:'v'+(turns.length+1),status:'inProgress',items:[user]}
    reply({turn:current})
    event('turn/started', {turn:current})
    event('item/started', {item:user})
    event('thread/tokenUsage/updated',{tokenUsage:{total:{totalTokens:8020,outputTokens:20},last:{totalTokens:420},modelContextWindow:10000}})
    if (turns.length) return complete(turns.length === 1 ? 'Resumo da revisão.' : 'Conversa retomada.')
    const command = 'git diff --stat'
    const cwd = process.cwd()
    event('item/started', {item:{type:'commandExecution',id:'cmd',command,cwd}})
    return write({id:'approval',method:'item/commandExecution/requestApproval',
      params:{threadId,turnId:current.id,itemId:'cmd',command,cwd,reason:'Conferir alterações'}})
  }
  if (id === 'approval') {
    record('approval',result?.decision)
    if (result?.decision !== 'accept') process.exit(4)
    return complete('Revisão concluída.')
  }
  process.exit(5)
})
`

function events() {
  return readFileSync(trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
}

async function withProfile<T>(stage: string, run: (page: Page) => Promise<T>) {
  const { app, page } = await launchApp(options)
  const capture = captureLogs(app, page)
  console.log(stage, capture.logFile)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.setDefaultTimeout(15000)
  try {
    await waitReady(page)
    await goToArea(page, 'projects')
    const result = await run(page)
    assert.deepEqual(errors, [])
    return result
  } catch (err) {
    await page.screenshot({ path: join(out, stage + '-error.png') }).catch(() => {})
    throw err
  } finally {
    await app.close().finally(capture.stop)
  }
}

async function checkPane(page: Page) {
  await page.getByTestId('codex-native-chat').waitFor()
  const live = await page.evaluate(() => window.api.sessions.listLiveGlobal())
  assert.equal(live.length, 1)
  const [session] = live
  assert.equal(session.provider, 'codex')
  assert.equal(session.codexNative, true)
  const { openPanes } = await page.evaluate(() => window.api.workspace.getBootState())
  assert.equal(openPanes.length, 1)
  const [pane] = openPanes
  assert.equal(pane.provider, 'codex')
  assert.equal(pane.ccSessionId, null)
  assert.equal(pane.codexSessionId, session.id)
  assert(pane.paneId)
  return { id: session.id, paneId: pane.paneId }
}

async function send(page: Page, text: string) {
  const chat = page.getByTestId('codex-native-chat')
  await chat.getByRole('textbox', { name: 'Escreva um prompt para o Codex' }).fill(text)
  await chat.getByRole('button', { name: 'Enviar', exact: true }).click()
}

async function checkHistory(page: Page) {
  const log = page.getByTestId('codex-native-chat').getByRole('log')
  for (const text of [prompt, 'Revisão concluída.', followUp, 'Resumo da revisão.']) {
    await log.getByText(text, { exact: true }).waitFor()
  }
}

try {
  for (const dir of [repo, userDataDir, out, logs]) mkdirSync(dir, { recursive: true })
  writeFileSync(cli, stub, { mode: 0o700 })
  const boot = await launchApp(options)
  await boot.app.close()
  const now = Date.now()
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
  })
  writeCopyPrefs(userDataDir, {
    vault_root: fake.root,
    claude_command: fake.fakeCliPath('claude'),
    codex_command: cli,
    'app.showIntroOnBoot': 'false',
  })

  const empty = await withProfile('start', async (page) => {
    await page.keyboard.press('Control+n')
    const search = page.getByPlaceholder('Nova sessão — escolher repo…')
    await search.fill('Projeto')
    await search.press('Enter')
    await page.getByTestId('spawn-provider').locator('[data-provider="codex"]').click()
    assert.equal(
      await page.getByTestId('spawn-codex-terminal').getAttribute('aria-pressed'),
      'true',
    )
    await page.getByTestId('spawn-codex-chat').click()
    await page.getByTestId('spawn-codex-model').selectOption(model)
    const effort = page.getByTestId('spawn-codex-effort')
    assert.equal(await effort.inputValue(), '')
    assert.equal(await page.getByTestId('spawn-codex-auto-review').count(), 0)
    await effort.selectOption('high')
    await page.getByRole('button', { name: 'Somente leitura', exact: true }).click()
    await page.screenshot({ path: join(out, '01-dialog.png') })
    await page.getByRole('button', { name: 'Abrir', exact: true }).click()

    const pane = await checkPane(page)
    const box = page.getByRole('textbox', { name: 'Escreva um prompt para o Codex' })
    await box.fill(prompt)
    await box.blur()
    return pane
  })
  const first = await withProfile('empty', async (page) => {
    const pane = await checkPane(page)
    assert.equal(pane.paneId, empty.paneId)
    const box = page.getByRole('textbox', { name: 'Escreva um prompt para o Codex' })
    assert.equal(await box.inputValue(), prompt)
    await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    await page.getByText('8.0k tokens · 4% de contexto').waitFor()
    const approval = page.getByTestId('codex-approval')
    await approval.getByText('git diff --stat', { exact: true }).waitFor()
    const queued = await page.evaluate(
      (input) => window.api.sendTo.send({ ...input, when: 'on-idle' }),
      { sessionId: pane.id, text: followUp },
    )
    assert(queued.ok && !queued.delivered, JSON.stringify(queued))
    assert.equal(queued.queued.heldReason, 'menu-open')
    await page
      .getByTestId('session-pane')
      .getByRole('button', { name: /Confira as alterações$/ })
      .waitFor()
    const [waiting] = await page.evaluate(() => window.api.sessions.listLiveGlobal())
    assert.equal(waiting.autoTitle, 'Confira as alterações')
    assert.equal(waiting.autoTitleSource, 'prompt')
    assert.equal(waiting.status, 'waiting')
    assert.equal(waiting.attentionReason, 'permission')
    assert.deepEqual(events(), [
      ['thread/start', null, model, 'read-only', 'on-request', 'user'],
      ['thread/start', null, model, 'read-only', 'on-request', 'user'],
      ['turn/start', threadId, 'high', prompt],
    ])
    await page.screenshot({ path: join(out, '02-approval.png') })
    await approval.getByRole('button', { name: 'Permitir uma vez' }).click()
    await approval.waitFor({ state: 'detached' })
    await checkHistory(page)
    assert(
      await waitFor(page, 'fila esvaziada', async () =>
        page.evaluate(async () => (await window.api.sendTo.queue()).items.length === 0),
      ),
    )
    assert.deepEqual(events().slice(3), [
      ['approval', 'accept'],
      ['completed', 'v1'],
      ['turn/start', threadId, 'high', followUp],
      ['completed', 'v2'],
    ])
    await page.screenshot({ path: join(out, '03-queue.png') })
    return pane
  })

  await withProfile('resume', async (page) => {
    await checkHistory(page)
    const restored = await checkPane(page)
    assert.notEqual(restored.id, first.id)
    assert.equal(restored.paneId, first.paneId)
    await page
      .getByTestId('session-pane')
      .getByRole('button', { name: /Confira as alterações$/ })
      .waitFor()
    await send(page, afterRestart)
    await page
      .getByTestId('codex-native-chat')
      .getByRole('log')
      .getByText('Conversa retomada.', { exact: true })
      .waitFor()
    assert.deepEqual(events().slice(7), [
      ['thread/resume', threadId, model, 'read-only', 'on-request', 'user'],
      ['turn/start', threadId, 'high', afterRestart],
      ['completed', 'v3'],
    ])
    await page.screenshot({ path: join(out, '04-resume.png') })
  })
  console.log(
    'PASS Chat nativo, aprovação, fila, retomada com modelo e esforço preservados',
    out,
    trace,
  )
} finally {
  fake.cleanup()
}
