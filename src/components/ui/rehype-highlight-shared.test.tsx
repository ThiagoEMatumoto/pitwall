import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Element, Root } from 'hast'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { VFile } from 'vfile'
import { describe, expect, it, vi } from 'vitest'
import rehypeHighlightShared from './rehype-highlight-shared'

const createLowlightSpy = vi.hoisted(() => vi.fn())

// O spy envolve a implementação real: a saída não muda, só conta as instâncias.
vi.mock('lowlight', async (importOriginal) => {
  const actual = await importOriginal<typeof import('lowlight')>()
  createLowlightSpy.mockImplementation(actual.createLowlight)
  return { ...actual, createLowlight: createLowlightSpy }
})

type Plugin = typeof rehypeHighlightShared

const repoFile = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

// Cerca de 4 crases: o código real pode conter ``` sem fechar o bloco.
const fence = (lang: string, body: string) => '````' + lang + '\n' + body + '\n````'

const FIXTURES: Record<string, string> = {
  tsx: fence('tsx', repoFile('src/components/ui/MarkdownViewer.tsx')),
  json: fence('json', repoFile('package.json')),
  js: fence('js', repoFile('scripts/check-electron-install.mjs')),
  css: fence('css', repoFile('src/styles/components.css').split('\n').slice(0, 120).join('\n')),
  diff: fence(
    'diff',
    [
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,3 +1,3 @@',
      " import { x } from './x'",
      '-const y = x(1)',
      '+const y = x(2)',
    ].join('\n'),
  ),
  python: fence(
    'python',
    'import os\n\ndef main(path: str) -> int:\n    """Conta linhas."""\n    with open(path) as f:\n        return sum(1 for _ in f)\n',
  ),
  sql: fence(
    'sql',
    "SELECT id, COUNT(*) AS n\nFROM sessions s\nJOIN panes p ON p.session_id = s.id\nWHERE s.status = 'live'\nGROUP BY id\nORDER BY n DESC;",
  ),
  yaml: fence(
    'yaml',
    'name: release\non:\n  push:\n    tags: ["v*"]\njobs:\n  build:\n    runs-on: ubuntu-latest # comentário\n',
  ),
  bash: fence('bash', 'set -euo pipefail\nfor f in "$@"; do\n  echo "${f%.ts}" | tr a-z A-Z\ndone'),
  unknown: fence('foobarlang', 'frob x := 1 >>= y'),
  noLang: fence('', 'const a = 1\nlet b = "x"'),
  noHighlight: fence('no-highlight', 'const a = 1'),
  empty: '```ts\n```',
  mixed: [
    'Rode `npm test` e depois veja:',
    '',
    '| col | `code` |',
    '| --- | ------ |',
    '| a   | **b**  |',
    '',
    '```ts',
    'export const f = (n: number): string => `v${n}`',
    '```',
    '',
    'Texto entre blocos com `inline()`.',
    '',
    '```python',
    'print("oi")',
    '```',
    '',
    '```',
    'sem linguagem',
    '```',
    '',
    '```json',
    '{"a": [1, true, null]}',
    '```',
  ].join('\n'),
}

const render = (md: string, plugin: Plugin) =>
  renderToStaticMarkup(
    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[plugin]}>
      {md}
    </ReactMarkdown>,
  )

describe('rehypeHighlightShared', () => {
  it('renders HTML identical to rehype-highlight, interleaving languages', () => {
    const names = Object.keys(FIXTURES)
    const order = [...names, ...[...names].reverse(), ...names]
    const expected = new Map(names.map((n) => [n, render(FIXTURES[n], rehypeHighlight)]))

    for (const name of order) {
      expect(render(FIXTURES[name], rehypeHighlightShared), name).toBe(expected.get(name))
    }

    // Evidência de que o realce rodou de fato (paridade entre dois no-ops não prova nada).
    expect(expected.get('tsx')).toContain('class="hljs language-tsx"')
    expect(expected.get('tsx')).toContain('hljs-keyword')
    expect(expected.get('css')).toContain('hljs-selector')
    expect(expected.get('unknown')).not.toContain('hljs-')
    // A cerca vira `language-no-highlight` (não a classe `no-highlight`): os dois
    // plugins tentam realçar e caem em "Unknown language".
    expect(expected.get('noHighlight')).toContain('class="hljs language-no-highlight"')
    expect(expected.get('noHighlight')).not.toContain('hljs-')
  })

  it('matches rehype-highlight on no-highlight/nohighlight/lang- classes', async () => {
    const code = (className: string[]): Element => ({
      type: 'element',
      tagName: 'pre',
      properties: {},
      children: [
        {
          type: 'element',
          tagName: 'code',
          properties: { className },
          children: [{ type: 'text', value: 'const a = 1' }],
        },
      ],
    })
    const tree = (): Root => ({
      type: 'root',
      children: [
        code(['no-highlight']),
        code(['nohighlight']),
        code(['language-ts', 'no-highlight']),
        code(['lang-ts']),
        code(['lang-python', 'language-ts']),
      ],
    })
    const run = async (plugin: Plugin) => {
      const processor = unified().use(plugin)
      return processor.run(tree(), new VFile())
    }

    const original = await run(rehypeHighlight)
    expect(await run(rehypeHighlightShared)).toEqual(original)
    const [noHl, noHl2, mixed, langTs] = original.children as Element[]
    expect(noHl.children[0]).toMatchObject({ properties: { className: ['no-highlight'] } })
    expect(noHl2.children[0]).toMatchObject({ properties: { className: ['nohighlight'] } })
    expect(mixed.children[0]).toMatchObject({
      properties: { className: ['language-ts', 'no-highlight'] },
    })
    expect(JSON.stringify(langTs)).toContain('hljs-keyword')
  })

  it('reports the same message as rehype-highlight for an unknown language', async () => {
    const messages = async (plugin: Plugin) => {
      const processor = unified().use(remarkParse).use(remarkRehype).use(plugin)
      const file = new VFile(FIXTURES.unknown)
      await processor.run(processor.parse(file), file)
      return file.messages.map(({ reason, ruleId, source, place }) => ({
        reason,
        ruleId,
        source,
        place,
      }))
    }

    const original = await messages(rehypeHighlight)
    expect(original).toHaveLength(1)
    expect(original[0].ruleId).toBe('missing-language')
    expect(await messages(rehypeHighlightShared)).toEqual(original)
  })

  describe('lowlight instances', () => {
    const freshPlugin = async () => {
      vi.resetModules()
      createLowlightSpy.mockClear()
      return (await import('./rehype-highlight-shared')).default
    }

    it('creates a single lowlight across many messages', async () => {
      const plugin = await freshPlugin()
      const messages = [
        'oi, tudo certo?',
        FIXTURES.tsx,
        'lista:\n\n- a\n- `b`',
        FIXTURES.python,
        FIXTURES.mixed,
        'sem código aqui',
        FIXTURES.sql,
        FIXTURES.noLang,
        FIXTURES.json,
        FIXTURES.unknown,
      ]
      for (const md of messages) render(md, plugin)

      expect(createLowlightSpy).toHaveBeenCalledTimes(1)
    })

    it('never creates lowlight when no message needs highlighting', async () => {
      const plugin = await freshPlugin()
      const messages = [
        'oi',
        'texto com `inline`',
        '| a | b |\n| - | - |\n| 1 | 2 |',
        FIXTURES.noLang,
        'outro bloco sem linguagem:\n\n```\nls -la\n```',
      ]
      for (const md of messages) render(md, plugin)

      expect(createLowlightSpy).not.toHaveBeenCalled()
    })
  })
})
