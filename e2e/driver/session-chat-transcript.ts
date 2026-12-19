import type { RawLine } from '../../electron/main/services/chat-transcript'

// Transcript 100% fictício para as capturas da visão Chat (wave2-session-chat):
// uma conversa com prosa longa, uma ferramenta isolada, um grupo de 3, um plano
// aprovado e uma pergunta respondida. Tipado como RawLine (o shape que o parser
// real lê, electron/main/services/chat-transcript.ts:22), então um campo que o
// parser não declara não compila. Campos escritos e quem os lê:
// - type (:529), message.content (:531), message.id (:584), message.model (:588);
// - uuid/parentUuid (:389, :666): cadeia linear, um prompt por pai, sem rewind;
// - blocos text (:597), tool_use id/name/input (:606-623), tool_result
//   tool_use_id/content/is_error (:540-566);
// - toolUseResult.plan do ExitPlanMode (approvedPlan, :130) e .answers do
//   AskUserQuestion (parseAnswers, :137).
// Os inputs das ferramentas seguem o que tool-view.ts lê (file_path, command,
// description, old_string/new_string) e parseQuestions/parsePlan (:73, :99).

export const SESSION_CHAT_MARKER = 'Plano de testes para o cálculo de juros'
export const SESSION_CHAT_PROMPT =
  'Revisa o módulo de faturas e propõe como deixar o cálculo de juros testável.'
export const SESSION_CHAT_MODEL = 'claude-e2e'

export const SESSION_CHAT_TOOL_IDS = {
  readIsolated: 'toolu_demo_read_1',
  bash: 'toolu_demo_bash_1',
  readTest: 'toolu_demo_read_2',
  edit: 'toolu_demo_edit_1',
  plan: 'toolu_demo_plan_1',
  ask: 'toolu_demo_ask_1',
} as const

const FILE = '/srv/demo/faturas/src/juros.ts'
const TEST_FILE = '/srv/demo/faturas/src/juros.test.ts'

const PROSE = `# ${SESSION_CHAT_MARKER}

Li o módulo \`faturas/juros.ts\` e o problema é que o cálculo depende do relógio do sistema: \`calcularJuros()\` chama \`Date.now()\` direto, então nenhum teste consegue fixar o dia do vencimento.

## O que muda

A proposta é injetar a data de referência e separar o arredondamento do cálculo, sem mudar o resultado para quem já chama a função hoje.

- Receber \`hoje\` como parâmetro opcional, com \`new Date()\` como padrão.
- Extrair \`arredondar(valor, casas)\` para um helper puro.
- Cobrir três casos de borda: vencimento hoje, 1 dia de atraso e 30 dias de atraso.

## Como fica a assinatura

\`\`\`ts
export function calcularJuros(fatura: Fatura, hoje: Date = new Date()): number {
  const dias = diasEmAtraso(fatura.vencimento, hoje)
  return arredondar(fatura.valor * TAXA_DIARIA * dias, 2)
}
\`\`\`

Nada muda para quem chama sem o segundo argumento. O próximo passo é ler o arquivo atual e rodar a suíte para ter a linha de base.`

const PLAN = `## Testes do cálculo de juros

1. Injetar \`hoje\` em \`calcularJuros\`, com \`new Date()\` como padrão.
2. Extrair \`arredondar\` para \`faturas/arredondar.ts\`.
3. Escrever os três casos de borda em \`juros.test.ts\` com datas fixas.
4. Rodar \`npm test -- faturas\` e conferir que nada mais mudou.`

const QUESTION = 'Como arredondar os centavos dos juros?'
const ANSWER = 'Bancário (meio para o par)'

const FINAL = `Pronto. Os três casos novos passam e a suíte antiga continua verde.

- \`calcularJuros\` recebe \`hoje\` e não lê mais o relógio.
- O arredondamento bancário ficou em \`arredondar.ts\`, com teste próprio.

Se quiser, o próximo passo é aplicar o mesmo padrão às multas.`

type Content = NonNullable<NonNullable<RawLine['message']>['content']>

