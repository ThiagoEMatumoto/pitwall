// Medições do shell da Wave 2 por caixas e cores computadas (não pelo olho):
// sobreposição na toolbar (por texto e por elemento), rolagem horizontal e
// composição da Home, contraste das abas do dockview, a faixa do Pista (só
// cards inteiros, "+N"), a altura do dock quadro a quadro, a forma da sidebar e o
// bloco Modelos das Métricas. Usado por wave2-shell.ts e wave2-design-review.ts.
import type { Page } from 'playwright'

// O tsx compila com keepNames: as funções passadas ao evaluate chamam __name.
// Cada medição garante o shim (um reload o apaga).
const shim = (page: Page) => page.evaluate('globalThis.__name = globalThis.__name || ((f) => f)')

// Sobreposição na toolbar medida por caixas: retângulos VISÍVEIS (recortados pelos
// ancestrais com overflow) de cada texto e svg, cruzados entre os grupos
// (esquerda = histórico + breadcrumb, busca, e cada filho da direita). O texto
// sr-only do breadcrumb (caminho para leitor de tela) não é desenhado: fica fora.
export async function toolbarOverlap(page: Page) {
  await shim(page)
  return page.evaluate(() => {
    type R = { l: number; t: number; r: number; b: number }
    const header = document.querySelector('[data-titlebar]') as HTMLElement | null
    if (!header) return { error: 'sem [data-titlebar]' }
    const groups: Array<{ name: string; el: Element }> = []
    const left = header.firstElementChild
    if (left) groups.push({ name: 'esquerda', el: left })
    const search = header.querySelector('[data-testid="titlebar-search"]')
    if (search) groups.push({ name: 'busca', el: search.parentElement ?? search })
    const trailing = header.querySelector('[data-testid="titlebar-trailing"]')
    if (trailing)
      for (const [i, c] of [...trailing.children].entries()) {
        const tid =
          c.getAttribute('data-testid') ??
          c.querySelector('[data-testid]')?.getAttribute('data-testid')
        groups.push({ name: tid ?? `dir${i}`, el: c })
      }
    const clip = (node: Element, r: R): R | null => {
      let out = { ...r }
      for (let cur: Element | null = node; cur && cur !== document.body; cur = cur.parentElement) {
        const cs = getComputedStyle(cur)
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
          const b = cur.getBoundingClientRect()
          out = {
            l: Math.max(out.l, b.left),
            t: Math.max(out.t, b.top),
            r: Math.min(out.r, b.right),
            b: Math.min(out.b, b.bottom),
          }
        }
      }
      return out.r - out.l > 0.5 && out.b - out.t > 0.5 ? out : null
    }
    const leaves = (g: Element) => {
      const rs: Array<R & { what: string }> = []
      const walker = document.createTreeWalker(g, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const txt = n.textContent?.trim()
        if (!txt) continue
        const parent = n.parentElement!
        if (parent.closest('.sr-only')) continue
        if (getComputedStyle(parent).visibility !== 'visible') continue
        const range = document.createRange()
        range.selectNodeContents(n)
        for (const cr of range.getClientRects()) {
          const c = clip(parent, { l: cr.left, t: cr.top, r: cr.right, b: cr.bottom })
          if (c) rs.push({ ...c, what: txt.slice(0, 18) })
        }
      }
      for (const s of g.querySelectorAll('svg')) {
        if (getComputedStyle(s).visibility !== 'visible') continue
        const b = s.getBoundingClientRect()
        const c = clip(s, { l: b.left, t: b.top, r: b.right, b: b.bottom })
        if (c) rs.push({ ...c, what: 'svg' })
      }
      return rs
    }
    const L = groups.map((g) => ({ name: g.name, rs: leaves(g.el) }))
    const overlaps: string[] = []
    for (let i = 0; i < L.length; i++)
      for (let j = i + 1; j < L.length; j++)
        for (const a of L[i].rs)
          for (const b of L[j].rs) {
            const w = Math.min(a.r, b.r) - Math.max(a.l, b.l)
            const h = Math.min(a.b, b.b) - Math.max(a.t, b.t)
            if (w > 0.5 && h > 0.5)
              overlaps.push(
                `${L[i].name}:"${a.what}" × ${L[j].name}:"${b.what}" (${w.toFixed(1)}px)`,
              )
          }
    const hb = header.getBoundingClientRect()
    const outside = L.flatMap((g) =>
      g.rs
        .filter((r) => r.r > Math.min(hb.right, innerWidth) + 0.5 || r.l < hb.left - 0.5)
        .map((r) => `${g.name}:"${r.what}"`),
    )
    const box = (e: Element | null) => {
      if (!e) return null
      const b = e.getBoundingClientRect()
      return [Math.round(b.left), Math.round(b.right)]
    }
    return {
      overlaps,
      outside,
      headerScroll: header.scrollWidth > header.clientWidth + 1,
      groups: Object.fromEntries(groups.map((g) => [g.name, box(g.el)])),
      searchText:
        !!search &&
        [...search.querySelectorAll('span')].some(
          (s) => s.offsetWidth > 0 && /Buscar/.test(s.textContent ?? ''),
        ),
    }
  })
}

