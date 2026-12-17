const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',')

// Por atributo e estilo computado, não por offsetParent/getClientRects: o jsdom
// não tem layout e marcaria tudo como escondido.
function isHidden(el: HTMLElement, root: HTMLElement): boolean {
  // visibility é herdada no valor computado e um filho pode voltar a visible,
  // então basta o do próprio elemento; display/hidden/inert valem pela cadeia.
  if (getComputedStyle(el).visibility === 'hidden') return true
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.hasAttribute('hidden') || node.hasAttribute('inert')) return true
    if (getComputedStyle(node).display === 'none') return true
    if (node === root) break
  }
  return false
}

export function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !isHidden(el, root),
  )
}
