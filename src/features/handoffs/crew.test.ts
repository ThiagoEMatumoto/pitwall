import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Badge e ordem do dock leem a fila única; o estado sai do handoffStore REAL.
let testDb: Database.Database
vi.mock('../../../electron/main/services/db', () => ({ getDb: () => testDb }))
let transcriptPath: string | null = null
vi.mock('../../../electron/main/services/transcript-path', () => ({
  PROJECTS_ROOT: '/nonexistent-projects-root',
  findTranscriptPath: () => transcriptPath,
}))

// crew.ts importa @/store/handoffsStore, que importa @/lib/ipc e lê window.api no
// module-eval. As funções puras testadas aqui não tocam a API, mas o import
// precisa de um stub mínimo. Stub ANTES do import dinâmico (top-level await
// garante a ordem) — mesmo padrão de HandoffCard.test.ts.
vi.stubGlobal('window', {
  ...globalThis.window,
  api: new Proxy({}, { get: () => new Proxy({}, { get: () => () => undefined }) }),
})

const {
  splitAlias,
  dockCrew,
  hiddenCrewSessionIds,
  crewCcSessionIds,
  crewResumedAfterQuestion,
  crewAttentionCount,
  crewTerminalTarget,
  orderCrew,
  resolveCrewFocus,
  crewEntryFocus,
  stepCrewFocus,
  crewFocusAfterDismiss,
  openPaneKeys,
  paneShowsLive,
  childrenMissedToast,
  backgroundChildrenByMother,
} = await import('./crew')
const { crewOnlyCount, crewOnlySessions, visibleLiveSessions } =
  await import('@/features/session-switcher/useGlobalSessions')
const { motherOfChildMap } = await import('@/features/sessions/conversation-hierarchy')
const { readHierarchyLinks } = await import('../../../electron/main/services/session-graph')
const store = await import('../../../electron/main/services/handoff-store')
const { markHibernated, clearConversationHibernated } =
  await import('../../../electron/main/services/hibernate/hibernated-store')
const { readRequestInput, readTransitions, toAttentionLive } =
  await import('../../../electron/main/services/attention/attention-service')
const { projectAttention } = await import('../../../shared/attention/project-attention')
const { attentionHandoffIds, humanQueue } = await import('../../../shared/attention/selectors')
const harness = await import('../../../electron/main/services/attention/attention-test-harness')

type Handoff = import('../../../shared/types/ipc').Handoff
type LiveSessionInfo = import('../../../shared/types/ipc').LiveSessionInfo

// Casts mínimos: só preenchemos os campos que estas funções puras leem.
const hf = (over: Partial<Handoff>) => ({ ...over }) as Handoff
const live = (over: Partial<LiveSessionInfo>) => ({ ...over }) as LiveSessionInfo

describe('splitAlias', () => {
  it('null/undefined → null', () => {
    expect(splitAlias(null)).toBeNull()
    expect(splitAlias(undefined)).toBeNull()
  })

  it('string vazia ou só espaços → null', () => {
    expect(splitAlias('')).toBeNull()
    expect(splitAlias('   ')).toBeNull()
  })

  it('só hífens → null (filter(Boolean) esvazia as partes)', () => {
    expect(splitAlias('---')).toBeNull()
  })

  it('só o nome → scope null', () => {
    expect(splitAlias('helena')).toEqual({ name: 'Helena', scope: null })
  })

  it('nome + escopo simples', () => {
    expect(splitAlias('helena-auth')).toEqual({ name: 'Helena', scope: 'auth' })
  })

  it('escopo com vários segmentos é rejuntado com hífen', () => {
    expect(splitAlias('helena-auth-refactor')).toEqual({
      name: 'Helena',
      scope: 'auth-refactor',
    })
  })

  it('sufixo numérico de desambiguação fica no escopo', () => {
    expect(splitAlias('helena-auth-2')).toEqual({ name: 'Helena', scope: 'auth-2' })
  })

  it('hífens repetidos/nas pontas são ignorados', () => {
    expect(splitAlias('-helena--auth-')).toEqual({ name: 'Helena', scope: 'auth' })
  })

  it('espaços em volta são aparados antes de fatiar', () => {
    expect(splitAlias('  helena-auth  ')).toEqual({ name: 'Helena', scope: 'auth' })
  })

  // O alias técnico é kebab SEM acento (é o endereço do SendMessage e não pode
  // mudar); só o rótulo de tela recebe o acento.
  it('nome do roster com acento é exibido acentuado, sem alterar o escopo', () => {
    expect(splitAlias('mauricio-billing')).toEqual({ name: 'Maurício', scope: 'billing' })
    expect(splitAlias('otavio-search-2')).toEqual({ name: 'Otávio', scope: 'search-2' })
  })

  it('mapa de exibição é case-insensitive na chave', () => {
    expect(splitAlias('Mauricio-billing')?.name).toBe('Maurício')
    expect(splitAlias('OTAVIO')?.name).toBe('Otávio')
  })

  it('nome fora do mapa cai no capitalize simples (sem inventar acento)', () => {
    expect(splitAlias('otaviano-x')?.name).toBe('Otaviano')
    expect(splitAlias('mauricia-x')?.name).toBe('Mauricia')
  })
})