// Sobreposição na toolbar por ELEMENTO: os retângulos inteiros do breadcrumb, da
// busca, do chip/ponto "sua vez", da fila, do uso e dos controles da janela,
// cruzados dois a dois. Exige 0px de interseção. O breadcrumb também diz o que
// está à vista (último segmento) e o caminho inteiro (title + sr-only).
export async function toolbarRects(page: Page) {
  await shim(page)
  return page.evaluate(() => {
    const header = document.querySelector('[data-titlebar]') as HTMLElement | null
    if (!header) return { error: 'sem [data-titlebar]' }
    const q = (sel: string) => header.querySelector(sel) as HTMLElement | null
    const parts: Record<string, HTMLElement | null> = {
      breadcrumb: q('[data-testid="titlebar-breadcrumb"]'),
      busca: q('[data-testid="titlebar-search"]'),
      chip: q('[data-testid="titlebar-attention-badge"]'),
      fila: q('[data-testid="titlebar-attention-list"]'),
      uso: q('[data-testid="usage-widget"]'),
      controles: q('button[aria-label="Minimizar"]')?.parentElement ?? null,
    }
    const hb = header.getBoundingClientRect()
    const r1 = (v: number) => Math.round(v * 10) / 10
    const rects = Object.fromEntries(
      Object.entries(parts)
        .filter(([, el]) => !!el && el.getBoundingClientRect().width > 0)
        .map(([k, el]) => {
          const b = el!.getBoundingClientRect()
          return [k, { l: r1(b.left), r: r1(b.right), t: r1(b.top), b: r1(b.bottom) }]
        }),
    ) as Record<string, { l: number; r: number; t: number; b: number }>
    const names = Object.keys(rects)
    const overlaps: string[] = []
    for (let i = 0; i < names.length; i++)
      for (let j = i + 1; j < names.length; j++) {
        const a = rects[names[i]]
        const b = rects[names[j]]
        const w = Math.min(a.r, b.r) - Math.max(a.l, b.l)
        const h = Math.min(a.b, b.b) - Math.max(a.t, b.t)
        if (w > 0.01 && h > 0.01) overlaps.push(`${names[i]} × ${names[j]} (${r1(w)}×${r1(h)}px)`)
      }
    const outside = names.filter(
      (k) => rects[k].l < hb.left - 0.5 || rects[k].r > Math.min(hb.right, innerWidth) + 0.5,
    )
    const chip = parts.chip
    const crumb = parts.breadcrumb
    return {
      headerW: Math.round(hb.width),
      headerCompact: header.hasAttribute('data-compact'),
      present: Object.fromEntries(Object.keys(parts).map((k) => [k, k in rects])),
      rects,
      overlaps,
      outside,
      chip: chip
        ? {
            compact: chip.hasAttribute('data-compact'),
            ariaLabel: chip.getAttribute('aria-label'),
            text: (chip.textContent ?? '').trim(),
          }
        : null,
      // O chip vira ponto só quando o inteiro não cabe (medido no próprio quadro):
      // inteiro nunca pode sobrepor nada; ponto só abaixo de ~683px de header (+7px por dígito).
      compactOk: chip
        ? chip.hasAttribute('data-compact')
          ? hb.width < 700
          : overlaps.length === 0
        : null,
      breadcrumb: crumb
        ? {
            visible: (crumb.querySelector('[aria-current="location"]')?.textContent ?? '').trim(),
            title: crumb.getAttribute('title'),
            srOnly: (crumb.querySelector('.sr-only')?.textContent ?? '').trim() || null,
          }
        : null,
    }
  })
}