// Linhas na ordem do arquivo, já encadeadas por uuid/parentUuid.
export function buildSessionChatLines(): RawLine[] {
  const lines: RawLine[] = []
  let parent: string | null = null
  let n = 0
  const add = (type: 'user' | 'assistant', content: Content, extra: Partial<RawLine> = {}) => {
    n += 1
    const uuid = `demo-${type}-${n}`
    const line: RawLine = {
      type,
      uuid,
      parentUuid: parent,
      message:
        type === 'assistant'
          ? { id: `msg_demo_${n}`, model: SESSION_CHAT_MODEL, content }
          : { content },
      ...extra,
    }
    lines.push(line)
    parent = uuid
  }
  const tool = (id: string, name: string, input: unknown) =>
    add('assistant', [{ type: 'tool_use', id, name, input }])
  const result = (id: string, content: string, toolUseResult?: unknown) =>
    add(
      'user',
      [{ type: 'tool_result', tool_use_id: id, content, is_error: false }],
      toolUseResult === undefined ? {} : { toolUseResult },
    )

  add('user', SESSION_CHAT_PROMPT)
  add('assistant', [{ type: 'text', text: PROSE }])

  // Ferramenta isolada: o texto seguinte fecha o grupo (chat-rows.ts).
  tool(SESSION_CHAT_TOOL_IDS.readIsolated, 'Read', { file_path: FILE })
  result(
    SESSION_CHAT_TOOL_IDS.readIsolated,
    'export function calcularJuros(fatura: Fatura): number {\n  const dias = diasEmAtraso(fatura.vencimento, new Date(Date.now()))\n  return Math.round(fatura.valor * TAXA_DIARIA * dias * 100) / 100\n}',
  )
  add('assistant', [
    {
      type: 'text',
      text: 'A suíte atual passa, mas não cobre atraso. Vou rodar os testes, ler o arquivo de teste e aplicar a mudança na assinatura.',
    },
  ])

  // Grupo de 3 chamadas seguidas (Bash, Read, Edit).
  tool(SESSION_CHAT_TOOL_IDS.bash, 'Bash', {
    command: 'npm test -- faturas/juros',
    description: 'Roda os testes do módulo de juros',
  })
  result(SESSION_CHAT_TOOL_IDS.bash, 'PASS faturas/src/juros.test.ts\n  3 passed, 3 total')
  tool(SESSION_CHAT_TOOL_IDS.readTest, 'Read', { file_path: TEST_FILE })
  result(
    SESSION_CHAT_TOOL_IDS.readTest,
    "describe('calcularJuros', () => {\n  it('sem atraso não cobra juros', () => {\n    expect(calcularJuros(faturaEmDia)).toBe(0)\n  })\n})",
  )
  tool(SESSION_CHAT_TOOL_IDS.edit, 'Edit', {
    file_path: FILE,
    old_string: 'export function calcularJuros(fatura: Fatura): number {',
    new_string: 'export function calcularJuros(fatura: Fatura, hoje: Date = new Date()): number {',
  })
  result(SESSION_CHAT_TOOL_IDS.edit, `The file ${FILE} has been updated.`)

  // Plano já aprovado: ExitPlanMode + tool_result com o texto canônico.
  add('assistant', [
    {
      type: 'text',
      text: 'Antes de escrever os testes novos, deixo o plano para você aprovar.',
    },
  ])
  tool(SESSION_CHAT_TOOL_IDS.plan, 'ExitPlanMode', { plan: PLAN })
  result(SESSION_CHAT_TOOL_IDS.plan, 'User has approved your plan. You can now start coding.', {
    plan: PLAN,
  })

  // Pergunta já respondida: AskUserQuestion + answers no toolUseResult.
  tool(SESSION_CHAT_TOOL_IDS.ask, 'AskUserQuestion', {
    questions: [
      {
        question: QUESTION,
        header: 'Arredondamento',
        multiSelect: false,
        options: [
          { label: ANSWER, description: 'Empate vai para o centavo par; é o que o banco usa.' },
          { label: 'Comercial (meio para cima)', description: 'Empate sempre sobe um centavo.' },
        ],
      },
    ],
  })
  result(
    SESSION_CHAT_TOOL_IDS.ask,
    `User has answered your questions: "${QUESTION}"="${ANSWER}". You can now continue with the user's answers in mind.`,
    { answers: { [QUESTION]: ANSWER } },
  )

  add('assistant', [{ type: 'text', text: FINAL }])
  return lines
}

// O arquivo JSONL, uma linha por objeto e quebra de linha no fim (como a CLI grava).
export function sessionChatJsonl(): string {
  return (
    buildSessionChatLines()
      .map((l) => JSON.stringify(l))
      .join('\n') + '\n'
  )
}

const RULE_LINE = /^─{3,}$/

// Menor largura em que a tela da pergunta cabe inteira (coberta no teste do driver).
export const QUESTION_MIN_COLS = 21

// Largura de uma tela gerada, em colunas (a maior linha).
export function screenWidth(screen: string): number {
  return Math.max(...screen.split('\r\n').map((l) => [...l].length))
}

// Rodapés da pergunta, do mais completo ao mínimo que o parser ainda lê.
const QUESTION_FOOTERS = [
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
  'Enter to select · Esc to cancel',
  'Esc to cancel',
]

