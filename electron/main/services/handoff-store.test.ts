import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { migrations } from './migrations/index'

// Mesmo padrão do repo-dependency-store.test: o store importa getDb de './db'
// (que depende de electron.app); mockamos pra um SQLite in-memory migrado.
let testDb: Database.Database
vi.mock('./db', () => ({
  getDb: () => testDb,
}))

// O `resumable` derivado no toEntity bate no disco (findTranscriptPath varre
// ~/.claude/projects). Aqui o transcript é uma variável — é o único eixo que o
// teste quer controlar.
let transcriptPath: string | null = null
vi.mock('./transcript-path', () => ({
  PROJECTS_ROOT: '/nonexistent-projects-root',
  findTranscriptPath: () => transcriptPath,
}))

import * as store from './handoff-store'
import * as requests from './handoff-requests'
import { ORPHANED_AT_BOOT_ERROR, sweepInFlightHandoffs } from './handoff/boot-sweep'

function applyAllMigrations(db: Database.Database): void {
  for (const m of migrations) {
    if (m.disableForeignKeys) {
      db.pragma('foreign_keys = OFF')
      try {
        m.up(db)
      } finally {
        db.pragma('foreign_keys = ON')
      }
    } else {
      m.up(db)
    }
  }
}

function seed(db: Database.Database): void {
  db.prepare(`INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p1','P1',?,?)`).run(
    Date.now(),
    Date.now(),
  )
  db.prepare(
    `INSERT INTO repos (id, project_id, label, path, position, created_at)
     VALUES ('r1','p1','Repo 1','/tmp/r1',0,?), ('r2','p1','Repo 2','/tmp/r2',1,?)`,
  ).run(Date.now(), Date.now())
}

// Repo extra sob demanda: a posse (migration 057) permite UMA filha que escreve
// por diretório, então cenários com várias filhas vivas usam repos distintos.
function ensureRepo(id: string): string {
  testDb
    .prepare(
      `INSERT OR IGNORE INTO repos (id, project_id, label, path, position, created_at)
       VALUES (?, 'p1', ?, ?, 0, ?)`,
    )
    .run(id, id, `/tmp/${id}`, Date.now())
  return id
}

function newHandoff(targetRepoId = 'r1') {
  return store.create({
    targetRepoId,
    task: 'do thing',
    composedPrompt: 'prompt',
  })
}