describe('dockCrew', () => {
  it('ativo normal entra', () => {
    const handoffs = [
      hf({ id: 'a', status: 'pending' }),
      hf({ id: 'b', status: 'approved' }),
      hf({ id: 'c', status: 'running' }),
      hf({ id: 'd', status: 'needs_input' }),
    ]
    expect(dockCrew(handoffs).map((h) => h.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  // O caso que motivou o dockCrew: fechar a aba (ou reiniciar o app) faz o
  // reconcileStuck carimbar 'interrupted', e a filha sumia do dock ainda dando
  // pra retomar — o único lugar de onde ela voltaria.
  it('interrompido + retomável CONTINUA no dock', () => {
    const handoffs = [hf({ id: 'a', status: 'interrupted', resumable: true })]
    expect(dockCrew(handoffs).map((h) => h.id)).toEqual(['a'])
  })

  it('interrompido sem transcript (não-retomável) sai — não há o que fazer com ele', () => {
    const handoffs = [hf({ id: 'a', status: 'interrupted', resumable: false })]
    expect(dockCrew(handoffs)).toEqual([])
  })

  it('dispensado sai, mesmo ativo (o carimbo manda sobre o status)', () => {
    const handoffs = [
      hf({ id: 'a', status: 'running', dismissedAt: 123 }),
      hf({ id: 'b', status: 'needs_input', dismissedAt: 123 }),
      hf({ id: 'c', status: 'interrupted', resumable: true, dismissedAt: 123 }),
      hf({ id: 'd', status: 'running', dismissedAt: null }),
    ]
    expect(dockCrew(handoffs).map((h) => h.id)).toEqual(['d'])
  })

  it('terminais de verdade continuam fora', () => {
    const handoffs = [
      hf({ id: 'a', status: 'done' }),
      hf({ id: 'b', status: 'failed' }),
      hf({ id: 'c', status: 'rejected' }),
    ]
    expect(dockCrew(handoffs)).toEqual([])
  })

  // Soltar do painel (handoff-store.release) devolve a sessão à condição de sessão
  // normal: dismissedAt carimbado + childSessionId zerado + status encerrado. O
  // dock não a mostra — e, diferente da dispensada, ela também não fica escondida
  // das superfícies normais (é o ponto da operação).
  it('liberado (solto do painel) sai do dock e a sessão volta às superfícies normais', () => {
    const handoffs = [
      hf({
        id: 'solta',
        status: 'interrupted',
        resumable: false,
        childSessionId: null,
        dismissedAt: 123,
      }),
      hf({ id: 'viva', status: 'running', childSessionId: 's2' }),
    ]
    const sessions = [
      live({ id: 's1', ccSessionId: 'cc1' }),
      live({ id: 's2', ccSessionId: 'cc2' }),
    ]
    expect(dockCrew(handoffs).map((h) => h.id)).toEqual(['viva'])
    // s1 (a sessão que foi solta) reaparece na strip/switcher: sem vínculo, ela
    // não é mais filha de ninguém.
    expect(hiddenCrewSessionIds(handoffs, sessions, new Set())).toEqual(new Set(['s2']))
  })

  it('filha viva cuja linha mudou (resume/wake) segue no dock pelo vínculo da conversa', () => {
    // O handoff ativo ainda aponta para a linha antiga 's-old'; a viva é 's-new'.
    const handoffs = [hf({ id: 'a', status: 'running', childSessionId: 's-old' })]
    const sessions = [live({ id: 's-new', ccSessionId: 'cc1' })]
    const byConversation = new Map([['s-new', 'a']])
    expect(hiddenCrewSessionIds(handoffs, sessions, new Set())).toEqual(new Set())
    expect(hiddenCrewSessionIds(handoffs, sessions, new Set(), byConversation)).toEqual(
      new Set(['s-new']),
    )
    // Com a aba aberta ela volta a ser sessão de primeira classe; handoff done não esconde.
    expect(hiddenCrewSessionIds(handoffs, sessions, new Set(['cc1']), byConversation).size).toBe(0)
    const done = [hf({ id: 'a', status: 'done', childSessionId: 's-old' })]
    expect(hiddenCrewSessionIds(done, sessions, new Set(), byConversation).size).toBe(0)
  })

  // A INVARIANTE: sair do dock (dismissedAt) OBRIGA a sessão a voltar pras
  // superfícies normais — um handoff com filha viva não pode estar invisível em
  // todas ao mesmo tempo. A pausada é o caso simétrico: continua no dock e nem
  // tem PTY pra esconder de lugar nenhum.
  it('a dispensada viva sai do dock E volta pra strip/switcher (nunca invisível nas duas)', () => {
    const handoffs = [
      hf({ id: 'a', status: 'running', childSessionId: 's1' }),
      hf({ id: 'b', status: 'running', childSessionId: 's2', dismissedAt: 123 }),
      hf({ id: 'c', status: 'interrupted', resumable: true, childSessionId: 's3' }),
    ]
    const sessions = [
      live({ id: 's1', ccSessionId: 'cc1' }),
      live({ id: 's2', ccSessionId: 'cc2' }),
      live({ id: 's3', ccSessionId: 'cc3' }),
    ]
    // b some do escondido justamente porque some do dock; c nunca entrou
    // (interrupted não é status ativo).
    expect(hiddenCrewSessionIds(handoffs, sessions, new Set())).toEqual(new Set(['s1']))
    expect(dockCrew(handoffs).map((h) => h.id)).toEqual(['a', 'c'])
    // Nenhuma filha viva ficou fora das DUAS superfícies.
    for (const h of handoffs) {
      const noDock = !dockCrew(handoffs).some((d) => d.id === h.id)
      const naStrip = !hiddenCrewSessionIds(handoffs, sessions, new Set()).has(h.childSessionId!)
      expect(noDock && !naStrip).toBe(false)
    }
  })
})

describe('hiddenCrewSessionIds', () => {
  const handoffs = [
    hf({ id: 'h1', status: 'running', childSessionId: 's1' }),
    hf({ id: 'h2', status: 'needs_input', childSessionId: 's2' }),
    hf({ id: 'h3', status: 'done', childSessionId: 's3' }),
  ]
  const sessions = [
    live({ id: 's1', ccSessionId: 'cc1' }),
    live({ id: 's2', ccSessionId: 'cc2' }),
    live({ id: 's3', ccSessionId: 'cc3' }),
    live({ id: 's9', ccSessionId: 'cc9' }),
  ]

  it('esconde as filhas de handoff ativo que não têm pane aberta', () => {
    expect(hiddenCrewSessionIds(handoffs, sessions, new Set())).toEqual(new Set(['s1', 's2']))
  })

  it('filha com pane aberta vira sessão de primeira classe (deixa de ser escondida)', () => {
    expect(hiddenCrewSessionIds(handoffs, sessions, new Set(['cc1']))).toEqual(new Set(['s2']))
  })

  it('sessão de handoff terminal e sessão avulsa nunca entram', () => {
    const hidden = hiddenCrewSessionIds(handoffs, sessions, new Set())
    expect(hidden.has('s3')).toBe(false)
    expect(hidden.has('s9')).toBe(false)
  })
})

describe('crewCcSessionIds', () => {
  it('traduz Session.id de filha ativa → ccSessionId', () => {
    const handoffs = [
      hf({ status: 'running', childSessionId: 's1' }),
      hf({ status: 'done', childSessionId: 's2' }),
    ]
    const sessions = [
      live({ id: 's1', ccSessionId: 'cc1' }),
      live({ id: 's2', ccSessionId: 'cc2' }),
    ]
    expect(crewCcSessionIds(handoffs, sessions)).toEqual(new Set(['cc1']))
  })

  it('filha ainda sem sessão viva → conjunto vazio', () => {
    const handoffs = [hf({ status: 'running', childSessionId: 's1' })]
    expect(crewCcSessionIds(handoffs, [])).toEqual(new Set())
  })
})

describe('crewResumedAfterQuestion', () => {
  it('progresso posterior à pergunta = a filha já foi respondida fora do app', () => {
    expect(
      crewResumedAfterQuestion(
        hf({ status: 'needs_input', questionAskedAt: 1000, stepUpdatedAt: 2000 }),
      ),
    ).toBe(true)
  })

  it('progresso anterior à pergunta não conta (é o passo que precedeu o bloqueio)', () => {
    expect(
      crewResumedAfterQuestion(
        hf({ status: 'needs_input', questionAskedAt: 2000, stepUpdatedAt: 1000 }),
      ),
    ).toBe(false)
  })

  it('empate não conta: só progresso ESTRITAMENTE posterior é evidência', () => {
    expect(
      crewResumedAfterQuestion(
        hf({ status: 'needs_input', questionAskedAt: 1000, stepUpdatedAt: 1000 }),
      ),
    ).toBe(false)
  })

  it('sem um dos carimbos não há evidência (handoff legado, filha que nunca reportou)', () => {
    expect(
      crewResumedAfterQuestion(
        hf({ status: 'needs_input', questionAskedAt: null, stepUpdatedAt: 2000 }),
      ),
    ).toBe(false)
    expect(
      crewResumedAfterQuestion(
        hf({ status: 'needs_input', questionAskedAt: 1000, stepUpdatedAt: null }),
      ),
    ).toBe(false)
  })

  it('só faz sentido em needs_input', () => {
    expect(
      crewResumedAfterQuestion(
        hf({ status: 'running', questionAskedAt: 1000, stepUpdatedAt: 2000 }),
      ),
    ).toBe(false)
  })
})

type Status = import('../../../shared/tui/attention-reason').LiveStatus
type Scan = import('../../../shared/tui/attention-reason').ScreenScan

function liveOf(id: string, status: Status, scan: Scan | null) {
  const row = testDb
    .prepare('SELECT id, feature_id, repo_id FROM sessions WHERE id = ?')
    .get(id) as {
    id: string
    feature_id: string | null
    repo_id: string | null
  }
  return toAttentionLive(
    row,
    { status, lastActivityAt: 1, name: null },
    scan,
    scan?.menu ? 1 : null,
  )
}

function child(repo: string, sid: string) {
  harness.seedSession(testDb, sid, { repoId: repo })
  const h = store.create({
    targetRepoId: repo,
    motherSessionId: 'm',
    task: sid,
    composedPrompt: 'p',
  })
  return store.markRunning(h.id, sid)
}

function projected(live: ReturnType<typeof liveOf>[]) {
  const handoffs = store.list()
  return {
    handoffs,
    attention: projectAttention({
      handoffs,
      transitions: readTransitions(testDb, handoffs),
      live,
      ...readRequestInput(),
    }),
  }
}

describe('crewAttentionCount / orderCrew — fila única', () => {
  beforeEach(() => {
    testDb = new Database(':memory:')
    testDb.pragma('foreign_keys = ON')
    harness.applyAllMigrations(testDb)
    harness.seedRepos(testDb)
    harness.seedSession(testDb, 'm')
    transcriptPath = null
  })
  afterEach(() => testDb.close())

  it('conta pergunta aberta e menu na tela da filha; a falha (fora do dock) fica só no HUD', async () => {
    const a = child('r1', 'a')
    store.ask(a.id, 'q')
    child('r2', 'b')
    const f = child('r3', 'f')
    store.fail(f.id, 'x')
    const { handoffs, attention } = projected([
      liveOf('m', 'idle', null),
      liveOf('b', 'waiting', await harness.scanFixture('permission-bash')),
    ])
    expect(humanQueue(attention)).toHaveLength(3)
    expect(crewAttentionCount(attention, handoffs)).toBe(2)
  })

  it('filha em fim de turno e filha que já retomou depois da pergunta não contam', async () => {
    child('r1', 'c')
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(10_000)
      const r = child('r2', 'r')
      // Retomada por progress é regra do needs_input legado (sem pedido tipado).
      harness.legacyAsk(testDb, r.id, 'q')
      vi.setSystemTime(20_000)
      store.progress(r.id, 'segui')
    } finally {
      vi.useRealTimers()
    }
    const { handoffs, attention } = projected([
      liveOf('c', 'waiting', await harness.scanFixture('idle-prompt')),
      liveOf('r', 'working', null),
    ])
    expect(crewAttentionCount(attention, handoffs)).toBe(0)
  })

  it('dispensada não conta (badge e lista do dock concordam)', () => {
    const a = child('r1', 'a')
    store.ask(a.id, 'q')
    store.dismiss(a.id)
    const { handoffs, attention } = projected([])
    expect(crewAttentionCount(attention, handoffs)).toBe(0)
  })

  it('interrompida retomável conta: está no dock e dá pra retomar', () => {
    const a = child('r1', 'a')
    store.failIfRunning(a.id, 'PTY morreu')
    transcriptPath = '/tmp/t.jsonl'
    const { handoffs, attention } = projected([])
    expect(crewAttentionCount(attention, handoffs)).toBe(1)
  })

  it('orderCrew promove quem está na fila e preserva a ordem do store no resto', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const ids: string[] = []
      for (const [n, sid] of ['a', 'b', 'c', 'd'].entries()) {
        vi.setSystemTime(1_000 * (n + 1))
        ids.push(child(`r${n + 1}`, sid).id)
      }
      store.ask(ids[1], 'q')
      store.ask(ids[3], 'q')
      const { handoffs, attention } = projected([])
      const order = orderCrew(handoffs, attentionHandoffIds(humanQueue(attention))).map(
        (h) => h.childSessionId,
      )
      // store: created_at DESC → d, c, b, a; atenção (d, b) na frente.
      expect(order).toEqual(['d', 'b', 'c', 'a'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('orderCrew descarta handoffs terminais junto com o dockCrew', () => {
    const a = child('r1', 'a')
    store.report(a.id, 'ok')
    child('r2', 'b')
    const { handoffs } = projected([])
    expect(orderCrew(handoffs, new Set()).map((h) => h.childSessionId)).toEqual(['b'])
  })
})

describe('backgroundChildrenByMother — filhas vivas sem aba, por mãe', () => {
  beforeEach(() => {
    testDb = new Database(':memory:')
    testDb.pragma('foreign_keys = ON')
    harness.applyAllMigrations(testDb)
    harness.seedRepos(testDb)
    harness.seedSession(testDb, 'm')
    transcriptPath = null
  })
  afterEach(() => testDb.close())

  // A cadeia que a barra roda, com cada elo do produtor real: handoffs do store,
  // vínculo mãe→filha do readHierarchyLinks, vivas no shape de toLiveInfo.
  function scene(opts: { openTabs?: string[]; barIds?: string[] } = {}) {
    const handoffs = store.list()
    const rows = testDb
      .prepare('SELECT id, cc_session_id, started_at FROM sessions ORDER BY rowid')
      .all() as Array<{ id: string; cc_session_id: string; started_at: number }>
    const sessions = rows.map((r) => harness.toLiveInfo(testDb, liveOf(r.id, 'working', null)))
    const panes = sessions
      .filter((s) => opts.openTabs?.includes(s.id))
      .map((s) => ({ session: { id: s.id, ccSessionId: s.ccSessionId } }))
    const visible = visibleLiveSessions(sessions, panes as never, handoffs)
    const motherOfChild = motherOfChildMap(
      [...readHierarchyLinks(testDb, rows, new Map())].map(([sessionId, link]) => ({
        sessionId,
        hierarchyMotherId: link.motherSessionId,
      })),
    )
    const groups = backgroundChildrenByMother(
      crewOnlySessions(sessions, visible),
      motherOfChild,
      new Set(opts.barIds ?? visible.map((s) => s.id)),
    )
    return { groups, crewOnly: crewOnlyCount(sessions, visible) }
  }
  const ids = (list: LiveSessionInfo[] | undefined) => (list ?? []).map((s) => s.id)

  it('filha ativa sem aba cai no grupo da mãe; o N é o mesmo do "N na equipe"', () => {
    child('r1', 'a')
    child('r2', 'b')
    const { groups, crewOnly } = scene()
    expect(ids(groups.byMother.get('m'))).toEqual(['a', 'b'])
    expect(groups.orphans).toEqual([])
    expect(crewOnly).toBe(2)
  })

  it('com a aba aberta ela sai do grupo', () => {
    child('r1', 'a')
    child('r2', 'b')
    const { groups, crewOnly } = scene({ openTabs: ['a'] })
    expect(ids(groups.byMother.get('m'))).toEqual(['b'])
    expect(crewOnly).toBe(1)
  })

  it('dispensada e concluída não entram', () => {
    store.dismiss(child('r1', 'a').id)
    store.report(child('r2', 'b').id, 'ok')
    const { groups, crewOnly } = scene()
    expect(groups.byMother.size).toBe(0)
    expect(groups.orphans).toEqual([])
    expect(crewOnly).toBe(0)
  })

  it('mãe fora da barra: as filhas viram órfãs, sem sumir', () => {
    child('r1', 'a')
    const { groups } = scene({ barIds: [] })
    expect(groups.byMother.size).toBe(0)
    expect(ids(groups.orphans)).toEqual(['a'])
  })
})

// Antes de "Arquivar card" dava pra dispensar com a filha viva. O que mudou foi o
// botão: dismissed_at significa o mesmo, e quem já estava dispensado segue igual.
describe('card dispensado com a filha viva (antes de "Arquivar card")', () => {
  beforeEach(() => {
    testDb = new Database(':memory:')
    testDb.pragma('foreign_keys = ON')
    harness.applyAllMigrations(testDb)
    harness.seedRepos(testDb)
    harness.seedSession(testDb, 'm')
    transcriptPath = null
  })
  afterEach(() => testDb.close())

  it('segue fora do dock, com a sessão nas superfícies comuns e o vínculo intacto', () => {
    const dismissed = child('r1', 'a')
    const kept = child('r2', 'b')
    store.dismiss(dismissed.id)

    const handoffs = store.list()
    const sessions = ['a', 'b'].map((id) => harness.toLiveInfo(testDb, liveOf(id, 'working', null)))

    expect(dockCrew(handoffs).map((h) => h.id)).toEqual([kept.id])
    expect(hiddenCrewSessionIds(handoffs, sessions, new Set())).toEqual(new Set(['b']))
    expect(handoffs.find((h) => h.id === dismissed.id)?.childSessionId).toBe('a')
  })
})

// Dormindo = handoff done cuja sessão saiu pela hibernação. O estado sai do
// produtor: o store relê a marca que o hibernador grava (markHibernated).
describe('filha concluída dormindo', () => {
  beforeEach(() => {
    testDb = new Database(':memory:')
    testDb.pragma('foreign_keys = ON')
    harness.applyAllMigrations(testDb)
    harness.seedRepos(testDb)
    harness.seedSession(testDb, 'm')
    transcriptPath = null
  })
  afterEach(() => testDb.close())

  function doneChild(repo: string, sid: string) {
    return store.report(child(repo, sid).id, 'entregue')
  }
  const ccOf = (sid: string) =>
    (testDb.prepare('SELECT cc_session_id FROM sessions WHERE id = ?').get(sid) as {
      cc_session_id: string
    }).cc_session_id

  it('concluída acordada segue fora do dock', () => {
    const done = doneChild('r1', 'a')
    expect(done.childAsleep).toBe(false)
    expect(dockCrew(store.list())).toEqual([])
  })

  it('hibernada entra no dock, ainda vinculada e ainda done', () => {
    const done = doneChild('r1', 'a')
    markHibernated(testDb, 'a')

    const [asleep] = dockCrew(store.list())
    expect(asleep).toMatchObject({
      id: done.id,
      status: 'done',
      childSessionId: 'a',
      childAsleep: true,
    })
  })

  it('arquivada sai do dock sem perder o vínculo', () => {
    const done = doneChild('r1', 'a')
    markHibernated(testDb, 'a')
    store.dismiss(done.id)

    expect(dockCrew(store.list())).toEqual([])
    expect(store.get(done.id)).toMatchObject({ childSessionId: 'a', childAsleep: true })
  })

  it('acordada (a conversa voltou a ter PTY) sai do dock', () => {
    doneChild('r1', 'a')
    markHibernated(testDb, 'a')
    clearConversationHibernated(testDb, ccOf('a'))

    expect(dockCrew(store.list())).toEqual([])
  })

  it('a marca de hibernação não faz dormir quem não concluiu', () => {
    const running = child('r1', 'a')
    markHibernated(testDb, 'a')

    expect(store.get(running.id)?.childAsleep).toBe(false)
    expect(dockCrew(store.list()).map((h) => h.id)).toEqual([running.id])
  })

  it('dormindo fica no dock sem contar como atenção', () => {
    const done = doneChild('r1', 'a')
    const working = child('r2', 'b')
    markHibernated(testDb, 'a')

    const { handoffs, attention } = projected([liveOf('b', 'working', null)])
    expect(crewAttentionCount(attention, handoffs)).toBe(0)
    const ordered = orderCrew(handoffs, attentionHandoffIds(humanQueue(attention)))
    expect(new Set(ordered.map((h) => h.id))).toEqual(new Set([working.id, done.id]))
  })
})

describe('crewTerminalTarget', () => {
  const pane = (ccSessionId: string | null, id = 'pane-session') => ({
    session: { id, ccSessionId },
  })

  it('sem aba aberta o terminal abre na modal, venha do dock ou do mapa', () => {
    expect(crewTerminalTarget(live({ ccSessionId: 'cc1' }), [], 'dock')).toBe('modal')
    expect(crewTerminalTarget(live({ ccSessionId: 'cc1' }), [pane('cc9')], 'dock')).toBe('modal')
  })

  // Pelo mapa a modal assume a PTY (a aba cede via terminal-lease).
  it('pelo mapa, com aba aberta, ainda abre na modal', () => {
    expect(crewTerminalTarget(live({ ccSessionId: 'cc1' }), [pane('cc1')], 'map')).toBe('modal')
  })

  // Pelo dock a aba pode estar visível ao lado: esvaziá-la seria regressão.
  it('pelo dock, com aba aberta pra esta filha, o alvo é a aba', () => {
    expect(crewTerminalTarget(live({ ccSessionId: 'cc1' }), [pane('cc1')], 'dock')).toBe('pane')
  })

  // Shape real do Codex: pane com ccSessionId null, item da lista viva com
  // ccSessionId = sessions.id (live-session-pty.ts).
  it('Codex com aba aberta: casa pelo sessions.id', () => {
    const codex = live({ id: 'sx', ccSessionId: 'sx', provider: 'codex' })
    expect(crewTerminalTarget(codex, [pane(null, 'sx')], 'dock')).toBe('pane')
  })

  it('sem sessão viva não há PTY a que anexar', () => {
    expect(crewTerminalTarget(null, [], 'map')).toBe('none')
    expect(crewTerminalTarget(undefined, [pane('cc1')], 'dock')).toBe('none')
  })
})

describe('paneShowsLive / hiddenCrewSessionIds — Codex', () => {
  it('filha Codex com aba aberta não some da barra', () => {
    const handoffs = [hf({ id: 'h', status: 'running', childSessionId: 'sx' })]
    const sessions = [live({ id: 'sx', ccSessionId: 'sx', provider: 'codex' })]
    const open = openPaneKeys([{ session: { id: 'sx', ccSessionId: null } }])
    expect(hiddenCrewSessionIds(handoffs, sessions, open)).toEqual(new Set())
    expect(paneShowsLive({ session: { id: 'sx', ccSessionId: null } }, sessions[0])).toBe(true)
  })
})

describe('resolveCrewFocus', () => {
  it('lista vazia → null (o dock nem monta)', () => {
    expect(resolveCrewFocus([], 'a')).toBeNull()
    expect(resolveCrewFocus([], null)).toBeNull()
  })

  it('sem foco atual → primeiro card', () => {
    expect(resolveCrewFocus(['a', 'b'], null)).toBe('a')
  })

  it('mantém o foco quando o card sobrevive à mudança da lista', () => {
    expect(resolveCrewFocus(['a', 'b', 'c'], 'c')).toBe('c')
  })

  it('card sumiu (filha encerrou) → cai no primeiro', () => {
    expect(resolveCrewFocus(['a', 'b'], 'z')).toBe('a')
  })

  it('reordenação por atenção não move o foco', () => {
    expect(resolveCrewFocus(['b', 'a'], 'a')).toBe('a')
  })
})

describe('stepCrewFocus', () => {
  it('lista vazia → null', () => {
    expect(stepCrewFocus([], 'a', 1)).toBeNull()
  })

  it('anda pra frente e pra trás', () => {
    expect(stepCrewFocus(['a', 'b', 'c'], 'a', 1)).toBe('b')
    expect(stepCrewFocus(['a', 'b', 'c'], 'c', -1)).toBe('b')
  })

  it('clampa nas pontas em vez de dar wrap', () => {
    expect(stepCrewFocus(['a', 'b'], 'b', 1)).toBe('b')
    expect(stepCrewFocus(['a', 'b'], 'a', -1)).toBe('a')
  })

  it('sem foco: ↓ entra pelo topo, ↑ entra pelo fim', () => {
    expect(stepCrewFocus(['a', 'b', 'c'], null, 1)).toBe('a')
    expect(stepCrewFocus(['a', 'b', 'c'], null, -1)).toBe('c')
  })

  it('foco em card que já saiu da lista entra pela ponta da direção', () => {
    expect(stepCrewFocus(['a', 'b'], 'z', 1)).toBe('a')
    expect(stepCrewFocus(['a', 'b'], 'z', -1)).toBe('b')
  })
})

// Dispensar pelo teclado (Delete/Backspace no dock) some com o card sob o
// cursor — e o cursor tem que pousar em algum lugar previsível, senão a
// dispensa em sequência vira uma caça ao foco.
describe('crewFocusAfterDismiss', () => {
  it('desce pro próximo card', () => {
    expect(crewFocusAfterDismiss(['a', 'b', 'c'], 'a')).toBe('b')
    expect(crewFocusAfterDismiss(['a', 'b', 'c'], 'b')).toBe('c')
  })

  it('no ÚLTIMO card sobe pro anterior (descer clamparia no que está saindo)', () => {
    expect(crewFocusAfterDismiss(['a', 'b', 'c'], 'c')).toBe('b')
    expect(crewFocusAfterDismiss(['a', 'b'], 'b')).toBe('a')
  })

  it('card único → null (a lista esvazia e o dock desmonta)', () => {
    expect(crewFocusAfterDismiss(['a'], 'a')).toBeNull()
  })

  it('lista vazia → null', () => {
    expect(crewFocusAfterDismiss([], 'a')).toBeNull()
  })

  it('id fora da lista cai no primeiro (o cursor não fica órfão)', () => {
    expect(crewFocusAfterDismiss(['a', 'b'], 'z')).toBe('a')
  })
})

describe('childrenMissedToast', () => {
  it('nomeia as filhas que não receberam a nota e o endereço novo', () => {
    const t = childrenMissedToast({
      alias: 'bruno-mc',
      previousAlias: 'ana-mc',
      missed: [
        { handoffId: 'h1', childAlias: 'mauricio-mapa', reason: 'inject-refused' },
        { handoffId: 'h2', childAlias: null, reason: 'child-not-running' },
      ],
    })
    expect(t.title).toBe('2 filhas não receberam a nota')
    expect(t.body).toContain('Maurício (mapa)')
    expect(t.body).toContain('handoff h2')
    expect(t.body).toContain('"bruno-mc"')
    expect(t.body).toContain('"ana-mc"')
  })

  it('uma filha: singular', () => {
    const t = childrenMissedToast({
      alias: 'bruno-mc',
      previousAlias: null,
      missed: [{ handoffId: 'h1', childAlias: 'otavio-modal', reason: 'inject-refused' }],
    })
    expect(t.title).toBe('1 filha não recebeu a nota')
  })
})

describe('crewEntryFocus — Ctrl+Shift+J pousa em quem precisa de você', () => {
  it('cursor lembrado numa filha pronta cede à que espera', () => {
    expect(crewEntryFocus(['wait', 'ready'], new Set(['wait']), 'ready')).toBe('wait')
  })
  it('cursor já numa filha que espera fica onde está', () => {
    expect(crewEntryFocus(['w1', 'w2', 'r'], new Set(['w1', 'w2']), 'w2')).toBe('w2')
  })
  it('sem ninguém esperando, mantém o cursor (ou cai no primeiro)', () => {
    expect(crewEntryFocus(['a', 'b'], new Set(), 'b')).toBe('b')
    expect(crewEntryFocus(['a', 'b'], new Set(), null)).toBe('a')
    expect(crewEntryFocus([], new Set(), null)).toBeNull()
  })
})
