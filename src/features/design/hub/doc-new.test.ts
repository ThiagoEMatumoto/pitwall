import { describe, expect, it } from 'vitest'
import { allDocsNew, isDocNew } from './doc-new'

describe('isDocNew', () => {
  it('is new only when the last finish is after the last visit', () => {
    expect(isDocNew('d1', { d1: 500 }, { d1: 400 })).toBe(true)
    expect(isDocNew('d1', { d1: 50 }, { d1: 90 })).toBe(false)
    expect(isDocNew('d1', { d1: 90 }, { d1: 90 })).toBe(false)
  })

  it('a finish with no visit is new; no finish is never new', () => {
    expect(isDocNew('d1', { d1: 1 }, {})).toBe(true)
    expect(isDocNew('d1', {}, { d1: 1 })).toBe(false)
    expect(isDocNew('d1', {}, {})).toBe(false)
  })
})

describe('allDocsNew', () => {
  const docs = [{ id: 'd1' }, { id: 'd2' }]

  it('is true only when every shown doc is new', () => {
    expect(allDocsNew(docs, { d1: 5, d2: 5 }, { d1: 1, d2: 1 })).toBe(true)
    expect(allDocsNew(docs, { d1: 5, d2: 5 }, { d1: 1, d2: 9 })).toBe(false)
    expect(allDocsNew(docs, { d1: 5 }, {})).toBe(false)
  })

  it('an empty grid is not "all new"', () => {
    expect(allDocsNew([], {}, {})).toBe(false)
  })
})
