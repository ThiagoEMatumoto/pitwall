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