// Rolagem horizontal na Home: o container de rolagem (/home) e qualquer elemento
// da Home com overflow-x efetivo; a torre não pode passar da borda do main.
export async function homeOverflow(page: Page) {
  await shim(page)
  return page.evaluate(() => {
    const main = [...document.querySelectorAll('main')].find((m) =>
      m.className.includes('@container/home'),
    )
    if (!main) return { error: 'main @container/home não encontrado' }
    const sc = main.firstElementChild as HTMLElement
    const xs = [...main.querySelectorAll<HTMLElement>('*')]
      .filter((e) => {
        const cs = getComputedStyle(e)
        return (
          (cs.overflowX === 'auto' || cs.overflowX === 'scroll') &&
          e.scrollWidth > e.clientWidth + 1
        )
      })
      .map((e) => e.getAttribute('data-testid') ?? e.className.toString().slice(0, 40))
    const tower = document.querySelector('[data-testid="timing-tower"]') as HTMLElement | null
    const tb = tower?.getBoundingClientRect()
    const mb = main.getBoundingClientRect()
    const visCount = (tid: string) =>
      [...document.querySelectorAll<HTMLElement>(`[data-testid="${tid}"]`)].filter(
        (e) => e.offsetWidth > 0,
      ).length
    const crew = document.querySelector('[data-testid="crew-dock"]') as HTMLElement | null
    return {
      scrollW: sc.scrollWidth,
      clientW: sc.clientWidth,
      hScroll: sc.scrollWidth > sc.clientWidth + 1,
      outrosComRolagemX: xs,
      homeW: Math.round(mb.width),
      tower: tb
        ? {
            right: Math.round(tb.right),
            mainRight: Math.round(mb.right),
            cortada: tb.right > mb.right + 1 || tower!.scrollWidth > tower!.clientWidth + 1,
          }
        : null,
      colunas: {
        acao: visCount('tower-row-action'),
        tempo: visCount('tower-row-time'),
        estado: visCount('tower-row-state'),
      },
      crew: crew
        ? {
            expanded: crew.getAttribute('data-expanded'),
            w: Math.round(crew.getBoundingClientRect().width),
          }
        : null,
    }
  })
}

// O que a Home enxuta tem e o que saiu dela. Os cards antigos de uso, tarefas e
// objetivos não têm testid próprio no código atual: só os três abaixo são checados
// como ausentes.
export async function homeComposition(page: Page) {
  await shim(page)
  return page.evaluate(() => {
    const has = (tid: string) => !!document.querySelector(`[data-testid="${tid}"]`)
    const present = {
      kpis: has('home-kpis'),
      torre: has('timing-tower'),
      suaVez: has('your-turn-card'),
      bandeiras: has('flags-card'),
      verTudo: has('home-see-all'),
      bandeirasVerTudo: has('flags-see-all'),
    }
    return {
      present,
      allPresent: Object.values(present).every(Boolean),
      removedStillThere: [
        'home-sessions-crew',
        'home-pinned-features',
        'home-feature-open-room',
      ].filter(has),
      seeAll: [...document.querySelectorAll('[data-testid="home-see-all"] button[data-area]')].map(
        (b) => b.getAttribute('data-area'),
      ),
    }
  })
}

