import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ChatQuestion } from '../../../../shared/types/chat'
import { parseTuiMenu } from '../../../../shared/tui/tui-menu-parser'

// O MarkdownViewer e o fallback do chat importam o preload; aqui ele é inerte.
vi.mock('@/lib/ipc', () => {
  const inert = new Proxy({}, { get: () => () => Promise.resolve(null) })
  return new Proxy({}, { get: () => inert })
})
import { DECISION_ACTIONS_FIT } from './DecisionCard'
import { PermissionCard } from './PermissionCard'
import { PlanCard } from './PlanCard'
import { planChoices } from './plan-choices'
import { QuestionCard } from './QuestionCard'

// Os cards de decisão não podem depender de um anel herdado de quem os hospeda
// (a Room tinha um, ROOM_FOCUS): cada controle focável traz o seu. Vale o
// utilitário focus-ring ou o primitivo Button (.pw-btn tem :focus-visible próprio).
const FOCUSABLE = 'button, input, textarea, select, a[href], [tabindex]'

function withoutRing(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)]
    .filter((el) => !el.classList.contains('focus-ring') && !el.classList.contains('pw-btn'))
    .map((el) => el.outerHTML.slice(0, 120))
}

// Num pane estreito (3 panes numa janela de 900px) os botões de ação passavam da
// borda do card: o Button primitivo não encolhe nem quebra linha (pw-btn-intrinsic).
// O DecisionCard limita todo .pw-btn à largura dele; um invólucro shrink-0 entre os
// dois mede o conteúdo sem quebra e escapa desse limite.
function actionsThatCanOverflow(root: HTMLElement): string[] {
  const fit = DECISION_ACTIONS_FIT.split(' ')
  return [...root.querySelectorAll<HTMLElement>('.pw-btn')]
    .filter((btn) => {
      for (let el = btn.parentElement; el; el = el.parentElement) {
        if (fit.every((c) => el.classList.contains(c))) return false
        if (el.classList.contains('shrink-0')) return true
      }
      return true
    })
    .map((btn) => btn.textContent ?? '')
}

