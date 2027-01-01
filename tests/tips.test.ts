import { describe, expect, it } from 'vitest'
import { tips, why } from '../src/components/tips'
import { comparisons, groups, questions } from '../src/components/guide/content'

describe('explanations', () => {
  it('keeps every tip complete and on one line of a computer screen', () => {
    // Letters, digits and spaces take a little more than half the width of a Chinese character.
    const width = (text: string) => [...text].reduce((sum, c) => sum + (c < '\u2000' ? 0.6 : 1), 0)
    for (const [key, text] of Object.entries(tips)) {
      expect(width(text), key).toBeLessThanOrEqual(31)
      expect(text, key).toMatch(/。$/)
    }
  })
  it('names what blocks a control', () => {
    expect(why({ job: 'poll', status: 'online' })).toContain('定时读取')
    expect(why({ job: null, status: 'offline' })).toContain('连接设备')
    expect(why({ job: null, status: 'offline' }, false)).toBeUndefined()
    expect(why({ job: null, status: 'online' })).toBeUndefined()
  })
  it('has working links and complete tables in the guide', () => {
    const ids = groups.flatMap((g) => g.features.map((f) => f.id))
    expect(new Set(ids).size).toBe(ids.length)
    for (const [, id] of questions) expect(ids).toContain(id)
    for (const c of comparisons)
      for (const row of c.rows) expect(row.length, c.title).toBe(c.columns.length + 1)
  })
})