// Faixa de abas do dockview: cor de fundo efetiva (compondo os ancestrais) e
// contraste do texto de cada aba (WCAG).
export async function dockviewTabs(page: Page) {
  await shim(page)
  return page.evaluate(() => {
    const cv = document.createElement('canvas')
    cv.width = cv.height = 1
    const ctx = cv.getContext('2d', { willReadFrequently: true })!
    const rgba = (c: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = 'rgba(0,0,0,0)'
      ctx.fillStyle = c
      ctx.fillRect(0, 0, 1, 1)
      const d = ctx.getImageData(0, 0, 1, 1).data
      return [d[0], d[1], d[2], d[3] / 255] as [number, number, number, number]
    }
    const over = (top: number[], under: number[]) =>
      [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1)
    const effBg = (el: Element) => {
      const stack: number[][] = []
      for (let cur: Element | null = el; cur; cur = cur.parentElement) {
        const c = rgba(getComputedStyle(cur).backgroundColor)
        if (c[3] > 0) stack.push(c)
        if (c[3] >= 1) break
      }
      let base = [255, 255, 255, 1]
      for (const c of stack.reverse()) base = over(c, base)
      return base
    }
    const lum = (c: number[]) => {
      const f = (v: number) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
    }
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
      return (x + 0.05) / (y + 0.05)
    }
    const hex = (c: number[]) =>
      '#' +
      c
        .slice(0, 3)
        .map((v) => Math.round(v).toString(16).padStart(2, '0'))
        .join('')
    const strip = document.querySelector('.dv-tabs-and-actions-container')
    if (!strip) return { error: 'sem .dv-tabs-and-actions-container' }
    const stripBg = effBg(strip)
    const tabs = [...document.querySelectorAll('.dv-tab')]
      .filter((t) => (t as HTMLElement).offsetWidth > 0)
      .map((t) => {
        const walker = document.createTreeWalker(t, NodeFilter.SHOW_TEXT)
        let n = walker.nextNode()
        while (n && !n.textContent?.trim()) n = walker.nextNode()
        const textEl = (n?.parentElement ?? t) as Element
        const bg = effBg(textEl)
        const fg = over(rgba(getComputedStyle(textEl).color), bg)
        return {
          text: (n?.textContent ?? '').trim().slice(0, 22),
          active: t.classList.contains('dv-active-tab'),
          bg: hex(bg),
          fg: hex(fg),
          contrast: Math.round(ratio(fg, bg) * 100) / 100,
        }
      })
    return {
      scheme: document.documentElement.dataset.scheme,
      stripBg: hex(stripBg),
      stripLum: Math.round(lum(stripBg) * 1000) / 1000,
      tabs,
      minContrast: tabs.length ? Math.min(...tabs.map((t) => t.contrast)) : null,
    }
  })
}

