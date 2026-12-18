import type { Element, ElementContent, Root } from 'hast'
import { toText } from 'hast-util-to-text'
import { common, createLowlight } from 'lowlight'
import { visit } from 'unist-util-visit'
import type { VFile } from 'vfile'

// Mesmo transform do rehype-highlight 7.0.2 com opções default, mas com UMA
// instância do highlight.js por módulo: o original chama createLowlight(common)
// no attacher, e o react-markdown monta um processor por bolha, então cada bolha
// registrava (e recompilava) as 37 gramáticas, mesmo sem bloco de código.
let lowlight: ReturnType<typeof createLowlight> | undefined

export default function rehypeHighlightShared() {
  return function (tree: Root, file: VFile): undefined {
    visit(tree, 'element', function (node, _, parent) {
      if (
        node.tagName !== 'code' ||
        !parent ||
        parent.type !== 'element' ||
        parent.tagName !== 'pre'
      ) {
        return
      }

      const lang = language(node)
      // Sem detect nem plainText, só bloco com linguagem explícita é realçado.
      if (!lang) return

      if (!Array.isArray(node.properties.className)) {
        node.properties.className = []
      }

      if (!node.properties.className.includes('hljs')) {
        node.properties.className.unshift('hljs')
      }

      const text = toText(node, { whitespace: 'pre' })
      lowlight ??= createLowlight(common)
      let result: Root

      try {
        result = lowlight.highlight(lang, text, { prefix: undefined })
      } catch (error) {
        const cause = error as Error

        if (/Unknown language/.test(cause.message)) {
          file.message('Cannot highlight as `' + lang + '`, it’s not registered', {
            ancestors: [parent, node],
            cause,
            place: node.position,
            ruleId: 'missing-language',
            source: 'rehype-highlight',
          })
          return
        }

        throw cause
      }

      if (result.children.length > 0) {
        node.children = result.children as ElementContent[]
      }
    })
  }
}

function language(node: Element): false | string | undefined {
  const list = node.properties.className
  let index = -1

  if (!Array.isArray(list)) {
    return
  }

  let name: string | undefined

  while (++index < list.length) {
    const value = String(list[index])

    if (value === 'no-highlight' || value === 'nohighlight') {
      return false
    }

    if (!name && value.slice(0, 5) === 'lang-') {
      name = value.slice(5)
    }

    if (!name && value.slice(0, 9) === 'language-') {
      name = value.slice(9)
    }
  }

  return name
}
