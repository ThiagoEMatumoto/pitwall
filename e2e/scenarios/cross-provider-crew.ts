// Mãe e filha de provedores diferentes, de ponta a ponta: Electron, fila, banco e
// servidor MCP reais; só as duas CLIs são simuladas (driver/cross-provider-stubs.ts).
// Cada etapa sobe um perfil descartável próprio:
//   node --import tsx e2e/scenarios/cross-provider-crew.ts [etapa...]
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { captureLogs } from '../driver/capture'
import { cleanCopy, closeOverlays, spawnSession, waitFor } from '../driver/crew-seed'
import {
  installCrossProviderStubs,
  type StubAction,
  type TraceEvent,
} from '../driver/cross-provider-stubs'
import { createFakeHome } from '../driver/fake-home'
import { launchApp, REPO_ROOT, writeCopyPrefs } from '../driver/launch'
import { goToArea, openSettings, waitReady } from '../driver/nav'

type Provider = 'claude' | 'codex'
type Row = Record<string, any>

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
const out = join(REPO_ROOT, '.cm-drive', 'screenshots', 'cross-provider-crew')
const logs = join(REPO_ROOT, '.cm-drive', 'logs')
for (const dir of [out, logs]) mkdirSync(dir, { recursive: true })

function gitRepo(dir: string) {
  mkdirSync(join(dir, '.githooks'), { recursive: true })
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
  execFileSync('git', ['init', '-q', '-b', 'main', dir])
  git('config', 'user.name', 'E2E')
  git('config', 'user.email', 'e2e@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  // O hook versionado do repositório: sem mudança, o commit da filha passa sozinho.
  git('config', 'core.hooksPath', '.githooks')
  writeFileSync(join(dir, '.githooks', 'pre-commit'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(dir, '.githooks', 'pre-commit'), 0o755)
  writeFileSync(join(dir, 'README.md'), 'e2e\n')
  git('add', '.')
  git('commit', '-q', '-m', 'chore: initial commit')
  return git
}

async function createProfile(stage: string) {
  const fake = createFakeHome()
  const trace = join(logs, `cross-provider-${stage}-${Date.now()}.jsonl`)
  const stubs = installCrossProviderStubs(fake, trace)
  const root = realpathSync(fake.root)
  const paths = { mother: join(root, 'origem'), target: join(root, 'alvo') }
  gitRepo(paths.mother)
  const git = gitRepo(paths.target)
  const userDataDir = join(root, 'userdata')
  mkdirSync(userDataDir)
  const options = {
    userDataDir,
    env: { ...fake.env, CODEX_HOME: stubs.codexHome, CM_DRIVE_SAFE: '1' },
  }
  await (await launchApp(options)).app.close()
  await cleanCopy(userDataDir, (db) => {
    const now = Date.now()
    db.run('INSERT INTO projects (id,name,created_at,updated_at,position) VALUES (?,?,?,?,?)', [
      'demo',
      'Demo',
      now,
      now,
      0,
    ])
    for (const [i, [id, label, path]] of [
      ['origem', 'Origem', paths.mother],
      ['alvo', 'Alvo', paths.target],
    ].entries())
      db.run(
        'INSERT INTO repos (id,project_id,label,path,position,created_at) VALUES (?,?,?,?,?,?)',
        [id, 'demo', label, path, i, now],
      )
  })
  writeCopyPrefs(userDataDir, {
    vault_root: root,
    claude_command: stubs.claude,
    codex_command: stubs.codex,
    'app.showIntroOnBoot': 'false',
    'handoffs.requireApproval': 'false',
    theme: JSON.stringify({ presetId: 'slate' }),
  })
  const sql = <T = Row>(query: string, ...params: unknown[]): T[] => {
    const db = new DatabaseSync(join(userDataDir, 'app.db'), { readOnly: true })
    try {
      return db.prepare(query).all(...params)
    } finally {
      db.close()
    }
  }

  async function run(name: string, body: (page: Page) => Promise<void>) {
    const { app, page } = await launchApp(options)
    const capture = captureLogs(app, page)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    page.setDefaultTimeout(15_000)
    try {
      await waitReady(page)
      await goToArea(page, 'projects')
      await body(page)
      assert.deepEqual(errors, [], 'erros no console')
      assert.deepEqual(stubs.events({ ev: 'stub:error' }), [])
      // Nada pode ser digitado no terminal do Codex.
      assert.deepEqual(typedPrompts(), [])
    } catch (err) {
      await page.screenshot({ path: join(out, `${name}-error.png`), timeout: 5000 }).catch(() => {})
      console.log('trace:', trace, '\nlog:', capture.logFile, '\nerros:', errors)
      throw err
    } finally {
      await app.close().finally(capture.stop)
    }
  }
  // Respostas automáticas do xterm (foco, posição do cursor) não são digitação.
  const typedPrompts = () =>
    stubs
      .events({ ev: 'terminal:typed' })
      .filter((e) => e.text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''))
  return { fake, stubs, sql, run, git, paths, trace }
}
type Profile = Awaited<ReturnType<typeof createProfile>>

const say = (label: string, evidence: unknown = '') =>
  console.log(`OK  ${label}`, typeof evidence === 'string' ? evidence : JSON.stringify(evidence))

async function until<T>(
  page: Page,
  label: string,
  read: () => T | undefined | false,
  ms = 20_000,
): Promise<T> {
  let value: T | undefined | false
  assert(await waitFor(page, label, async () => Boolean((value = read())), ms), label)
  return value as T
}

function crew(profile: Profile, page: Page) {
  const { stubs, sql } = profile
  const message = (session: string, match: (text: string) => boolean, label: string) =>
    until(page, label, () => stubs.events({ session, ev: 'message' }).find((e) => match(e.text)))
  async function order(session: string, action: StubAction, ev: string): Promise<TraceEvent> {
    const n = stubs.act(session, action)
    return until(
      page,
      `${ev} ${JSON.stringify(action).slice(0, 120)}`,
      () => stubs.events({ session, ev, n })[0],
      30_000,
    )
  }
  async function call(session: string, tool: string, args: Row): Promise<Row> {
    const { isError, value } = await order(session, { kind: 'mcp', tool, args }, 'mcp:result')
    assert(!isError && !value.error, `${tool}: ${JSON.stringify(value)}`)
    return value
  }
  // Espera o turno fechar: com ele aberto o app diz, com razão, que a resposta está na fila.
  async function end(session: string, text = 'Feito.') {
    const ended = () => stubs.events({ session, ev: 'turn:completed' }).length
    const before = ended()
    stubs.act(session, { kind: 'end', text })
    await until(page, 'fim do turno', () => ended() > before)
  }
  const handoff = (id: string): Row => sql('SELECT * FROM handoffs WHERE id = ?', id)[0]
  const wake = (id: string, reason: string): Row | undefined =>
    sql(
      'SELECT * FROM handoff_wake_deliveries WHERE handoff_id = ? AND reason = ? ORDER BY created_at DESC',
      id,
      reason,
    )[0]
  const connected = (session: string) =>
    until(page, `MCP de ${session}`, () => stubs.events({ session, ev: 'mcp:connected' })[0])

  async function mother(provider: Provider, native: boolean, name: string): Promise<string> {
    const { id } = await page.evaluate((input) => window.api.sessions.spawn(input), {
      provider,
      codexNative: native,
      repoId: 'origem',
      name,
      // No Terminal, a conversa só chega ao disco no primeiro turno.
      initialPrompt:
        provider === 'codex' && !native ? 'Coordene as entregas do projeto.' : undefined,
    } as Parameters<typeof window.api.sessions.spawn>[0])
    await connected(id)
    return id
  }
  async function dispatch(from: string, provider: Provider, mode: string, task: string) {
    const { handoffId, alias } = await call(from, 'session_handoff', {
      targetRepo: 'Alvo',
      fromRepo: 'Origem',
      task,
      provider,
      mode,
    })
    const child = await until<string>(
      page,
      'filha no banco',
      () => handoff(handoffId).child_session_id,
    )
    await connected(child)
    await message(child, (text) => text.includes(handoffId), 'kickoff da filha')
    const row = sql('SELECT provider, title FROM sessions WHERE id = ?', child)[0]
    assert.deepEqual({ ...row }, { provider, title: alias })
    assert.equal(handoff(handoffId).mother_session_id, from)
    return { handoffId, child, alias } as { handoffId: string; child: string; alias: string }
  }
  // O ledger diz 'delivered' e a mãe leu mesmo o aviso, nesta ordem.
  async function woken(motherId: string, id: string, reason: string) {
    const row = await until(page, `aviso ${reason} entregue à mãe`, () => {
      const last = wake(id, reason)
      return last?.outcome === 'delivered' && last
    })
    const read = stubs
      .events({ session: motherId, ev: 'message' })
      .filter((e) => e.text.includes('<pitwall-handoff-update') && e.text.includes(id))
    assert(read.length, 'ledger entregue sem mensagem na mãe')
    assert.equal(row.mother_session_id, motherId)
    return { reason, outcome: row.outcome, via: read.at(-1)!.via ?? 'pty' }
  }
  async function roundTrip(
    from: string,
    motherProvider: Provider,
    provider: Provider,
    mode = 'plan',
  ) {
    const tag = `${motherProvider} → ${provider}`
    const { handoffId, child, alias } = await dispatch(
      from,
      provider,
      mode,
      `Revise a entrega (${tag})`,
    )
    say(`${tag}: filha criada`, { alias, mode, status: handoff(handoffId).status })
    await call(child, 'handoff_progress', { handoffId, step: 'Lendo o repositório' })
    assert.equal(handoff(handoffId).current_step, 'Lendo o repositório')
    const { requestId } = await call(child, 'handoff_ask', {
      handoffId,
      question: 'Mantenho o fluxo antigo?',
    })
    assert.equal(handoff(handoffId).status, 'needs_input')
    if (provider === 'codex') await end(child, 'Aguardando a resposta.')
    say(`${tag}: pergunta`, await woken(from, handoffId, 'asked'))

    const answer = await call(from, 'handoff_answer', {
      handoffId,
      requestId,
      text: 'Mantenha os dois.',
    })
    if (motherProvider === 'codex') await end(from)
    assert.equal(answer.delivery, 'delivered', JSON.stringify(answer))
    const received = await message(
      child,
      (t) => t.includes('<pitwall-answer') && t.includes('Mantenha os dois.'),
      'resposta na filha',
    )
    assert.equal(handoff(handoffId).status, 'running')
    say(`${tag}: resposta`, {
      delivery: answer.delivery,
      via: received.via ?? 'pty',
      status: 'running',
    })

    await call(child, 'handoff_report', { handoffId, summary: 'Entrega revisada.' })
    if (provider === 'codex') await end(child, 'Entrega revisada.')
    say(`${tag}: report`, await woken(from, handoffId, 'reported'))
    assert.equal(handoff(handoffId).status, 'done')
    if (motherProvider === 'codex') await end(from)
    return { handoffId, child }
  }
  return { message, order, call, end, handoff, wake, mother, dispatch, woken, roundTrip, connected }
}

async function setTheme(page: Page, label: 'Vácuo' | 'Claro') {
  await openSettings(page)
  await page.getByRole('button', { name: 'Aparência' }).first().click()
  await page.getByRole('button', { name: label }).first().click()
  const scheme = label === 'Claro' ? 'light' : 'dark'
  await page.waitForFunction((s) => document.documentElement.dataset.scheme === s, scheme)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
}

const stages: Record<string, () => Promise<void>> = {
  // Casos 1, 2 e 4.
  async native() {
    const p = await createProfile('native')
    try {
      await p.run('native', async (page) => {
        const c = crew(p, page)
        await c.roundTrip(
          await c.mother('claude', false, 'mae-claude'),
          'claude',
          'codex',
          'auto-edits',
        )
        const codex = await c.mother('codex', true, 'mae-codex')
        await c.roundTrip(codex, 'codex', 'claude', 'auto-edits')
        await c.roundTrip(codex, 'codex', 'codex', 'auto-edits')
      })
    } finally {
      p.fake.cleanup()
    }
  },
  // Caso 3: a mãe é o Codex de Terminal; os avisos vão por `codex queue`.
  async terminal() {
    const p = await createProfile('terminal')
    try {
      await p.run('terminal', async (page) => {
        const c = crew(p, page)
        const mother = await c.mother('codex', false, 'mae-terminal')
        const { thread } = await until(
          page,
          'conversa do Terminal',
          () => p.stubs.events({ session: mother, ev: 'message' })[0],
        )
        const { handoffId, child } = await c.roundTrip(mother, 'codex', 'claude')
        const accepted = p.stubs.events({ ev: 'queue:accepted', thread })
        const turns = p.stubs.events({ session: mother, ev: 'message', via: 'queue' })
        assert.deepEqual(
          turns.map((e) => e.text),
          accepted.map((e) => e.text),
        )
        for (const [i, reason] of ['asked', 'reported'].entries()) {
          const at = c.wake(handoffId, reason)!.delivered_at
          assert(at >= turns[i].t, `${reason}: entregue antes de a mensagem estar no rollout`)
          say(`Terminal: ${reason} só vira entregue depois do rollout`, {
            depoisDe: `${at - turns[i].t} ms`,
          })
        }
        assert(child)

        // Aceita pela CLI e nunca gravada: segue pendente, inclusive depois dos 60 s
        // em que uma entrega comum seria dada como não confirmada.
        p.stubs.retain(thread, true)
        const next = await c.dispatch(mother, 'claude', 'plan', 'Revise a segunda entrega')
        await c.call(next.child, 'handoff_report', {
          handoffId: next.handoffId,
          summary: 'Pronto.',
        })
        await until(
          page,
          'fila aceita o aviso',
          () => p.stubs.events({ ev: 'queue:accepted', thread })[2],
        )
        await captureComposer(page, 'Codex já recebeu', 'quick-composer')
        const outcomes = new Set<string>()
        const until65 = Date.now() + 65_000
        while (Date.now() < until65) {
          outcomes.add(c.wake(next.handoffId, 'reported')?.outcome ?? 'sem linha')
          await page.waitForTimeout(500)
        }
        assert(!outcomes.has('delivered'), [...outcomes].join())
        assert.equal(
          p.stubs.events({ ev: 'queue:accepted', thread }).length,
          3,
          'mensagem reenviada',
        )
        say('Terminal: aceita e não gravada fica pendente por 65 s, sem reenvio', {
          outcomes: [...outcomes],
        })

        p.stubs.retain(thread, false)
        say(
          'Terminal: gravada depois, vira entregue',
          await c.woken(mother, next.handoffId, 'reported'),
        )
      })
    } finally {
      p.fake.cleanup()
    }
  },

  // A mãe troca de conversa no Terminal. Enquanto não dá para saber qual está na tela, o
  // aviso espera; depois entra uma vez só, na certa.
  async switch() {
    const p = await createProfile('switch')
    try {
      await p.run('switch', async (page) => {
        const c = crew(p, page)
        const mother = await c.mother('codex', false, 'mae-terminal')
        await c.message(mother, () => true, 'primeiro turno da mãe')
        const rollouts = [p.stubs.events({ session: mother, ev: 'terminal:start' })[0].rollout]
        const landed = (id: string) =>
          rollouts.flatMap((file) =>
            readFileSync(file, 'utf8')
              .split('\n')
              .filter((l) => l.includes('"role":"user"') && l.includes(id))
              .map(() => file),
          )
        const report = async (task: string) => {
          const { handoffId, child } = await c.dispatch(mother, 'claude', 'plan', task)
          return {
            handoffId,
            send: () => c.call(child, 'handoff_report', { handoffId, summary: 'Pronto.' }),
          }
        }
        const heldFor = async (id: string, ms: number) => {
          await until(page, 'aviso segurado', () => c.wake(id, 'reported')?.outcome === 'held')
          await page.waitForTimeout(ms)
          const { outcome, detail } = c.wake(id, 'reported')!
          assert.deepEqual([outcome, detail], ['held', 'thread-ambiguous'])
          assert(!p.stubs.events({ ev: 'queue:accepted' }).some((e) => e.text.includes(id)))
        }
        const once = async (id: string) => {
          await c.woken(mother, id, 'reported')
          await c.end(mother)
          await page.waitForTimeout(4000)
          assert.deepEqual(landed(id), [rollouts.at(-1)])
          assert.equal(
            p.stubs.events({ ev: 'queue:accepted' }).filter((e) => e.text.includes(id)).length,
            1,
          )
        }

        const first = await report('Revise a primeira entrega')
        const opened = await c.order(mother, { kind: 'new' }, 'terminal:new')
        await first.send()
        await heldFor(first.handoffId, 4000)
        await captureComposer(page, 'esperando o Codex abrir a conversa', 'thread-ambiguous')
        await c.order(mother, { kind: 'unload' }, 'terminal:unload')
        await heldFor(first.handoffId, 4000)
        say('/new sem turno: segurado, também depois de a antiga fechar')
        rollouts.push(opened.rollout)
        p.stubs.act(mother, { kind: 'prompt', text: 'Siga na conversa nova.' })
        await once(first.handoffId)
        say('/new sem turno: o primeiro turno solta, uma vez, na nova')

        const second = await report('Revise a segunda entrega')
        rollouts.push((await c.order(mother, { kind: 'new' }, 'terminal:new')).rollout)
        p.stubs.act(mother, { kind: 'prompt', text: 'Siga nesta outra.' })
        await c.message(mother, (text) => text === 'Siga nesta outra.', 'turno na nova')
        await second.send()
        await heldFor(second.handoffId, 4000)
        await c.order(mother, { kind: 'unload' }, 'terminal:unload')
        await once(second.handoffId)
        say('/new com turno: segurado com as duas abertas, solta quando a antiga fecha')
      })
    } finally {
      p.fake.cleanup()
    }
  },

  // Caso 6. Com a aba aberta: sem ela, quem retoma é o boot, e CM_DRIVE_SAFE o desliga.
  async restart() {
    const p = await createProfile('restart')
    try {
      let before = {} as {
        mother: string
        handoffId: string
        child: string
        alias: string
        thread: string
      }
      await p.run('restart-before', async (page) => {
        const c = crew(p, page)
        const mother = await motherTab(p, page)
        // Sem conversa gravada a aba da mãe não teria o que retomar.
        await page.evaluate(
          (sessionId) =>
            window.api.sendTo.send({ sessionId, text: 'Coordene a entrega.', when: 'on-idle' }),
          mother,
        )
        await c.message(mother, (text) => text === 'Coordene a entrega.', 'mensagem na mãe')
        const sent = await c.dispatch(mother, 'codex', 'plan', 'Revise a entrega')
        await openChild(page, sent.alias)
        const { thread } = p.stubs.events({ session: sent.child, ev: 'thread/start' })[0]
        before = { ...sent, mother, thread }
      })
      await p.run('restart-after', async (page) => {
        const c = crew(p, page)
        const resumed = await until(
          page,
          'thread retomado',
          () => p.stubs.events({ ev: 'thread/resume' })[0],
          30_000,
        )
        assert.equal(resumed.thread, before.thread)
        assert.equal(
          p.stubs.events({ ev: 'thread/start' }).length,
          1,
          'conversa nova no lugar da retomada',
        )
        const child = resumed.session!
        await until(
          page,
          'vínculo com a filha retomada',
          () => c.handoff(before.handoffId).child_session_id === child,
        )
        const mother = await until(page, 'mãe retomada', () => {
          const id = c.handoff(before.handoffId).mother_session_id
          return id !== before.mother && (id as string)
        })
        await c.connected(mother)
        const row = c.handoff(before.handoffId)
        assert.equal(row.status, 'running')
        assert.equal(p.sql('SELECT title FROM sessions WHERE id = ?', child)[0].title, before.alias)
        // A filha retomada segue sendo a filha para o servidor MCP.
        await c.call(child, 'handoff_progress', { handoffId: before.handoffId, step: 'Retomada' })
        assert.equal(c.handoff(before.handoffId).current_step, 'Retomada')
        say('Reinício: mesmo thread, alias e vínculo', {
          thread: resumed.thread,
          alias: before.alias,
          sessaoNova: child !== before.child,
          status: row.status,
        })
        await c.call(child, 'handoff_ask', { handoffId: before.handoffId, question: 'Sigo?' })
        say(
          'Reinício: a pergunta chega à mãe retomada',
          await c.woken(mother, before.handoffId, 'asked'),
        )
      })
    } finally {
      p.fake.cleanup()
    }
  },

  // Caso 5.
  async approvals() {
    const p = await createProfile('approvals')
    try {
      await p.run('approvals', async (page) => {
        const c = crew(p, page)
        const mother = await motherTab(p, page)
        const { child, alias } = await c.dispatch(
          mother,
          'codex',
          'auto-edits',
          'Implemente a entrega',
        )
        const { cwd, sandbox } = p.stubs.events({ session: child, ev: 'thread/start' })[0]
        const branch = execFileSync('git', ['-C', cwd, 'branch', '--show-current'], {
          encoding: 'utf8',
        }).trim()
        assert(cwd.startsWith(join(p.paths.target, '.worktrees', 'child-')), cwd)
        assert.match(branch, /^child\//)
        assert.equal(sandbox, 'workspace-write')
        say('Filha Codex em auto-edits ganhou worktree', { branch, sandbox })
        const command = (text: string) => p.stubs.act(child, { kind: 'command', command: text })
        const decided = (n: number) =>
          p.stubs.events({ session: child, ev: 'approval:decided', n })[0]
        const log = () =>
          execFileSync('git', ['-C', cwd, 'log', '--format=%s', 'main..HEAD'], {
            encoding: 'utf8',
          }).trim()
        const main = p.git('rev-parse', 'main')

        writeFileSync(join(cwd, 'entrega.txt'), 'um\n')
        for (const text of ['git add entrega.txt', 'git commit -m "feat: add delivery"']) {
          const n = command(text)
          const { decision, run } = await until(page, text, () => decided(n))
          assert.deepEqual([decision, run.status], ['accept', 0], JSON.stringify(run))
        }
        assert.equal(log(), 'feat: add delivery')
        assert.equal(p.git('rev-parse', 'main'), main)
        say('git add e git commit -m aceitos sozinhos', { commits: log() })

        const merge = command('gh pr merge 12 --squash')
        const chat = await openChild(page, alias)
        const approval = chat.getByTestId('codex-approval')
        await approval
          .getByText(/gh pr merge 12/)
          .first()
          .waitFor()
        await chat.getByTestId('codex-notice').first().waitFor()
        await page.waitForTimeout(4000)
        assert.equal(decided(merge), undefined)
        const live = (await page.evaluate(() => window.api.sessions.listLiveGlobal())).find(
          (s) => s.id === child,
        )
        assert.deepEqual([live?.status, live?.attentionReason], ['waiting', 'permission'])
        say('gh pr merge espera o humano', { status: live?.status, reason: live?.attentionReason })
        for (const [name, theme] of [
          ['escuro', 'Vácuo'],
          ['claro', 'Claro'],
        ] as const) {
          await setTheme(page, theme)
          await approval.waitFor()
          await page.screenshot({ path: join(out, `child-approval-${name}.png`) })
        }
        await approval.getByRole('button', { name: /Recusar|Negar/ }).click()
        assert.notEqual((await until(page, 'recusa', () => decided(merge))).decision, 'accept')

        writeFileSync(join(cwd, '.githooks', 'pre-commit'), '#!/bin/sh\necho alterado\nexit 0\n')
        writeFileSync(join(cwd, 'entrega.txt'), 'dois\n')
        for (const text of ['git add entrega.txt', 'git commit -m "feat: change delivery"']) {
          const n = command(text)
          await approval.getByText(text.slice(0, 10)).first().waitFor()
          const asked = (await approval.innerText()).replace(/\s+/g, ' ')
          assert.match(asked, /os hooks do git mudaram nesta pasta \(\.githooks\/pre-commit\)/)
          await page.waitForTimeout(3000)
          assert.equal(decided(n), undefined)
          assert.equal(log(), 'feat: add delivery')
          if (text.startsWith('git commit'))
            await page.screenshot({ path: join(out, 'child-hook-changed.png') })
          say(`Com o hook alterado, espera o humano: ${text}`)
          await approval.getByRole('button', { name: 'Permitir uma vez' }).click()
          const { decision, run } = await until(page, 'aprovação', () => decided(n))
          assert.deepEqual([decision, run.status], ['accept', 0], JSON.stringify(run))
        }
        assert.equal(log(), 'feat: change delivery\nfeat: add delivery')
      })
    } finally {
      p.fake.cleanup()
    }
  },
}

async function motherTab(p: Profile, page: Page): Promise<string> {
  await spawnSession(page, 'Origem')
  return until(
    page,
    'mãe aberta',
    () => p.stubs.events({ ev: 'mcp:connected' })[0]?.session ?? undefined,
  )
}

async function quickComposer(page: Page) {
  const composer = page.getByTestId('quick-composer')
  if (!(await composer.count())) await page.keyboard.press('Control+Shift+Enter')
  await composer.waitFor()
  return composer
}

async function captureComposer(page: Page, text: string, file: string) {
  for (const [name, theme] of [
    ['escuro', 'Vácuo'],
    ['claro', 'Claro'],
  ] as const) {
    await page.keyboard.press('Escape')
    await setTheme(page, theme)
    const composer = await quickComposer(page)
    await composer.getByText(text).first().waitFor()
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(out, `${file}-${name}.png`) })
  }
  await page.keyboard.press('Escape')
}

// Pelo caminho do usuário: "em 2º plano", na Pista, lista a filha e abre a aba dela.
async function openChild(page: Page, alias: string) {
  await closeOverlays(page)
  await page.getByTestId('strip-background-children').first().click()
  await page.locator('div.fixed.min-w-40 button', { hasText: alias }).first().click()
  const chat = page.getByTestId('codex-native-chat')
  await chat.waitFor()
  await page.locator('.dv-default-tab', { hasText: alias }).waitFor()
  return chat
}

const wanted = process.argv.slice(2)
for (const name of wanted.length ? wanted : Object.keys(stages)) {
  assert(stages[name], `etapa desconhecida: ${name}`)
  const started = Date.now()
  await stages[name]()
  console.log(`PASS ${name} em ${Math.round((Date.now() - started) / 1000)} s`)
}
