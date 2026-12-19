import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { Section } from './Section'

it('shows a summary only while collapsed and announces the expanded state', () => {
  render(<Section title="Exportar" summary="800 × 600" defaultOpen={false}>PNG</Section>)
  const toggle = screen.getByRole('button', { expanded: false })
  expect(toggle).toHaveTextContent('800 × 600')
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(toggle).not.toHaveTextContent('800 × 600')
  expect(screen.getByText('PNG')).toBeVisible()
})
