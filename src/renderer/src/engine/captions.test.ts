import { describe, expect, it } from 'vitest'
import doc from '../../../../tools/voice/lines.json'
import { captionParts } from './captions'

const plain = (raw: string) => captionParts(raw).map((p) => (p.em ? `*${p.text}*` : p.text)).join('')

describe('captions', () => {
  it('drops delivery tags and highlights the word after [emphasis]', () => {
    expect(plain("[panting] [excited] And that's it! [short pause] Amazing, that was [emphasis] everything you had!"))
      .toBe("And that's it! Amazing, that was *everything* you had!")
    expect(plain("[firm but friendly] One important rule. [short pause] You're [emphasis] not allowed to stand up during the ramp test."))
      .toBe("One important rule. You're *not* allowed to stand up during the ramp test.")
    expect(plain('[confident and encouraging] Your job is simple. [emphasis] Stay seated, keep going.'))
      .toBe('Your job is simple. *Stay* seated, keep going.')
    expect(plain('[shouting] New record!')).toBe('New record!')
  })

  it('every coach line has a caption without brackets', () => {
    for (const [id, text] of Object.entries(doc.lines)) {
      const c = plain(text)
      expect(c, id).not.toMatch(/[[\]]|^\s|\s$|\s{2}/)
      expect(c.length, id).toBeGreaterThan(3)
    }
  })
})