// Tela da pergunta para o stub da Room desenhar já na largura do pane (o stub não
// redesenha no SIGWINCH, a CLI real sim). A captura do 2.1.317
// (claude-2.1.317-question-multi-other.txt) tem 120 colunas, com saltos até a coluna
// 108; estreitada no xterm ela quebra e o parser não a reconhece. Daqui sai a mesma
// tela, do primeiro separador para baixo, em `cols`: réguas encurtadas, pergunta e
// descrições quebradas por palavra, opções sem o recuo, barra de abas com um espaço
// nas pontas e o rodapé mais completo que couber. Abaixo de QUESTION_MIN_COLS alguma
// linha não cabe (só "4. [ ] Type something" tem 21): quem chama confere com
// screenWidth. CRLF porque o stub roda em raw.
export function narrowQuestionScreen(captured: string, cols = 36): string {
  const lines = captured.split('\n').map((l) => l.replace(/\s+$/, ''))
  const start = lines.findIndex((l) => RULE_LINE.test(l))
  const out: string[] = []
  for (const l of lines.slice(Math.max(0, start))) {
    const t = l.trim()
    if (RULE_LINE.test(t)) out.push('─'.repeat(cols))
    else if (/to navigate/.test(t))
      out.push(QUESTION_FOOTERS.find((f) => f.length <= cols) ?? QUESTION_FOOTERS[2])
    else if (l.length <= cols) out.push(l)
    else if (t.startsWith('←')) out.push(t.replace(/^←\s+/, '← ').replace(/\s+→$/, ' →'))
    else if (OPTION_LINE.test(t)) out.push(t)
    else if (/^\s/.test(l)) out.push(...wrapWords(t, cols - 5).map((w) => `     ${w}`))
    else out.push(...wrapWords(t, cols))
  }
  while (out.length && out[out.length - 1] === '') out.pop()
  return out.join('\r\n') + '\r\n'
}

const DASHED_LINE = /^╌{3,}$/
const OPTION_LINE = /^(❯\s*)?\d\.\s+(.+)$/
const APPROVAL_SUBTITLE = /^This command requires approval$/

// Quebra por palavra em `cols`; palavra maior que a linha é cortada em pedaços.
function wrapWords(text: string, cols: number): string[] {
  const out: string[] = []
  let cur = ''
  for (const word of text.split(/\s+/)) {
    for (let rest = word; rest !== ''; rest = rest.slice(cols)) {
      const piece = rest.slice(0, cols)
      if (cur === '') cur = piece
      else if (cur.length + 1 + piece.length <= cols) cur += ` ${piece}`
      else {
        out.push(cur)
        cur = piece
      }
    }
  }
  if (cur !== '') out.push(cur)
  return out
}

// Tela de permissão para o stub desenhar já na largura do pane (o stub não redesenha
// no SIGWINCH, a CLI real sim). Uma captura mais larga que o pane quebra no xterm, e a
// leitura do Terminal (uma linha física por vez) perde o comando: a 55 colunas a .ansi
// do 2.1.286 (80 colunas) vira um "/" solto, o comando nas notas e o escopo do
// "Sempre" cortado. Daqui sai a captura do 2.1.316 do primeiro separador para baixo,
// em `cols`: réguas encurtadas, texto quebrado por palavra (a pergunta continua
// contígua, e o parser junta as linhas), só as opções que cabem (renumeradas a partir
// de 1) e sem o rodapé, que quebrado viraria linha estranha depois da última opção.
// Sai a dica "Tip:", que oferece o auto mode que a 50 colunas já não cabe; e o "This
// command requires approval" quando quebraria, porque o "This command" sozinho casa o
// cabeçalho de ferramenta do parser (TOOL_HEADER_RE) e o card mostraria "This".
export function narrowPermissionScreen(captured: string, cols = 12): string {
  const lines = captured.split('\n').map((l) => l.trim())
  const start = lines.findIndex((l) => RULE_LINE.test(l))
  const out: string[] = []
  let next = 1
  let inOptions = false
  for (const l of lines.slice(Math.max(0, start))) {
    const opt = OPTION_LINE.exec(l)
    if (opt) {
      inOptions = true
      const row = `${opt[1] ? '❯ ' : '  '}${next}. ${opt[2]}`
      if (row.length <= cols) {
        out.push(row)
        next++
      }
    } else if (inOptions) continue
    else if (l === '') out.push('')
    else if (RULE_LINE.test(l)) out.push('─'.repeat(cols))
    else if (DASHED_LINE.test(l)) out.push('╌'.repeat(cols))
    else if (/^Tip:/.test(l) || (APPROVAL_SUBTITLE.test(l) && l.length > cols)) continue
    else out.push(...wrapWords(l, cols))
  }
  while (out.length && out[out.length - 1] === '') out.pop()
  return out.join('\r\n') + '\r\n'
}
