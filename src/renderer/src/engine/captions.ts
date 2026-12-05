// Coach line → caption: delivery tags ([excited], [short pause] …) dropped, the word after [emphasis] highlighted.

export interface CaptionPart {
  text: string
  em: boolean
}

export function captionParts(raw: string): CaptionPart[] {
  const parts: CaptionPart[] = []
  const push = (text: string, em = false) => {
    const last = parts.at(-1)
    if (last && last.em === em) last.text += text
    else if (text) parts.push({ text, em })
  }
  let em = false
  for (const tok of raw.split(/(\[[^\]]*\])/)) {
    if (/^\[.*\]$/.test(tok)) {
      if (tok.toLowerCase() === '[emphasis]') em = true
      continue
    }
    const word = em ? tok.match(/^(\s*)([\p{L}\p{N}'’-]+)([\s\S]*)$/u) : null
    if (word) {
      push(word[1])
      push(word[2], true)
      push(word[3])
      em = false
    } else push(tok)
  }
  // one space between words, none at the ends
  let prevSpace = true
  const out = parts.map((p) => {
    let t = p.text.replace(/\s+/g, ' ')
    if (prevSpace) t = t.replace(/^ /, '')
    if (t) prevSpace = t.endsWith(' ')
    return { ...p, text: t }
  }).filter((p) => p.text)
  if (out.length) out[out.length - 1].text = out[out.length - 1].text.trimEnd()
  return out.filter((p) => p.text)
}