// O mesmo pane estreito pegou o QuestionCard fora dos .pw-btn: setas das abas,
// "(múltipla)" e "Marcar" são shrink-0 em fileiras sem quebra, e o texto das opções
// encolhia (min-w-0) sem poder quebrar a palavra. Quem não encolhe precisa de uma
// fileira que quebra; quem encolhe precisa poder quebrar.
function rowsThatCanOverflow(root: HTMLElement): string[] {
  const stuck = [...root.querySelectorAll<HTMLElement>('.shrink-0')]
    .filter((el) => el.tagName !== 'svg' && el.textContent?.trim() !== '' || el.tagName === 'BUTTON')
    .filter((el) => {
      const row = el.parentElement
      return (
        row != null &&
        row.classList.contains('flex') &&
        !row.classList.contains('flex-col') &&
        !row.classList.contains('flex-wrap')
      )
    })
    .map((el) => `shrink-0 sem quebra: ${el.getAttribute('aria-label') ?? el.textContent?.trim()}`)
  const unbreakable = [...root.querySelectorAll<HTMLElement>('.min-w-0')]
    .filter((el) => el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')
    // truncate corta com reticências e flex-wrap quebra os filhos: nenhum vaza.
    .filter((el) => !['truncate', 'flex-wrap', 'break-all'].some((c) => el.classList.contains(c)))
    .filter((el) => !el.closest('.break-words, [class*="[overflow-wrap:break-word]"]'))
    .map((el) => `encolhe sem quebrar: ${el.textContent?.trim().slice(0, 24)}`)
  return [...stuck, ...unbreakable]
}

function menuOf(name: string) {
  const text = readFileSync(
    join(__dirname, '../../../../shared/tui/__fixtures__', `claude-2.1.316-${name}.txt`),
    'utf8',
  )
  return parseTuiMenu(text)!
}

describe('anel de foco próprio nos cards de decisão', () => {
  it('PermissionCard: raiz, ações e links secundários, inclusive a confirmação do modo automático', () => {
    render(<PermissionCard menu={menuOf('permission-bash-curl')} onDecide={() => {}} />)
    const card = screen.getByTestId('permission-card')
    expect(card).toHaveClass('focus-ring')
    fireEvent.click(screen.getByTestId('permission-auto-mode'))
    expect(screen.getByTestId('permission-auto-mode-confirm')).toBeInTheDocument()
    expect(card.querySelectorAll(FOCUSABLE).length).toBeGreaterThan(3)
    expect(withoutRing(card)).toEqual([])
  })

  it('PlanCard: escolhas, descarte e o campo de mudanças', () => {
    const menu =
      parseTuiMenu(` Claude has written up a plan and is ready to execute. Would you like to proceed?
 ❯ 1. Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session
   2. Yes, manually approve edits
   3. Tell Claude what to change
      shift+tab to approve with this feedback
`)!
    const { container } = render(
      <PlanCard plan="# plano" onDecide={() => {}} choices={planChoices(menu)} canFeedback />,
    )
    expect(screen.getByTestId('plan-feedback')).toHaveClass('focus-ring')
    expect(withoutRing(container)).toEqual([])
  })

  it('QuestionCard: opções, "Outra", abas e "Conversar sobre isso"', () => {
    const questions: ChatQuestion[] = [
      {
        question: 'Qual caminho?',
        header: 'Caminho',
        multiSelect: false,
        options: [
          { label: 'A', description: 'primeiro' },
          { label: 'B', description: 'segundo' },
          { label: 'Outra', description: '', sentinel: 'other' },
        ],
      },
    ]
    const { container } = render(
      <QuestionCard
        questions={questions}
        onRespond={() => {}}
        onOtherSubmit={() => {}}
        onChat={() => {}}
        tabs={[
          { label: 'Caminho', done: false },
          { label: 'Prazo', done: false },
        ]}
        onTabNav={() => {}}
      />,
    )
    expect(container.querySelectorAll(FOCUSABLE).length).toBeGreaterThan(4)
    expect(withoutRing(container)).toEqual([])
  })
})

describe('ações dos cards de decisão cabem no card estreito', () => {
  it('PermissionCard: ações, confirmação do modo automático e "Negar e enviar"', () => {
    render(<PermissionCard menu={menuOf('permission-bash-curl')} onDecide={() => {}} />)
    const card = screen.getByTestId('permission-card')
    fireEvent.click(screen.getByTestId('permission-auto-mode'))
    expect(card.querySelectorAll('.pw-btn').length).toBeGreaterThan(4)
    expect(actionsThatCanOverflow(card)).toEqual([])
    expect(rowsThatCanOverflow(card)).toEqual([])
  })

  it('PlanCard e QuestionCard', () => {
    const menu =
      parseTuiMenu(` Claude has written up a plan and is ready to execute. Would you like to proceed?
 ❯ 1. Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session
   2. Yes, manually approve edits
   3. Tell Claude what to change
`)!
    const plan = render(<PlanCard plan="# plano" onDecide={() => {}} choices={planChoices(menu)} />)
    expect(plan.container.querySelectorAll('.pw-btn').length).toBeGreaterThan(1)
    expect(actionsThatCanOverflow(plan.container)).toEqual([])
    expect(rowsThatCanOverflow(plan.container)).toEqual([])
    plan.unmount()

    const question = render(
      <QuestionCard
        questions={[
          {
            question: 'Quais?',
            header: 'Quais',
            multiSelect: true,
            options: [
              { label: 'A', description: '' },
              { label: 'B', description: '' },
            ],
          },
        ]}
        onRespond={() => {}}
        onChat={() => {}}
      />,
    )
    expect(question.container.querySelectorAll('.pw-btn').length).toBeGreaterThan(0)
    expect(actionsThatCanOverflow(question.container)).toEqual([])
  })

  it('QuestionCard: abas, "(múltipla)", opções e "Marcar" quebram em vez de vazar', () => {
    const { container } = render(
      <QuestionCard
        questions={[
          {
            question: 'Quais são as suas cores favoritas?',
            header: 'Cores',
            multiSelect: true,
            options: [
              { label: 'Vermelho', description: 'Tons de vermelho' },
              { label: 'Outra', description: '', sentinel: 'other' },
            ],
          },
        ]}
        onRespond={() => {}}
        onOtherSubmit={() => {}}
        onChat={() => {}}
        tabs={[
          { label: 'Cores', done: false },
          { label: 'Submit', done: false },
        ]}
        onTabNav={() => {}}
      />,
    )
    expect(container.querySelector('[aria-label="Próxima aba"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="question-other-input"]')).not.toBeNull()
    expect(rowsThatCanOverflow(container)).toEqual([])
  })
})

// A 900px o plano aberto (código inline longo) e a pergunta respondida passavam da
// borda do pane: o card crescia até o min-content do token mais longo. A moldura
// comum segura a largura e deixa o texto quebrar.
describe('cards de decisão não crescem além do pane', () => {
  // Prosa quebra por palavra e hifeniza; anywhere (que partia "Pergunta" em
  // "Pergu nta") fica só para código e URL, no chat.css.
  const FRAME = ['min-w-0', 'max-w-full', '[overflow-wrap:break-word]', 'hyphens-auto', '@container/decision']
  const frameOf = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-decision-card]')
  const LONG = 'Injetar `calcularJurosComMultaProporcional(fatura, hoje)` em `faturas/atraso.ts`'
  const QUESTION = {
    question: 'Quais?',
    header: 'Quais',
    multiSelect: false,
    options: [{ label: 'calcularJurosComMultaProporcional', description: '' }],
  }

  it('plano aberto, pergunta respondida e pergunta pendente', () => {
    const menu =
      parseTuiMenu(` Claude has written up a plan and is ready to execute. Would you like to proceed?
 ❯ 1. Yes, manually approve edits
   2. Tell Claude what to change
`)!
    const plan = render(<PlanCard plan={`1. ${LONG}`} onDecide={() => {}} choices={planChoices(menu)} />)
    expect(plan.container.textContent).toContain('calcularJurosComMultaProporcional')
    expect([...frameOf(plan.container)!.classList]).toEqual(expect.arrayContaining(FRAME))
    plan.unmount()

    const answered = render(
      <QuestionCard questions={[QUESTION]} answers={{ 'Quais?': 'calcularJurosComMultaProporcional' }} />,
    )
    expect(answered.container.textContent).toContain('Pergunta respondida')
    expect([...frameOf(answered.container)!.classList]).toEqual(expect.arrayContaining(FRAME))
    answered.unmount()

    const pending = render(<QuestionCard questions={[QUESTION]} onRespond={() => {}} />)
    expect(frameOf(pending.container)!.dataset.pending).toBe('true')
    expect([...frameOf(pending.container)!.classList]).toEqual(expect.arrayContaining(FRAME))
    expect(pending.container.querySelector('[class*="anywhere"]')).toBeNull()
  })

  it('a aba "Submit" da CLI aparece como "Enviar"', () => {
    render(
      <QuestionCard
        questions={[{ ...QUESTION, multiSelect: true }]}
        onRespond={() => {}}
        tabs={[
          { label: 'Quais', done: true },
          { label: 'Submit', done: false },
        ]}
        onTabNav={() => {}}
      />,
    )
    expect(screen.getByText('Enviar')).toBeInTheDocument()
    expect(screen.queryByText('Submit')).toBeNull()
  })
})