describe('handoff-store', () => {
  beforeEach(() => {
    testDb = new Database(':memory:')
    testDb.pragma('foreign_keys = ON')
    applyAllMigrations(testDb)
    seed(testDb)
  })

  afterEach(() => {
    testDb.close()
  })

  describe('create + mode', () => {
    it('default mode = interactive quando omitido', () => {
      const h = newHandoff()
      expect(h.mode).toBe('interactive')
      expect(h.currentStep).toBeNull()
      expect(h.stepUpdatedAt).toBeNull()
    })

    it('respeita o mode passado', () => {
      const h = store.create({
        targetRepoId: 'r1',
        task: 't',
        composedPrompt: 'p',
        mode: 'auto-edits',
      })
      expect(h.mode).toBe('auto-edits')
    })

    it('nasce pending por padrão e approved quando um humano já decidiu', () => {
      expect(newHandoff().status).toBe('pending')
      const h = store.create({
        targetRepoId: 'r2',
        task: 't',
        composedPrompt: 'p',
        status: 'approved',
      })
      expect(h.status).toBe('approved')
    })
  })

  describe('progress (não-terminal)', () => {
    it('grava current_step só quando running; NÃO vira done', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      const after = store.progress(h.id, 'rodando testes')
      expect(after.status).toBe('running')
      expect(after.currentStep).toBe('rodando testes')
      expect(after.stepUpdatedAt).not.toBeNull()
    })

    it('ignora progress quando NÃO está running (ex.: pending)', () => {
      const h = newHandoff() // pending
      const after = store.progress(h.id, 'cedo demais')
      expect(after.currentStep).toBeNull()
    })
  })

  describe('ask / resume (canal pergunta filha→mãe)', () => {
    it('ask: running → needs_input, grava pergunta + timestamp', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      const after = store.ask(h.id, 'qual versão do node?').handoff
      expect(after.status).toBe('needs_input')
      expect(after.pendingQuestion).toBe('qual versão do node?')
      expect(after.questionAskedAt).not.toBeNull()
    })

    it('ask: NÃO transiciona fora do estado vivo (ex.: pending)', () => {
      const h = newHandoff() // pending
      const after = store.ask(h.id, 'cedo demais').handoff
      expect(after.status).toBe('pending')
      expect(after.pendingQuestion).toBeNull()
      expect(events(h.id).map((e) => e.event)).toEqual(['create'])
    })

    // REGRESSÃO: a 2ª pergunta seguida era descartada em silêncio (o UPDATE só
    // pegava status='running', então virava no-op SEM evento — bloqueio invisível).
    it('ask durante needs_input EMPILHA a 2ª pergunta em vez de descartá-la', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      const first = store.ask(h.id, 'qual lib de validação?').handoff
      const after = store.ask(h.id, 'e posso mexer no schema?').handoff

      expect(after.status).toBe('needs_input')
      expect(after.pendingQuestion).toBe('qual lib de validação?\n\ne posso mexer no schema?')
      // "bloqueada desde" = instante da PRIMEIRA pergunta.
      expect(after.questionAskedAt).toBe(first.questionAskedAt)
      const asks = events(h.id).filter((e) => e.event === 'ask')
      expect(asks.map((e) => e.detail)).toEqual([
        'qual lib de validação?',
        'e posso mexer no schema?',
      ])
      expect(asks[1]).toMatchObject({ from_status: 'needs_input', to_status: 'needs_input' })
      // Cada pergunta é um pedido próprio; pending_question é o espelho dos abertos.
      const rows = testDb
        .prepare("SELECT question, status FROM handoff_requests WHERE handoff_id = ? ORDER BY rowid")
        .all(h.id)
      expect(rows).toEqual([
        { question: 'qual lib de validação?', status: 'open' },
        { question: 'e posso mexer no schema?', status: 'open' },
      ])
    })

    it('ask após resume começa uma pergunta NOVA (não empilha na já respondida)', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      store.ask(h.id, 'primeira')
      store.resume(h.id)
      const after = store.ask(h.id, 'segunda').handoff
      expect(after.pendingQuestion).toBe('segunda')
    })

    it('resume: needs_input → running e limpa a pergunta', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      store.ask(h.id, 'pergunta')
      const after = store.resume(h.id).handoff
      expect(after.status).toBe('running')
      expect(after.pendingQuestion).toBeNull()
      expect(after.questionAskedAt).toBeNull()
    })

    it('resume: idempotente fora de needs_input (running permanece running)', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      const after = store.resume(h.id).handoff
      expect(after.status).toBe('running')
    })

    // REGRESSÃO (bug medido no DB real: 3 de 12 perguntas morreram assim). A filha
    // perguntava, seguia trabalhando, chamava handoff_progress — e o progresso
    // apagava a própria pergunta, devolvendo o status pra running. A mãe nunca via
    // o bloqueio.
    it('progress durante needs_input PRESERVA a pergunta e o status (só a mãe encerra)', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      const asked = store.ask(h.id, 'qual lib de validação?').handoff
      const after = store.progress(h.id, 'segui pelo caminho A enquanto espero')

      expect(after.status).toBe('needs_input')
      expect(after.pendingQuestion).toBe('qual lib de validação?')
      expect(after.questionAskedAt).toBe(asked.questionAskedAt)
      // O passo é gravado mesmo assim: a UI continua vendo a filha avançar.
      expect(after.currentStep).toBe('segui pelo caminho A enquanto espero')
    })

    it('progress durante needs_input loga needs_input → needs_input (não forja um resume)', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      store.ask(h.id, 'pergunta')
      store.progress(h.id, 'passo durante o bloqueio')

      expect(events(h.id).at(-1)).toMatchObject({
        event: 'progress',
        from_status: 'needs_input',
        to_status: 'needs_input',
        detail: 'passo durante o bloqueio',
      })
    })

    it('só o resume (resposta da mãe) encerra a pergunta, mesmo após progressos', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      store.ask(h.id, 'pergunta')
      store.progress(h.id, 'passo 1')
      store.progress(h.id, 'passo 2')
      expect(store.get(h.id)?.pendingQuestion).toBe('pergunta')

      const after = store.resume(h.id).handoff
      expect(after.status).toBe('running')
      expect(after.pendingQuestion).toBeNull()
      expect(after.questionAskedAt).toBeNull()
      // O último passo reportado sobrevive ao resume.
      expect(after.currentStep).toBe('passo 2')
    })
  })

  describe('report duplicado', () => {
    // REGRESSÃO: aconteceu 2× no DB real (done→done). O 2º report sobrescrevia o
    // summary já consumido pela mãe e passava como sucesso indistinguível.
    it('2º report preserva o summary original e loga reportDuplicate', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      store.report(h.id, 'resultado original')
      const after = store.report(h.id, 'resultado repetido')

      expect(after.status).toBe('done')
      expect(after.summary).toBe('resultado original')
      expect(events(h.id).at(-1)).toMatchObject({
        event: 'reportDuplicate',
        from_status: 'done',
        to_status: 'done',
        detail: 'resultado repetido',
      })
    })

    // REGRESSÃO: report tardio de filha interrompida virava done por cima do
    // desfecho. A retomada legítima passa por markRunning (resumeHandoffChild).
    it('report a partir de interrupted é recusado e grava report_rejected', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      store.failIfRunning(h.id, 'filha morreu')
      expect(() => store.report(h.id, 'terminei tarde')).toThrow(store.HandoffTransitionError)
      const after = store.get(h.id)!
      expect(after.status).toBe('interrupted')
      expect(after.summary).toBeNull()
      expect(events(h.id).at(-1)).toMatchObject({
        event: 'report_rejected',
        from_status: 'interrupted',
        to_status: 'interrupted',
        detail: 'terminei tarde',
      })
    })

    it('report após retomada (interrupted → markRunning → report) conclui', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      store.failIfRunning(h.id, 'filha morreu')
      store.markRunning(h.id, 's-child-2')
      expect(store.report(h.id, 'terminei depois de retomar').status).toBe('done')
    })

    it('refuses a report while a human decision is pending, including after a restart', () => {
      const h = newHandoff()
      store.markRunning(h.id, 'child')
      store.ask(h.id, 'Which file?')
      const human = store.ask(h.id, { question: 'Deploy?', risk: 'deploy_infra_spend' }).request!
      sweepInFlightHandoffs(testDb)
      store.markRunning(h.id, 'resumed')
      expect(() => store.report(h.id, 'done')).toThrow(requests.HumanOnlyError)
      expect(store.get(h.id)).toMatchObject({ status: 'needs_input', summary: null })
      expect(requests.listOpen({ handoffId: h.id })).toHaveLength(2)
      expect(events(h.id).at(-1)).toMatchObject({ event: 'report_rejected' })
      requests.answerRequest(human.id, { by: 'human', reject: true })
      expect(store.report(h.id, 'Validated locally, no deploy')).toMatchObject({ status: 'done' })
      expect(requests.get(human.id)?.status).toBe('rejected')
    })

    it('report de running e de needs_input concluem', () => {
      const a = newHandoff('r1')
      store.markRunning(a.id, 's-a')
      expect(store.report(a.id, 'ok').status).toBe('done')
      const b = newHandoff('r2')
      store.markRunning(b.id, 's-b')
      store.ask(b.id, 'qual caminho?')
      expect(store.report(b.id, 'ok').status).toBe('done')
      expect(events(a.id).at(-1)).toMatchObject({ event: 'report', from_status: 'running' })
    })

    it.each(['exit', 'reconcile'])('preserves human decisions across a recoverable %s', (path) => {
      const h = newHandoff()
      store.markRunning(h.id, 'child')
      const routine = store.ask(h.id, 'Which file?').request!
      const human = store.ask(h.id, { question: 'Delete?', risk: 'destructive_data' }).request!
      if (path === 'exit') store.failIfRunning(h.id, 'crash')
      else store.reconcileStuck()
      expect(requests.get(routine.id)?.status).toBe('cancelled')
      expect(requests.get(human.id)?.status).toBe('open')
      expect(store.markRunning(h.id, 'new')).toMatchObject({
        status: 'needs_input',
        pendingQuestion: 'Delete?',
      })
      expect(() => store.report(h.id, 'done')).toThrow(requests.HumanOnlyError)
      requests.answerRequest(human.id, { by: 'human', reject: true })
      expect(store.report(h.id, 'Kept the data')).toMatchObject({ status: 'done' })
    })

    it('relinks a pending human decision and cancels it on explicit release after a crash', () => {
      const h = newHandoff()
      store.markRunning(h.id, 'child')
      const human = store.ask(h.id, { question: 'Deploy?', resolver: 'human_only' }).request!
      store.failIfRunning(h.id, 'crash')
      expect(store.relink(h.id, { childSessionId: 'new', childAlive: true }).status).toBe(
        'needs_input',
      )
      store.failIfRunning(h.id, 'crash')
      store.release(h.id)
      expect(requests.get(human.id)?.status).toBe('cancelled')
    })

    it.each(['exit', 'reconcile', 'failed', 'force'])(
      'cancels human decisions on explicit end via %s',
      (path) => {
        const h = newHandoff()
        store.markRunning(h.id, 'child')
        const human = store.ask(h.id, { question: 'Deploy?', risk: 'deploy_infra_spend' }).request!
        if (path === 'failed') store.fail(h.id, 'failed')
        else if (path === 'force') {
          store.create(
            { targetRepoId: 'r1', task: 'new', composedPrompt: 'prompt' },
            { force: { reason: 'superseded' } },
          )
        } else {
          store.setEndedByUser(h.id, true)
          if (path === 'exit') store.failIfRunning(h.id, store.ENDED_BY_USER_ERROR)
          else store.reconcileStuck()
        }
        expect(requests.get(human.id)?.status).toBe('cancelled')
      },
    )

    it.each(['pending', 'failed', 'rejected'] as const)('report a partir de %s é recusado', (st) => {
      const h = newHandoff()
      if (st === 'failed') store.fail(h.id, 'erro')
      if (st === 'rejected') store.reject(h.id)
      expect(() => store.report(h.id, 'x')).toThrow(/report recusado/)
      expect(store.get(h.id)!.status).toBe(st)
      expect(events(h.id).at(-1)?.event).toBe('report_rejected')
    })
  })

  describe('fail (guarda de origem)', () => {
    it('falha de spawn: pending/approved → failed (sem filha ainda)', () => {
      const a = newHandoff('r1')
      expect(store.fail(a.id, 'spawn falhou').status).toBe('failed')
      const b = newHandoff('r2')
      store.approve(b.id, {})
      expect(store.fail(b.id, 'spawn falhou').status).toBe('failed')
    })

    it.each(['done', 'interrupted', 'failed', 'rejected'] as const)(
      'fail a partir de %s é recusado, preserva o desfecho e grava fail_rejected',
      (st) => {
        const h = newHandoff()
        store.markRunning(h.id, 's-child')
        if (st === 'done') store.report(h.id, 'ok')
        if (st === 'interrupted') store.failIfRunning(h.id, 'morreu')
        if (st === 'failed') store.fail(h.id, 'erro original')
        if (st === 'rejected') {
          const r = newHandoff('r2')
          store.reject(r.id)
          expect(() => store.fail(r.id, 'tarde')).toThrow(store.HandoffTransitionError)
          return
        }
        expect(() => store.fail(h.id, 'tarde')).toThrow(store.HandoffTransitionError)
        expect(store.get(h.id)!.status).toBe(st)
        expect(events(h.id).at(-1)).toMatchObject({
          event: 'fail_rejected',
          from_status: st,
          detail: 'tarde',
        })
      },
    )
  })

  describe('failIfRunning (reconciliação de morte da filha → interrupted)', () => {
    it('running → interrupted (recuperável, NÃO failed) e retorna o handoff', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      const res = store.failIfRunning(h.id, 'filha morreu')
      expect(res).not.toBeNull()
      expect(res?.status).toBe('interrupted')
      expect(res?.error).toBe('filha morreu')
    })

    it('loga o evento de transição (interrupt) com from/to corretos', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      store.failIfRunning(h.id, 'filha morreu')
      expect(events(h.id).at(-1)).toMatchObject({
        event: 'interrupt',
        from_status: 'running',
        to_status: 'interrupted',
      })
    })

    it('NÃO sobrescreve done: retorna null e mantém done', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      store.report(h.id, 'concluído')
      const res = store.failIfRunning(h.id, 'morte tardia')
      expect(res).toBeNull()
      expect(store.get(h.id)?.status).toBe('done')
    })

    it('needs_input → interrupted (a filha que perguntou e morreu vira recuperável)', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child')
      store.ask(h.id, 'pergunta')
      const res = store.failIfRunning(h.id, 'PTY morreu durante a espera')
      expect(res?.status).toBe('interrupted')
    })
  })

  describe('getByChildSession', () => {
    it('acha o handoff pela sessão-filha', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's-child-xyz')
      expect(store.getByChildSession('s-child-xyz')?.id).toBe(h.id)
      expect(store.getByChildSession('inexistente')).toBeNull()
    })

    // Sessão readotada: dois handoffs apontam pra ela. Sem ORDER BY o SQLite
    // devolvia o primeiro da tabela (o antigo, já encerrado).
    it('readotada: devolve o handoff mais recente', () => {
      const old = newHandoff('r1')
      store.markRunning(old.id, 's-re')
      store.report(old.id, 'feito')
      const recent = newHandoff('r2')
      testDb
        .prepare('UPDATE handoffs SET created_at = created_at + 1000 WHERE id = ?')
        .run(recent.id)
      store.markRunning(recent.id, 's-re')
      expect(store.getByChildSession('s-re')?.id).toBe(recent.id)
    })
  })

  describe('getByChildConversation (casa a linha retomada pelo cc)', () => {
    it('acha o handoff de outra linha da MESMA conversa', () => {
      testDb
        .prepare(
          `INSERT INTO sessions (id, repo_id, cc_session_id, status, started_at)
           VALUES ('s-old','r1','cc-conv','ended',1), ('s-new','r1','cc-conv','running',2),
                  ('s-other','r1','cc-x','running',3)`,
        )
        .run()
      const h = newHandoff()
      store.markRunning(h.id, 's-old')
      store.dismiss(h.id)
      expect(store.getByChildConversation('s-new')?.id).toBe(h.id)
      expect(store.getByChildConversation('s-old')?.id).toBe(h.id)
      expect(store.getByChildConversation('s-other')).toBeNull()
    })
  })

  describe('relink (re-vincular o MESMO handoff)', () => {
    function interruptedChild(): string {
      const h = newHandoff()
      store.markRunning(h.id, 's-kid')
      store.failIfRunning(h.id, 'caiu')
      store.dismiss(h.id)
      return h.id
    }

    it('filha viva: volta a running, sem dispensa, sem handoff novo', () => {
      const id = interruptedChild()
      const before = store.list().length
      const h = store.relink(id, { childSessionId: 's-kid', childAlive: true })
      expect(h.status).toBe('running')
      expect(h.dismissedAt).toBeNull()
      expect(h.childSessionId).toBe('s-kid')
      expect(store.list()).toHaveLength(before)
      expect(store.listEvents(id).at(-1)?.event).toBe('relink')
    })

    it('filha morta: fica interrupted (retomável), sem mentir running', () => {
      const h = newHandoff()
      store.markRunning(h.id, 's-kid')
      store.dismiss(h.id)
      const out = store.relink(h.id, { childSessionId: 's-kid', childAlive: false })
      expect(out.status).toBe('interrupted')
      expect(out.dismissedAt).toBeNull()
    })

    it('needs_input vivo preserva a pergunta aberta', () => {
      const h = newHandoff()
      store.markRunning(h.id, 's-kid')
      store.ask(h.id, 'qual branch?')
      store.dismiss(h.id)
      const out = store.relink(h.id, { childSessionId: 's-kid', childAlive: true })
      expect(out.status).toBe('needs_input')
      expect(out.pendingQuestion).toBe('qual branch?')
    })

    it('troca a mãe quando pedido, com evento mother_changed (não o do bastão)', () => {
      const id = interruptedChild()
      const out = store.relink(id, {
        childSessionId: 's-kid',
        childAlive: true,
        motherSessionId: 'mae-nova',
      })
      expect(out.motherSessionId).toBe('mae-nova')
      const events = store.listEvents(id).map((e) => e.event)
      expect(events).toContain('mother_changed')
      expect(events).not.toContain('mother_transferred')
    })

    it('recusa a sessão como mãe de si mesma', () => {
      const id = interruptedChild()
      expect(() =>
        store.relink(id, { childSessionId: 's-kid', childAlive: true, motherSessionId: 's-kid' }),
      ).toThrow(/si mesma/)
    })
  })

  describe('setMother (trocar a mãe de UMA filha)', () => {
    it('move só este handoff e loga mother_changed', () => {
      const a = store.create({
        motherSessionId: 'mae-1',
        targetRepoId: 'r1',
        task: 'a',
        composedPrompt: 'a',
      })
      const b = store.create({
        motherSessionId: 'mae-1',
        targetRepoId: 'r2',
        task: 'b',
        composedPrompt: 'b',
      })
      store.markRunning(a.id, 'kid-a')
      store.markRunning(b.id, 'kid-b')
      expect(store.setMother(a.id, 'mae-2').motherSessionId).toBe('mae-2')
      expect(store.get(b.id)?.motherSessionId).toBe('mae-1')
      const ev = store.listEvents(a.id).find((e) => e.event === 'mother_changed')
      expect(JSON.parse(ev!.detail!)).toEqual({ from: 'mae-1', to: 'mae-2' })
    })

    it('recusa a própria filha como mãe', () => {
      const a = newHandoff()
      store.markRunning(a.id, 'kid-a')
      expect(() => store.setMother(a.id, 'kid-a')).toThrow(/si mesma/)
    })
  })

  // Helper: cria uma session-filha viva/morta na tabela sessions e atrela ao
  // handoff (markRunning). Espelha o que o fluxo real faz no spawn da filha.
  function spawnChild(handoffId: string, childSessionId: string, childStatus: string): void {
    testDb
      .prepare(`INSERT INTO sessions (id, repo_id, status, started_at) VALUES (?, 'r1', ?, ?)`)
      .run(childSessionId, childStatus, Date.now())
    store.markRunning(handoffId, childSessionId)
  }

  describe('boot sweep (handoffs órfãos do boot anterior → interrupted)', () => {
    function bootSweep(): void {
      sweepInFlightHandoffs(testDb)
    }

    it('running/needs_input → interrupted; done/rejected/failed permanecem intactos', () => {
      const running = newHandoff('r1')
      store.approve(running.id, {})
      store.markRunning(running.id, 's-run')

      // needs_input também é órfão no boot (a filha que perguntou morreu junto).
      const asking = newHandoff(ensureRepo('r3'))
      store.approve(asking.id, {})
      store.markRunning(asking.id, 's-ask')
      store.ask(asking.id, 'pergunta órfã')

      const done = newHandoff('r2')
      store.approve(done.id, {})
      store.markRunning(done.id, 's-done')
      store.report(done.id, 'ok')

      const rejected = newHandoff(ensureRepo('r4'))
      store.reject(rejected.id)

      const failed = newHandoff(ensureRepo('r5'))
      store.fail(failed.id, 'erro original')

      bootSweep()

      const swept = store.get(running.id)
      expect(swept?.status).toBe('interrupted')
      expect(swept?.error).toBe(ORPHANED_AT_BOOT_ERROR)
      expect(store.get(asking.id)?.status).toBe('interrupted')
      expect(store.get(done.id)?.status).toBe('done')
      expect(store.get(rejected.id)?.status).toBe('rejected')
      // Não sobrescreve um failed (erro REAL) pré-existente.
      expect(store.get(failed.id)?.status).toBe('failed')
      expect(store.get(failed.id)?.error).toBe('erro original')
    })
  })

  describe('reconcileStuck (self-heal de filha morta em runtime → interrupted)', () => {
    it('running com filha NÃO-running → interrupted (recuperável)', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-dead', 'exited')

      const n = store.reconcileStuck()
      expect(n).toBe(1)
      const after = store.get(h.id)
      expect(after?.status).toBe('interrupted')
      expect(after?.error).toBe('Sessão-filha encerrada sem reportar conclusão')
    })

    it('running com filha viva (running) → PERMANECE running (guarda de segurança)', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-alive', 'running')

      const n = store.reconcileStuck()
      expect(n).toBe(0)
      expect(store.get(h.id)?.status).toBe('running')
    })

    it('needs_input com filha VIVA (session running) → PERMANECE needs_input', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-asking', 'running')
      store.ask(h.id, 'pergunta')

      const n = store.reconcileStuck()
      expect(n).toBe(0)
      expect(store.get(h.id)?.status).toBe('needs_input')
    })

    it('needs_input com filha MORTA (session exited) → interrupted', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-dead-ask', 'running')
      store.ask(h.id, 'pergunta')
      // Filha morreu de fato: marca a session como exited.
      testDb.prepare("UPDATE sessions SET status = 'exited' WHERE id = 's-dead-ask'").run()

      const n = store.reconcileStuck()
      expect(n).toBe(1)
      expect(store.get(h.id)?.status).toBe('interrupted')
    })

    it('running sem filha atrelada (child_session_id NULL) → interrupted', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      // Sem markRunning: força running diretamente, child_session_id permanece null.
      testDb.prepare("UPDATE handoffs SET status = 'running' WHERE id = ?").run(h.id)

      const n = store.reconcileStuck()
      expect(n).toBe(1)
      expect(store.get(h.id)?.status).toBe('interrupted')
    })

    it('NÃO toca handoffs em estado terminal (done permanece done)', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-done', 'exited')
      store.report(h.id, 'concluído')

      const n = store.reconcileStuck()
      expect(n).toBe(0)
      expect(store.get(h.id)?.status).toBe('done')
    })

    it('NÃO re-reconcilia um interrupted já reconciliado (não conta como vivo)', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-dead2', 'exited')
      expect(store.reconcileStuck()).toBe(1)
      // 2ª passada: interrupted não está em ('running','needs_input') → ignorado.
      expect(store.reconcileStuck()).toBe(0)
      expect(store.get(h.id)?.status).toBe('interrupted')
    })

    // O exit handler pode não ter reconciliado (algo lançou antes): quem chega
    // primeiro é esta passada, e a mãe lê o error que ela grava.
    it('filha encerrada pelo usuário leva o motivo do encerramento; a que caiu, o genérico', () => {
      const ended = newHandoff('r1')
      store.approve(ended.id, {})
      spawnChild(ended.id, 's-ended', 'running')
      store.setEndedByUser(ended.id, true)
      testDb.prepare("UPDATE sessions SET status = 'exited' WHERE id = 's-ended'").run()
      const crashed = newHandoff('r2')
      store.approve(crashed.id, {})
      spawnChild(crashed.id, 's-crashed', 'crashed')

      const woken: string[] = []
      expect(store.reconcileStuck(undefined, (id) => woken.push(id))).toBe(2)

      const after = store.get(ended.id)
      expect(after?.status).toBe('interrupted')
      expect(after?.error).toBe(store.ENDED_BY_USER_ERROR)
      expect(after?.endedByUserAt).not.toBeNull()
      expect(after?.childSessionId).toBe('s-ended')
      expect(events(ended.id).at(-1)).toMatchObject({
        event: 'reconcileStuck',
        detail: store.ENDED_BY_USER_ERROR,
      })
      expect(store.get(crashed.id)?.error).toBe('Sessão-filha encerrada sem reportar conclusão')
      expect(events(crashed.id).at(-1)).toMatchObject({
        event: 'reconcileStuck',
        detail: 'Sessão-filha encerrada sem reportar conclusão',
      })
      expect(woken.sort()).toEqual([ended.id, crashed.id].sort())
    })
  })

  describe('reconcileStuck com killer (failed com PTY viva)', () => {
    it('mata a filha viva de handoff failed e loga reconcileFailedChild', () => {
      const h = newHandoff('r1')
      spawnChild(h.id, 's-zombie', 'running')
      store.fail(h.id, 'falha forçada')
      const killed: string[] = []
      expect(store.reconcileStuck((id) => killed.push(id))).toBe(1)
      expect(killed).toEqual(['s-zombie'])
      expect(store.get(h.id)!.status).toBe('failed')
      expect(events(h.id).at(-1)).toMatchObject({
        event: 'reconcileFailedChild',
        detail: 's-zombie',
      })
    })

    it('não mata filha já morta, nem filha que virou de outro handoff ativo', () => {
      const dead = newHandoff('r1')
      spawnChild(dead.id, 's-dead', 'exited')
      store.fail(dead.id, 'erro')
      const old = newHandoff('r2')
      spawnChild(old.id, 's-shared', 'running')
      store.fail(old.id, 'erro')
      const successor = newHandoff('r2')
      store.markRunning(successor.id, 's-shared')
      const killed: string[] = []
      expect(store.reconcileStuck((id) => killed.push(id))).toBe(0)
      expect(killed).toEqual([])
    })

    it('sem killer, failed com PTY viva fica intocado (caminho do MCP)', () => {
      const h = newHandoff('r1')
      spawnChild(h.id, 's-zombie', 'running')
      store.fail(h.id, 'erro')
      expect(store.reconcileStuck()).toBe(0)
    })
  })

  // Helpers de leitura da trilha de eventos (migration 026).
  function events(handoffId: string): Array<{
    event: string
    from_status: string | null
    to_status: string
    detail: string | null
  }> {
    return testDb
      .prepare(
        'SELECT event, from_status, to_status, detail FROM handoff_events WHERE handoff_id = ? ORDER BY at ASC, rowid ASC',
      )
      .all(handoffId) as Array<{
      event: string
      from_status: string | null
      to_status: string
      detail: string | null
    }>
  }

  describe('instrumentação: handoff_events (trilha de transições)', () => {
    it('create loga 1 evento create (from null → to pending)', () => {
      const h = newHandoff()
      const ev = events(h.id)
      expect(ev).toHaveLength(1)
      expect(ev[0]).toMatchObject({ event: 'create', from_status: null, to_status: 'pending' })
    })

    it('cada mutador de status grava 1 linha com from/to corretos', () => {
      const h = newHandoff() // create → pending
      store.approve(h.id, {}) // pending → approved
      store.markRunning(h.id, 's-child') // approved → running
      store.progress(h.id, 'rodando testes') // running → running (progress)
      store.ask(h.id, 'qual versão?') // running → needs_input
      store.resume(h.id) // needs_input → running
      store.report(h.id, 'feito') // running → done

      // Os eventos de pedido (request_*) são trilha do store de requests; aqui
      // conferimos só as transições do handoff.
      const ev = events(h.id).filter((e) => !e.event.startsWith('request_'))
      expect(ev.map((e) => e.event)).toEqual([
        'create',
        'approve',
        'markRunning',
        'progress',
        'ask',
        'resume',
        'report',
      ])
      // Confere os pares from→to dos mutadores de status.
      expect(ev[1]).toMatchObject({ from_status: 'pending', to_status: 'approved' })
      expect(ev[2]).toMatchObject({ from_status: 'approved', to_status: 'running' })
      expect(ev[3]).toMatchObject({
        from_status: 'running',
        to_status: 'running',
        detail: 'rodando testes',
      })
      expect(ev[4]).toMatchObject({
        from_status: 'running',
        to_status: 'needs_input',
        detail: 'qual versão?',
      })
      expect(ev[5]).toMatchObject({ from_status: 'needs_input', to_status: 'running' })
      expect(ev[6]).toMatchObject({ from_status: 'running', to_status: 'done' })
    })

    it('NÃO loga quando a transição condicional não ocorre (progress em pending)', () => {
      const h = newHandoff() // pending
      store.progress(h.id, 'cedo demais') // no-op (não está running)
      const ev = events(h.id)
      expect(ev.map((e) => e.event)).toEqual(['create'])
    })

    it('reconcileStuck loga uma linha (interrupt) por handoff reconciliado', () => {
      const a = newHandoff('r1')
      store.approve(a.id, {})
      testDb.prepare("UPDATE handoffs SET status = 'running' WHERE id = ?").run(a.id) // child null
      const b = newHandoff('r2')
      store.approve(b.id, {})
      testDb.prepare("UPDATE handoffs SET status = 'running' WHERE id = ?").run(b.id)

      const n = store.reconcileStuck()
      expect(n).toBe(2)
      expect(events(a.id).at(-1)).toMatchObject({
        event: 'reconcileStuck',
        from_status: 'running',
        to_status: 'interrupted',
      })
      expect(events(b.id).at(-1)).toMatchObject({
        event: 'reconcileStuck',
        to_status: 'interrupted',
      })
    })

    it('fail() (erro REAL reportado) continua marcando failed, não interrupted', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      store.markRunning(h.id, 's')
      const after = store.fail(h.id, 'erro de tarefa real')
      expect(after.status).toBe('failed')
      expect(events(h.id).at(-1)).toMatchObject({
        event: 'fail',
        to_status: 'failed',
        detail: 'erro de tarefa real',
      })
    })
  })

  describe('create + fromRepoId', () => {
    it('persiste from_repo_id quando passado', () => {
      const h = store.create({
        targetRepoId: 'r1',
        fromRepoId: 'r2',
        task: 't',
        composedPrompt: 'p',
      })
      expect(h.fromRepoId).toBe('r2')
    })

    it('from_repo_id = null quando omitido', () => {
      const h = newHandoff()
      expect(h.fromRepoId).toBeNull()
    })
  })

  describe('markConsumed (proxy de consumo pela mãe)', () => {
    it('marca consumed_at + loga consume só quando done', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's')
      store.report(h.id, 'ok')

      const after = store.markConsumed(h.id)
      expect(after.consumedAt).not.toBeNull()
      expect(events(h.id).at(-1)).toMatchObject({ event: 'consume', to_status: 'done' })
    })

    it('idempotente: 2ª chamada não muda consumed_at nem duplica evento', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's')
      store.report(h.id, 'ok')

      const first = store.markConsumed(h.id)
      const second = store.markConsumed(h.id)
      expect(second.consumedAt).toBe(first.consumedAt)
      const consumeEvents = events(h.id).filter((e) => e.event === 'consume')
      expect(consumeEvents).toHaveLength(1)
    })

    it('não marca quando NÃO está done (ex.: running)', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's')
      const after = store.markConsumed(h.id)
      expect(after.consumedAt).toBeNull()
      expect(events(h.id).some((e) => e.event === 'consume')).toBe(false)
    })
  })

  describe('setOutcome (feedback humano)', () => {
    it('persiste o outcome e loga feedback com o status corrente', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's')
      store.report(h.id, 'ok')

      const after = store.setOutcome(h.id, 'useful')
      expect(after.outcome).toBe('useful')
      expect(events(h.id).at(-1)).toMatchObject({
        event: 'feedback',
        from_status: 'done',
        to_status: 'done',
        detail: 'useful',
      })
    })

    it('permite revisar o outcome (sobrescreve)', () => {
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's')
      store.report(h.id, 'ok')
      store.setOutcome(h.id, 'wrong')
      const after = store.setOutcome(h.id, 'partial')
      expect(after.outcome).toBe('partial')
      const feedback = events(h.id).filter((e) => e.event === 'feedback')
      expect(feedback).toHaveLength(2)
    })
  })

  describe('isActiveCrewChild (silencia a notificação nativa que o dock já dá)', () => {
    function seedSession(id: string, ccSessionId: string): void {
      testDb
        .prepare(
          `INSERT INTO sessions (id, repo_id, cc_session_id, status, started_at)
           VALUES (?, 'r1', ?, 'running', ?)`,
        )
        .run(id, ccSessionId, Date.now())
    }

    it('filha de handoff running → true', () => {
      seedSession('s1', 'cc-1')
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's1')
      expect(store.isActiveCrewChild('cc-1')).toBe(true)
    })

    it('needs_input também conta (é estado vivo dentro de running)', () => {
      seedSession('s1', 'cc-1')
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's1')
      store.ask(h.id, 'posso apagar?')
      expect(store.isActiveCrewChild('cc-1')).toBe(true)
    })

    it('handoff terminal → false (a filha voltou a ser sessão comum)', () => {
      seedSession('s1', 'cc-1')
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's1')
      store.report(h.id, 'ok')
      expect(store.isActiveCrewChild('cc-1')).toBe(false)
    })

    it('sessão que não veio de handoff → false', () => {
      seedSession('s9', 'cc-avulsa')
      expect(store.isActiveCrewChild('cc-avulsa')).toBe(false)
      expect(store.isActiveCrewChild('cc-inexistente')).toBe(false)
    })

    // O silêncio aqui só se paga porque o dock avisa — e o dispensado NÃO está no
    // dock. Sem esta cláusula, dispensar viraria mordaça: a filha pediria atenção
    // e nada apareceria em superfície nenhuma.
    it('handoff DISPENSADO → false (sem card no dock, a notificação nativa volta)', () => {
      seedSession('s1', 'cc-1')
      const h = newHandoff()
      store.approve(h.id, {})
      store.markRunning(h.id, 's1')
      store.dismiss(h.id)
      expect(store.isActiveCrewChild('cc-1')).toBe(false)
    })
  })

  describe('findActiveByTarget (dedup por alvo)', () => {
    it('acha handoff ativo pro mesmo repo-alvo', () => {
      const h = newHandoff('r1')
      expect(store.findActiveByTarget('r1')?.id).toBe(h.id)
      expect(store.findActiveByTarget('r2')).toBeNull()
    })

    it('ignora handoffs em estado terminal (done/rejected/failed)', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      store.markRunning(h.id, 's')
      store.report(h.id, 'ok')
      expect(store.findActiveByTarget('r1')).toBeNull()
    })

    // O dedup é a porta de entrada da MCP tool session_handoff. Recusar em nome de
    // um card DISPENSADO devolveria "já existe handoff ativo neste repo" apontando
    // pra algo que o usuário não vê, não abre e não encerra.
    it('ignora handoff DISPENSADO (card invisível não recusa nova delegação)', () => {
      const global = newHandoff('r1')
      store.dismiss(global.id)
      expect(store.findActiveByTarget('r1')).toBeNull()

      const daMae = store.create({
        targetRepoId: 'r2',
        motherSessionId: 'mother-a',
        task: 't',
        composedPrompt: 'p',
      })
      store.dismiss(daMae.id)
      expect(store.findActiveByTarget('r2', 'mother-a')).toBeNull()
    })

    it('ignora interrupted (recuperável NÃO conta como ativo → libera o teto/dedup)', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      store.markRunning(h.id, 's')
      store.failIfRunning(h.id, 'filha morreu') // running → interrupted
      expect(store.get(h.id)?.status).toBe('interrupted')
      // Dedup libera: um novo handoff pro mesmo alvo é permitido.
      expect(store.findActiveByTarget('r1')).toBeNull()
    })

    // Escopo por sessão-mãe: sem ele, duas mães ativas compartilhavam o mesmo
    // predicado por repo e uma podia receber a filha da outra.
    describe('escopo por sessão-mãe', () => {
      const MOTHER_A = 'mother-a'
      const MOTHER_B = 'mother-b'

      const handoffOf = (motherSessionId: string | null, targetRepoId = 'r1') =>
        store.create({ targetRepoId, motherSessionId, task: 't', composedPrompt: 'p' })

      it('escopado à mãe A ignora o handoff ativo da mãe B', () => {
        const b = handoffOf(MOTHER_B)
        expect(store.findActiveByTarget('r1', MOTHER_A)).toBeNull()
        expect(store.findActiveByTarget('r1', MOTHER_B)?.id).toBe(b.id)
      })

      it('acha o próprio handoff e não o de outra mãe', () => {
        const a = handoffOf(MOTHER_A)
        expect(store.findActiveByTarget('r1', MOTHER_A)?.id).toBe(a.id)
        expect(store.findActiveByTarget('r1', MOTHER_B)).toBeNull()
      })

      it('sem mãe (null/omitido) volta ao escopo GLOBAL por repo — o mais estrito', () => {
        const b = handoffOf(MOTHER_B)
        expect(store.findActiveByTarget('r1')?.id).toBe(b.id)
        expect(store.findActiveByTarget('r1', null)?.id).toBe(b.id)
        expect(store.findActiveByTarget('r1', undefined)?.id).toBe(b.id)
      })

      it('escopo por mãe NÃO enxerga handoff legado (mother_session_id null)', () => {
        const legacy = handoffOf(null)
        expect(store.findActiveByTarget('r1', MOTHER_A)).toBeNull()
        // Mas o escopo global continua barrando — é o fallback seguro.
        expect(store.findActiveByTarget('r1')?.id).toBe(legacy.id)
      })

      it('escopo por mãe respeita o repo-alvo', () => {
        handoffOf(MOTHER_A, 'r1')
        expect(store.findActiveByTarget('r2', MOTHER_A)).toBeNull()
      })
    })
  })

  // A INVARIANTE de visibilidade: um handoff com filha viva nunca pode estar
  // invisível em todas as superfícies ao mesmo tempo.
  describe('markRunning (adquirir filha viva devolve a visibilidade)', () => {
    it('zera dismissed_at: o card dispensado volta ao dock ao ganhar filha', () => {
      const h = newHandoff('r1')
      // Dispensa PERMITIDA: ainda pending, sem filha viva pra deixar órfã.
      expect(store.dismiss(h.id).dismissedAt).not.toBeNull()

      store.approve(h.id, {})
      const running = store.markRunning(h.id, 's-nasce-depois')
      expect(running.status).toBe('running')
      // Sem isto: fora do dock (dockCrew), fora da strip/switcher
      // (childSessionIds) e sem notificação (isActiveCrewChild) — uma PTY viva
      // queimando token sem nenhum lugar onde ser encontrada.
      expect(running.dismissedAt).toBeNull()
    })

    it('a filha readquirida volta a ser filha ativa pro main (notificação silenciada de novo)', () => {
      testDb
        .prepare(
          `INSERT INTO sessions (id, repo_id, cc_session_id, status, started_at)
           VALUES ('s-readq', 'r1', 'cc-readq', 'running', ?)`,
        )
        .run(Date.now())
      const h = newHandoff('r1')
      store.dismiss(h.id)
      store.approve(h.id, {})
      store.markRunning(h.id, 's-readq')
      expect(store.isActiveCrewChild('cc-readq')).toBe(true)
      expect(store.findActiveByTarget('r1')?.id).toBe(h.id)
    })
  })

  // Soltar do painel: a operação INVERSA da adoção. O que dismiss NÃO faz — cortar
  // o vínculo — é exatamente o que se testa aqui.
  describe('release (solta a filha do painel)', () => {
    it('zera child_session_id, carimba dismissed_at e preserva o id antigo no evento', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-solta', 'running')

      const after = store.release(h.id)
      expect(after.childSessionId).toBeNull()
      expect(after.dismissedAt).not.toBeNull()
      // A coluna era a única referência à filha: sem o carimbo no evento, a
      // rastreabilidade dela morreria junto com o vínculo.
      expect(events(h.id).at(-1)).toMatchObject({
        event: 'release',
        from_status: 'running',
        detail: 's-solta',
      })
    })

    it('handoff liberado NÃO é tocado pelo reconcileStuck', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-solta2', 'running')
      store.release(h.id)

      const before = store.get(h.id)!
      // O predicado do reconcileStuck inclui child_session_id IS NULL — se o
      // release deixasse o registro 'running', ele seria varrido e receberia o erro
      // genérico de "filha encerrada sem reportar". O release encerra antes, com o
      // motivo real, e o liberado sai do alcance da varredura.
      expect(store.reconcileStuck()).toBe(0)
      const after = store.get(h.id)!
      expect(after.status).toBe(before.status)
      expect(after.error).toBe(before.error)
      expect(after.status).toBe('interrupted')
      expect(after.error).toContain('Solta do painel')
    })

    it('NÃO reescreve o desfecho de um handoff já terminal (done permanece done)', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-done-solta', 'exited')
      store.report(h.id, 'concluído')

      const after = store.release(h.id)
      expect(after.status).toBe('done')
      expect(after.summary).toBe('concluído')
      expect(after.childSessionId).toBeNull()
      expect(events(h.id).at(-1)).toMatchObject({
        event: 'release',
        from_status: 'done',
        to_status: 'done',
        detail: 's-done-solta',
      })
    })

    it('soltar de novo é no-op (não empilha eventos)', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-solta3', 'running')
      store.release(h.id)
      const n = events(h.id).length

      store.release(h.id)
      expect(events(h.id)).toHaveLength(n)
    })

    it('preserva o instante da dispensa quando o card já tinha sido dispensado', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-solta4', 'running')
      const dismissed = store.dismiss(h.id).dismissedAt

      expect(store.release(h.id).dismissedAt).toBe(dismissed)
    })

    it('a sessão liberada deixa de ser achada por getByChildSession', () => {
      const h = newHandoff('r1')
      store.approve(h.id, {})
      spawnChild(h.id, 's-solta5', 'running')
      expect(store.getByChildSession('s-solta5')?.id).toBe(h.id)

      store.release(h.id)
      expect(store.getByChildSession('s-solta5')).toBeNull()
    })
  })

  // O campo que decide quem CONTINUA no Crew Dock: interrompida com transcript no
  // disco é pausada, não desfecho.
  describe('resumable (derivado)', () => {
    // Cada filha entra com cc_session_id PRÓPRIO (como na vida real). Importa aqui:
    // o memo de transcript do store é por cc_session_id e vive pelo processo — dois
    // casos compartilhando o mesmo uuid veriam o resultado um do outro.
    let seq = 0

    function interrupted(opts: { ccSessionId?: string | null; child?: boolean } = {}) {
      const h = newHandoff()
      if (opts.child !== false) {
        seq++
        const sessionId = `s${seq}`
        const cc =
          opts.ccSessionId === undefined
            ? `11111111-2222-4333-8444-${String(seq).padStart(12, '0')}`
            : opts.ccSessionId
        testDb
          .prepare(
            `INSERT INTO sessions (id, repo_id, cc_session_id, status, started_at)
             VALUES (?, 'r1', ?, 'exited', ?)`,
          )
          .run(sessionId, cc, Date.now())
        store.markRunning(h.id, sessionId)
      }
      store.failIfRunning(h.id, 'morreu')
      return store.get(h.id)!
    }

    it('interrompido + transcript no disco → true', () => {
      transcriptPath = '/tmp/t.jsonl'
      expect(interrupted().resumable).toBe(true)
    })

    it('interrompido sem transcript → false', () => {
      transcriptPath = null
      expect(interrupted().resumable).toBe(false)
    })

    it('cc_session_id ausente ou fora do formato UUID → false (nada a resumir)', () => {
      transcriptPath = '/tmp/t.jsonl'
      expect(interrupted({ ccSessionId: null }).resumable).toBe(false)
      expect(interrupted({ ccSessionId: 'nao-e-uuid' }).resumable).toBe(false)
    })

    // O short-circuit que segura o custo: só linha interrompida COM filha atrelada
    // chega a tocar o disco.
    it('status vivo/terminal sai false sem consultar o transcript', () => {
      transcriptPath = '/tmp/t.jsonl'
      const running = newHandoff()
      expect(store.get(running.id)!.resumable).toBe(false)
      const live = newHandoff('r2')
      store.markRunning(live.id, 's-live')
      const done = store.report(live.id, 'ok')
      expect(done.resumable).toBe(false)
    })

    it('interrompido sem filha atrelada → false', () => {
      transcriptPath = '/tmp/t.jsonl'
      expect(interrupted({ child: false }).resumable).toBe(false)
    })

    // O memo de transcript não é eterno: o .jsonl é arquivo de terceiro (o Claude
    // Code escreve, limpeza manual apaga) e o app fica dias aberto. Memo eterno =
    // card oferecendo "Retomar" pra uma conversa que já não existe até reiniciar.
    it('o carimbo do memo expira: transcript apagado deixa de ser retomável sem reiniciar o app', () => {
      vi.useFakeTimers()
      try {
        transcriptPath = '/tmp/t.jsonl'
        const h = interrupted()
        expect(h.resumable).toBe(true)

        // Apagado do disco por fora, com o app aberto.
        transcriptPath = null
        // Dentro da janela o memo ainda vale — é ele que segura o custo das
        // rajadas de recarga da lista.
        expect(store.get(h.id)!.resumable).toBe(true)

        vi.advanceTimersByTime(31_000)
        expect(store.get(h.id)!.resumable).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('listEvents (linha do tempo do fio)', () => {
    it('devolve a trilha na ordem em que aconteceu, só do handoff pedido', () => {
      const h = newHandoff()
      const other = newHandoff('r2')
      store.markRunning(h.id, 'child-1')
      store.progress(h.id, 'lendo o código')
      store.markRunning(other.id, 'child-2')

      const events = store.listEvents(h.id)
      expect(events.map((e) => [e.event, e.fromStatus, e.toStatus])).toEqual([
        ['create', null, 'pending'],
        ['markRunning', 'pending', 'running'],
        ['progress', 'running', 'running'],
      ])
      expect(events.every((e) => e.handoffId === h.id)).toBe(true)
      expect(events[2].detail).toBe('lendo o código')
    })

    it('mapeia predecessor_session_id da migration 037', () => {
      const h = newHandoff()
      expect(store.get(h.id)?.predecessorSessionId).toBeNull()
      testDb.prepare('UPDATE handoffs SET predecessor_session_id = ? WHERE id = ?').run('old', h.id)
      expect(store.get(h.id)?.predecessorSessionId).toBe('old')
    })
  })

  describe('transferMother (bastão da mãe)', () => {
    function childOf(mother: string, child: string) {
      const h = store.create({
        targetRepoId: ensureRepo(`repo-${child}`),
        task: `tarefa de ${child}`,
        composedPrompt: 'p',
        motherSessionId: mother,
        status: 'approved',
      })
      return store.markRunning(h.id, child)
    }

    it('move só os handoffs não-terminais da antecessora e mantém os encerrados', () => {
      const c1 = childOf('m-old', 'c1')
      const c2 = childOf('m-old', 'c2')
      store.ask(c2.id, 'posso?')
      const done = childOf('m-old', 'c3')
      store.report(done.id, 'feito')
      const other = childOf('m-outra', 'c4')

      const moved = store.transferMother('m-old', 'm-new')

      expect(moved.map((h) => h.id).sort()).toEqual([c1.id, c2.id].sort())
      expect(store.get(c1.id)?.motherSessionId).toBe('m-new')
      expect(store.get(c2.id)?.motherSessionId).toBe('m-new')
      expect(store.get(c2.id)?.status).toBe('needs_input')
      expect(store.get(done.id)?.motherSessionId).toBe('m-old')
      expect(store.get(other.id)?.motherSessionId).toBe('m-outra')
    })

    it('registra mother_transferred com {from,to} na trilha, sem tocar predecessor_session_id', () => {
      const c1 = childOf('m-old', 'c1')
      store.transferMother('m-old', 'm-new')
      const ev = store.listEvents(c1.id).find((e) => e.event === 'mother_transferred')
      expect(ev).toBeDefined()
      expect(ev?.fromStatus).toBe('running')
      expect(ev?.toStatus).toBe('running')
      expect(JSON.parse(ev!.detail!)).toEqual({ from: 'm-old', to: 'm-new' })
      expect(store.get(c1.id)?.predecessorSessionId).toBeNull()
    })

    it('report e ask da filha depois do relink apontam para a sucessora', () => {
      const c1 = childOf('m-old', 'c1')
      const c2 = childOf('m-old', 'c2')
      store.transferMother('m-old', 'm-new')
      store.ask(c1.id, 'qual branch?')
      store.report(c2.id, 'pronto')
      expect(store.get(c1.id)?.motherSessionId).toBe('m-new')
      expect(store.get(c2.id)?.motherSessionId).toBe('m-new')
      expect(store.get(c2.id)?.status).toBe('done')
    })

    // Regressão: o recorte era "não-terminal", então uma sessão que só delegou
    // uma vez (filha interrompida sem transcript, ou dispensada) virava mãe no
    // bastão sem nunca ter mostrado o badge no mapa.
    it('não move filha interrompida sem retomada nem handoff dispensado', () => {
      const live = childOf('m-old', 'c1')
      const dead = childOf('m-old', 'c2')
      store.failIfRunning(dead.id, 'pty morreu')
      const gone = childOf('m-old', 'c3')
      store.dismiss(gone.id)

      expect(store.get(dead.id)?.status).toBe('interrupted')
      expect(store.get(dead.id)?.resumable).toBe(false)
      expect(store.listRelinkableByMother('m-old').map((h) => h.id)).toEqual([live.id])
      expect(store.transferMother('m-old', 'm-new').map((h) => h.id)).toEqual([live.id])
      expect(store.get(dead.id)?.motherSessionId).toBe('m-old')
      expect(store.get(gone.id)?.motherSessionId).toBe('m-old')
    })

    it('mesma sessão nos dois lados ou sem filhas: no-op', () => {
      const c1 = childOf('m-old', 'c1')
      expect(store.transferMother('m-old', 'm-old')).toEqual([])
      expect(store.transferMother('ninguem', 'm-new')).toEqual([])
      expect(store.listEvents(c1.id).some((e) => e.event === 'mother_transferred')).toBe(false)
    })

    it('listRelinkableByMother lista o que o bastão vai mover', () => {
      const c1 = childOf('m-old', 'c1')
      const done = childOf('m-old', 'c3')
      store.report(done.id, 'feito')
      expect(store.listRelinkableByMother('m-old').map((h) => h.id)).toEqual([c1.id])
    })
  })

  describe('encerrada pelo usuário (ended_by_user_at)', () => {
    function runningChild(): string {
      const h = newHandoff()
      store.markRunning(h.id, 's-kid')
      return h.id
    }

    it('nasce sem a marca; marcar e desmarcar não mexem no status nem no vínculo', () => {
      const id = runningChild()
      expect(store.get(id)?.endedByUserAt).toBeNull()

      const marked = store.setEndedByUser(id, true)
      expect(marked.endedByUserAt).toEqual(expect.any(Number))
      expect(marked.status).toBe('running')
      expect(marked.childSessionId).toBe('s-kid')

      const cleared = store.setEndedByUser(id, false)
      expect(cleared.endedByUserAt).toBeNull()
      expect(cleared.status).toBe('running')
      expect(cleared.childSessionId).toBe('s-kid')
    })

    it('marcar duas vezes preserva o instante e grava um evento só', () => {
      const id = runningChild()
      const first = store.setEndedByUser(id, true).endedByUserAt
      expect(store.setEndedByUser(id, true).endedByUserAt).toBe(first)
      expect(store.listEvents(id).filter((e) => e.event === 'ended_by_user')).toHaveLength(1)
    })

    it('a marca sobrevive à PTY morrer: interrupted, ainda vinculada', () => {
      const id = runningChild()
      store.setEndedByUser(id, true)
      const out = store.failIfRunning(id, 'encerrada')
      expect(out?.status).toBe('interrupted')
      expect(out?.endedByUserAt).not.toBeNull()
      expect(out?.childSessionId).toBe('s-kid')
    })

    it('markRunning (filha viva de novo) limpa a marca', () => {
      const id = runningChild()
      store.setEndedByUser(id, true)
      store.failIfRunning(id, 'encerrada')
      expect(store.markRunning(id, 's-kid-2').endedByUserAt).toBeNull()
    })

    it('relink com a filha viva limpa a marca; com a filha morta, mantém', () => {
      const id = runningChild()
      store.setEndedByUser(id, true)
      store.failIfRunning(id, 'encerrada')
      const dead = store.relink(id, { childSessionId: 's-kid', childAlive: false })
      expect(dead.endedByUserAt).not.toBeNull()
      const alive = store.relink(id, { childSessionId: 's-kid', childAlive: true })
      expect(alive.endedByUserAt).toBeNull()
    })

    it('handoff inexistente lança', () => {
      expect(() => store.setEndedByUser('nope', true)).toThrow(/handoff not found/)
    })
  })
})

// Posse dentro do create (transação + índice UNIQUE parcial da 057). newHandoff é
// 'interactive' = escreve, e sem feature o diretório é a raiz do repo.
describe('handoff-store — posse atômica do repo-alvo', () => {
  beforeEach(() => {
    testDb = new Database(':memory:')
    testDb.pragma('foreign_keys = ON')
    applyAllMigrations(testDb)
    seed(testDb)
  })

  afterEach(() => {
    testDb.close()
  })

  it('2 creates no mesmo repo: 1 ok + 1 HandoffDuplicateError tipado', () => {
    const ok = newHandoff('r1')
    let err: unknown
    try {
      newHandoff('r1')
    } catch (e) {
      err = e
    }
    expect(store.isHandoffDuplicateError(err)).toBe(true)
    expect((err as store.HandoffDuplicateError).code).toBe('HANDOFF_DUPLICATE')
    expect((err as store.HandoffDuplicateError).existing.id).toBe(ok.id)
    const n = testDb.prepare('SELECT COUNT(*) AS n FROM handoffs').get() as { n: number }
    expect(n.n).toBe(1)
  })

  it('repo com handoff encerrado ou dispensado não bloqueia', () => {
    const done = newHandoff('r1')
    store.markRunning(done.id, 's1')
    store.report(done.id, 'ok')
    const dismissed = newHandoff('r1')
    store.dismiss(dismissed.id)
    expect(newHandoff('r1').status).toBe('pending')
  })

  it('force sem motivo é recusado sem tocar o ativo', () => {
    const active = newHandoff('r1')
    expect(() =>
      store.create(
        { targetRepoId: 'r1', task: 't', composedPrompt: 'p' },
        { force: { reason: '   ' } },
      ),
    ).toThrow(/motivo/)
    expect(store.get(active.id)?.status).toBe('pending')
  })

  it('force com motivo: o ativo vira interrupted e as duas pontas ganham evento', () => {
    const active = newHandoff('r1')
    store.markRunning(active.id, 's1')
    const next = store.create(
      { targetRepoId: 'r1', task: 't', composedPrompt: 'p' },
      { force: { reason: 'filha travada' } },
    )
    const old = store.get(active.id)!
    expect(old.status).toBe('interrupted')
    expect(old.error).toContain('filha travada')
    const sup = store.listEvents(active.id).find((e) => e.event === 'force_superseded')!
    expect(sup.fromStatus).toBe('running')
    expect(JSON.parse(sup.detail!)).toEqual({ by: next.id, reason: 'filha travada' })
    const forced = store.listEvents(next.id).find((e) => e.event === 'force')!
    expect(JSON.parse(forced.detail!)).toEqual({ superseded: active.id, reason: 'filha travada' })
  })

  it('reativar um interrupted com outro ativo no repo vira HandoffDuplicateError (índice)', () => {
    const first = newHandoff('r1')
    store.markRunning(first.id, 's1')
    store.failIfRunning(first.id, 'pty morreu')
    const second = newHandoff('r1')
    expect(() => store.markRunning(first.id, 's1-retomada')).toThrow(store.HandoffDuplicateError)
    expect(store.get(first.id)?.status).toBe('interrupted')
    expect(store.get(second.id)?.status).toBe('pending')
  })

  it('undismiss com outro ativo no repo vira HandoffDuplicateError (índice)', () => {
    const first = newHandoff('r1')
    store.dismiss(first.id)
    newHandoff('r1')
    expect(() => store.undismiss(first.id)).toThrow(store.HandoffDuplicateError)
  })
})

// Posse por DIRETÓRIO de trabalho (migration 057): só filhas que escrevem contam,
// e o diretório é o worktree da feature no repo (se existe no disco) ou a raiz.
describe('handoff-store — posse por diretório de trabalho', () => {
  const dirs: string[] = []

  function worktreeFor(featureId: string, repoId: string): string {
    const dir = mkdtempSync(join(tmpdir(), `wt-${featureId}-`))
    dirs.push(dir)
    const now = Date.now()
    testDb
      .prepare(
        `INSERT INTO features (id, project_id, slug, title, status, doc_path, created_at, updated_at)
         VALUES (?, 'p1', ?, ?, 'in-progress', ?, ?, ?)`,
      )
      .run(featureId, featureId, featureId, `/tmp/${featureId}.md`, now, now)
    testDb
      .prepare('INSERT INTO feature_repos (feature_id, repo_id, worktree_path) VALUES (?, ?, ?)')
      .run(featureId, repoId, dir)
    return dir
  }

  function writer(featureId?: string) {
    return store.create({
      targetRepoId: 'r1',
      featureId,
      task: 't',
      composedPrompt: 'p',
      mode: 'auto-edits',
    })
  }

  beforeEach(() => {
    testDb = new Database(':memory:')
    testDb.pragma('foreign_keys = ON')
    applyAllMigrations(testDb)
    seed(testDb)
  })

  afterEach(() => {
    testDb.close()
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('duas writers em worktrees diferentes do mesmo repo: ambas nascem', () => {
    const wtA = worktreeFor('fa', 'r1')
    const wtB = worktreeFor('fb', 'r1')
    const a = writer('fa')
    const b = writer('fb')
    expect(store.workDirOf(a.id)).toBe(wtA)
    expect(store.workDirOf(b.id)).toBe(wtB)
    expect(store.findActiveWriterByWorkDir(wtA)?.id).toBe(a.id)
    expect(store.findActiveWriterByWorkDir(wtB)?.id).toBe(b.id)
  })

  it('duas writers no mesmo diretório: duplicate, e force exige motivo', () => {
    const first = writer()
    expect(store.workDirOf(first.id)).toBe('/tmp/r1')
    expect(() => writer()).toThrow(store.HandoffDuplicateError)
    expect(() =>
      store.create(
        { targetRepoId: 'r1', task: 't', composedPrompt: 'p', mode: 'auto-edits' },
        { force: { reason: ' ' } },
      ),
    ).toThrow(/motivo/)
    const forced = store.create(
      { targetRepoId: 'r1', task: 't', composedPrompt: 'p', mode: 'auto-edits' },
      { force: { reason: 'revisão substitui' } },
    )
    expect(store.get(first.id)?.status).toBe('interrupted')
    expect(store.listEvents(forced.id).some((e) => e.event === 'force')).toBe(true)
  })

  it('worktree registrado mas removido do disco cai na raiz do repo e disputa com ela', () => {
    const wt = worktreeFor('gone', 'r1')
    rmSync(wt, { recursive: true, force: true })
    writer()
    expect(() => writer('gone')).toThrow(store.HandoffDuplicateError)
  })

  it('mesmo checkout por trailing slash, symlink ou worktree = raiz: uma chave só', () => {
    const real = mkdtempSync(join(tmpdir(), 'wd-real-'))
    const link = `${real}-link`
    dirs.push(real, link)
    symlinkSync(real, link)
    testDb.prepare('UPDATE repos SET path = ? WHERE id = ?').run(`${real}/`, 'r1')
    testDb.prepare('UPDATE repos SET path = ? WHERE id = ?').run(link, 'r2')
    const first = writer()
    expect(store.workDirOf(first.id)).toBe(real)
    expect(() =>
      store.create({ targetRepoId: 'r2', task: 't', composedPrompt: 'p', mode: 'auto-edits' }),
    ).toThrow(store.HandoffDuplicateError)
    const now = Date.now()
    testDb
      .prepare(
        `INSERT INTO features (id, project_id, slug, title, status, doc_path, created_at, updated_at)
         VALUES ('froot', 'p1', 'froot', 'froot', 'in-progress', '/tmp/froot.md', ?, ?)`,
      )
      .run(now, now)
    testDb
      .prepare('INSERT INTO feature_repos (feature_id, repo_id, worktree_path) VALUES (?, ?, ?)')
      .run('froot', 'r1', link)
    expect(() => writer('froot')).toThrow(store.HandoffDuplicateError)
  })

  it('writer + filha plan no mesmo checkout: ambas nascem, nos dois sentidos', () => {
    const impl = writer()
    const review = store.create({ targetRepoId: 'r1', task: 'rev', composedPrompt: 'p', mode: 'plan' })
    expect(store.workDirOf(review.id)).toBe(store.workDirOf(impl.id))
    expect(store.findActiveWriterByWorkDir('/tmp/r1')?.id).toBe(impl.id)
    store.markRunning(review.id, 's-review')
    expect(store.get(review.id)?.status).toBe('running')

    // plan antes da writer também não trava a writer.
    const reader = store.create({ targetRepoId: 'r2', task: 'ler', composedPrompt: 'p', mode: 'plan' })
    const w2 = store.create({ targetRepoId: 'r2', task: 'w', composedPrompt: 'p', mode: 'auto-edits' })
    expect(reader.status).toBe('pending')
    expect(w2.status).toBe('pending')
  })
})