// A faixa do Pista: sem rolagem (quebra linha e recorta), só cards inteiros à
// vista, o que desceu fica inerte e fora do leitor de tela, e o "+N" conta os
// cards e as filhas dos chips agregados que desceram. Também a forma do dock:
// cabeçalho "Pista" + contador e "⋯", cluster da direita só com "+N" e "+",
// filtro/seletor fora do dock (moram no menu), margem do dock no slot.
export async function pistaLayout(page: Page) {
  await shim(page)
  return page.evaluate(() => {
    const dock = document.querySelector('[data-testid="pista-dock"]') as HTMLElement | null
    if (!dock) return { error: 'sem pista-dock' }
    const track = dock.querySelector('[data-testid="session-strip-scroll"]') as HTMLElement | null
    const tr = track?.getBoundingClientRect() ?? null
    const nameOf = (c: Element) =>
      (c.querySelector('[data-pista-card-main]')?.getAttribute('aria-label') ?? '').split(' · ')[0]
    const inside = (r: DOMRect) =>
      !!tr &&
      r.left >= tr.left - 0.5 &&
      r.right <= tr.right + 0.5 &&
      r.top >= tr.top - 0.5 &&
      r.bottom <= tr.bottom + 0.5
    const chips = track ? [...track.querySelectorAll<HTMLElement>('[data-strip-chip]')] : []
    const groups = track ? [...track.querySelectorAll<HTMLElement>('[data-strip-background]')] : []
    const shown = chips.filter((c) => !c.hasAttribute('data-clipped-hidden'))
    const hidden = chips.filter((c) => c.hasAttribute('data-clipped-hidden'))
    const hiddenGroups = groups.filter((g) => g.hasAttribute('data-clipped-hidden'))
    const expectedMore =
      hidden.length + hiddenGroups.reduce((n, g) => n + Number(g.dataset.stripBackground ?? 0), 0)
    const more = dock.querySelector('[data-testid="session-strip-more"]') as HTMLElement | null
    const moreText = more?.textContent?.trim() ?? null
    const cs = track ? getComputedStyle(track) : null
    // A linha do dock mora no conteúdo (a superfície é uma camada à parte, que anima).
    const row = (dock.querySelector('[data-pista-content]') as HTMLElement | null) ?? dock
    const head = row.firstElementChild
    const right = row.lastElementChild
    const slot = document.querySelector('[data-pista-slot]')?.getBoundingClientRect() ?? null
    const db = dock.getBoundingClientRect()
    const toggle = dock.querySelector('[data-testid="pista-toggle"]')
    return {
      expanded: dock.getAttribute('data-expanded'),
      trackW: tr ? Math.round(tr.width) : null,
      trackOverflowX: cs?.overflowX ?? null,
      trackWraps: cs?.flexWrap ?? null,
      cards: chips.length,
      shown: shown.map(nameOf),
      hidden: hidden.map(nameOf),
      shownOutside: shown.filter((c) => !inside(c.getBoundingClientRect())).map(nameOf),
      hiddenNotInert: hidden
        .filter((c) => !c.hasAttribute('inert') || c.getAttribute('aria-hidden') !== 'true')
        .map(nameOf),
      hiddenWithVisibilityHidden: hidden.filter((c) => getComputedStyle(c).visibility === 'hidden')
        .length,
      groups: groups.map((g) => ({
        n: Number(g.dataset.stripBackground ?? 0),
        hidden: g.hasAttribute('data-clipped-hidden'),
        inert: !!g.closest('[inert]'),
        inside: inside(g.getBoundingClientRect()),
      })),
      more: more
        ? {
            text: moreText,
            waiting: more.dataset.waiting ?? null,
            label: more.getAttribute('aria-label'),
          }
        : null,
      expectedMore,
      moreOk: expectedMore === 0 ? !more : moreText === `+${expectedMore}`,
      waitingHidden:
        hidden.some((c) => c.dataset.waiting === 'true') ||
        hiddenGroups.some((g) => g.dataset.waiting === 'true'),
      headTestids: head
        ? [...head.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid'))
        : [],
      toggleText: (toggle?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      count: dock.querySelector('[data-testid="pista-count"]')?.textContent ?? null,
      rightCluster: right ? [...right.children].map((c) => c.getAttribute('data-testid')) : [],
      menuOnlyOutside: {
        focusToggle: !!document.querySelector('[data-testid="session-strip-focus-toggle"]'),
        switcher: !!document.querySelector('[data-testid="pista-open-switcher"]'),
        ctrlJHint: !!document.querySelector('[data-testid="pista-menu-toggle"]'),
      },
      margin: slot
        ? {
            left: Math.round(db.left - slot.left),
            right: Math.round(slot.right - db.right),
            bottom: Math.round(slot.bottom - db.bottom),
          }
        : null,
    }
  })
}

// Altura do dock quadro a quadro em volta de um clique no cabeçalho do Pista: o
// amostrador roda por requestAnimationFrame dentro da página e marca o instante do
// clique (listener de captura no pista-toggle). Use start → clique real → stop.
export async function startDockSampler(page: Page) {
  await shim(page)
  return page.evaluate(() => {
    const dock = document.querySelector('[data-testid="pista-dock"]') as HTMLElement | null
    const toggle = document.querySelector('[data-testid="pista-toggle"]')
    if (!dock || !toggle) return false
    // O painel expandido cresce por cima do conteúdo: quem anima é a superfície
    // (scale a partir de baixo), não a caixa do dock, que salta para o tamanho final.
    const visible = () =>
      (dock.querySelector('[data-pista-surface]') as HTMLElement | null) ?? dock
    const slot = document.querySelector('[data-pista-slot]') as HTMLElement | null
    const s = {
      on: true,
      clickAt: null as number | null,
      h0: visible().getBoundingClientRect().height,
      slot0: slot ? slot.getBoundingClientRect().height : null,
      slotMax: slot ? slot.getBoundingClientRect().height : null,
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
      samples: [] as Array<[number, number]>,
    }
    toggle.addEventListener(
      'click',
      () => {
        s.clickAt = performance.now()
      },
      { once: true, capture: true },
    )
    const tick = () => {
      if (!s.on) return
      s.samples.push([performance.now(), visible().getBoundingClientRect().height])
      // O slot só reserva o recolhido: expandir não pode empurrar o conteúdo.
      if (slot && s.slotMax !== null)
        s.slotMax = Math.max(s.slotMax, slot.getBoundingClientRect().height)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    ;(window as any).__dockSampler = s
    return true
  })
}

export async function stopDockSampler(page: Page) {
  await shim(page)
  return page.evaluate(() => {
    const s = (window as any).__dockSampler as
      | {
          on: boolean
          clickAt: number | null
          h0: number
          slot0: number | null
          slotMax: number | null
          reduced: boolean
          samples: Array<[number, number]>
        }
      | undefined
    if (!s) return { error: 'amostrador não iniciado' }
    s.on = false
    const dock = document.querySelector('[data-testid="pista-dock"]') as HTMLElement
    const track = dock.querySelector('[data-testid="session-strip-scroll"]') as HTMLElement | null
    const surface = (dock.querySelector('[data-pista-surface]') as HTMLElement | null) ?? dock
    const h1 = surface.getBoundingClientRect().height
    const click = s.clickAt
    const after = click === null ? [] : s.samples.filter(([t]) => t >= click)
    const lo = Math.min(s.h0, h1)
    const hi = Math.max(s.h0, h1)
    const mid = after.filter(([, h]) => h > lo + 0.5 && h < hi - 0.5)
    const firstFinal = after.findIndex(([, h]) => Math.abs(h - h1) <= 0.5)
    const r1 = (v: number) => Math.round(v * 10) / 10
    const tcs = track ? getComputedStyle(track) : null
    return {
      reduced: s.reduced,
      clicked: click !== null,
      expanded: dock.getAttribute('data-expanded'),
      h0: r1(s.h0),
      h1: r1(h1),
      slot0: s.slot0 === null ? null : r1(s.slot0),
      slotMax: s.slotMax === null ? null : r1(s.slotMax),
      frames: after.length,
      intermediates: mid.length,
      distinctIntermediates: new Set(mid.map(([, h]) => Math.round(h))).size,
      framesToFinal: firstFinal >= 0 ? firstFinal : null,
      msToFinal:
        firstFinal >= 0 && click !== null ? Math.round(after[firstFinal][0] - click) : null,
      trackTransition: tcs ? `${tcs.transitionProperty} ${tcs.transitionDuration}` : null,
      amostra: after.slice(0, 30).map(([t, h]) => `${Math.round(t - (click ?? t))}:${r1(h)}`),
    }
  })
}

// Long tasks e quadros em volta de um clique no cabeçalho do Pista. A altura do
// dock anima no fluxo do layout: cada quadro pode disparar o ResizeObserver/fit
// dos xterm abertos. O observador (buffered: false) entra antes do clique; a
// contagem de quadros começa no clique (listener de captura no pista-toggle) e
// dura `windowMs`. Use start → clique real → espera > windowMs → stop.
export async function startLongTaskProbe(page: Page, windowMs = 600) {
  await shim(page)
  return page.evaluate((windowMs) => {
    const toggle = document.querySelector('[data-testid="pista-toggle"]')
    if (!toggle || !PerformanceObserver.supportedEntryTypes.includes('longtask')) return false
    const p = {
      windowMs,
      clickAt: null as number | null,
      tasks: [] as Array<{ start: number; ms: number }>,
      frames: 0,
      maxGap: 0,
      obs: null as PerformanceObserver | null,
    }
    const take = (list: PerformanceEntryList) => {
      for (const e of list) p.tasks.push({ start: e.startTime, ms: e.duration })
    }
    p.obs = new PerformanceObserver((list) => take(list.getEntries()))
    p.obs.observe({ type: 'longtask', buffered: false })
    toggle.addEventListener(
      'click',
      () => {
        const t0 = performance.now()
        p.clickAt = t0
        let last = t0
        const tick = (now: number) => {
          p.frames++
          p.maxGap = Math.max(p.maxGap, now - last)
          last = now
          if (now - t0 < windowMs) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      },
      { once: true, capture: true },
    )
    ;(window as any).__longTaskProbe = { p, take }
    return true
  }, windowMs)
}

export async function stopLongTaskProbe(page: Page) {
  await shim(page)
  return page.evaluate(() => {
    const probe = (window as any).__longTaskProbe as
      | {
          p: {
            windowMs: number
            clickAt: number | null
            tasks: Array<{ start: number; ms: number }>
            frames: number
            maxGap: number
            obs: PerformanceObserver
          }
          take: (list: PerformanceEntryList) => void
        }
      | undefined
    if (!probe) return { error: 'sonda de long tasks não iniciada' }
    const { p, take } = probe
    // O que ainda estava na fila do observador entra antes de desligar.
    take(p.obs.takeRecords())
    p.obs.disconnect()
    delete (window as any).__longTaskProbe
    const r1 = (v: number) => Math.round(v * 10) / 10
    return {
      clicked: p.clickAt !== null,
      windowMs: p.windowMs,
      longTasks: p.tasks.length,
      maxMs: p.tasks.length ? r1(Math.max(...p.tasks.map((t) => t.ms))) : 0,
      frames: p.frames,
      fps: Math.round((p.frames / p.windowMs) * 1000),
      maxFrameGapMs: r1(p.maxGap),
      // Início relativo ao clique (negativo = começou antes, p.ex. o próprio clique).
      tasks: p.tasks
        .slice(0, 10)
        .map((t) => ({ at: p.clickAt === null ? null : r1(t.start - p.clickAt), ms: r1(t.ms) })),
    }
  })
}

// Forma da sidebar: lista sem rolagem horizontal, item ativo sem barra (nem
// pseudo-elemento, nem filho fino colorido) e o badge do Room dentro do botão.
export async function sidebarState(page: Page) {
  await shim(page)
  return page.evaluate(() => {
    const sb = document.querySelector('[data-testid="shell-sidebar"]') as HTMLElement | null
    if (!sb) return { error: 'sem shell-sidebar' }
    const sc = sb.querySelector('[data-testid="sidebar-scroll"]') as HTMLElement | null
    const active = sb.querySelector(
      '[data-testid^="rail-"][aria-current="page"]',
    ) as HTMLElement | null
    const bars = active
      ? [...active.querySelectorAll<HTMLElement>('*')]
          .filter((e) => !e.closest('svg'))
          .filter((e) => {
            const b = e.getBoundingClientRect()
            const bg = getComputedStyle(e).backgroundColor
            return (
              b.width > 0 &&
              b.width <= 4 &&
              b.height >= 8 &&
              bg !== 'rgba(0, 0, 0, 0)' &&
              bg !== 'transparent'
            )
          })
          .map((e) => e.className.toString().slice(0, 40))
      : []
    const pseudo = active
      ? ['::before', '::after']
          .map((p) => [p, getComputedStyle(active, p).content] as const)
          .filter(([, c]) => c !== 'none' && c !== 'normal' && c !== '')
          .map(([p, c]) => `${p}=${c}`)
      : []
    const badge = sb.querySelector('[data-testid="rail-room-badge"]') as HTMLElement | null
    const btn = badge?.closest('button')
    const bb = badge?.getBoundingClientRect()
    const btnB = btn?.getBoundingClientRect()
    const scB = sc?.getBoundingClientRect()
    return {
      width: Math.round(sb.getBoundingClientRect().width),
      collapseLabel:
        document.querySelector('[data-testid="sidebar-collapse"]')?.getAttribute('aria-label') ??
        null,
      active: active?.getAttribute('data-testid') ?? null,
      activeBars: bars,
      activePseudo: pseudo,
      hScroll: sc ? sc.scrollWidth > sc.clientWidth + 1 : null,
      roomBadge:
        bb && btnB
          ? {
              insideButton:
                bb.left >= btnB.left - 0.5 &&
                bb.right <= btnB.right + 0.5 &&
                bb.top >= btnB.top - 0.5 &&
                bb.bottom <= btnB.bottom + 0.5,
              insideList: !scB || (bb.left >= scB.left - 0.5 && bb.right <= scB.right + 0.5),
            }
          : null,
    }
  })
}

// Bloco Modelos das Métricas: existe, e fica ao lado dos totais quando a janela
// passa do breakpoint lg (1024px, media query de viewport); abaixo, empilha.
export async function metricsModels(page: Page) {
  await shim(page)
  return page.evaluate(() => {
    const models = document.querySelector('section[aria-label="Modelos"]') as HTMLElement | null
    if (!models) return { error: 'bloco Modelos não encontrado' }
    const totals = models.previousElementSibling as HTMLElement | null
    const m = models.getBoundingClientRect()
    const t = totals?.getBoundingClientRect() ?? null
    const wide = matchMedia('(min-width: 64rem)').matches
    const side = t ? m.left >= t.right - 1 && Math.abs(m.top - t.top) <= 2 : null
    const stacked = t ? m.top >= t.bottom - 1 : null
    return {
      innerWidth,
      wide,
      rows: models.querySelectorAll('[data-testid="model-row"]').length,
      empty: /Nenhum modelo registrado/.test(models.textContent ?? ''),
      w: Math.round(m.width),
      side,
      stacked,
      layoutOk: wide ? side === true : stacked === true,
    }
  })
}
