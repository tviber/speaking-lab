import type { Sidecar } from '../packages/protocol/index.ts'

type Gold = {
  sha256: string
  marks: { type: 'filler' | 'error' | 'repeat'; text: string; startMs: number; endMs: number }[]
}
const [reference, ...files] = Bun.argv.slice(2)
if (!reference || !files.length) throw new Error('Usage: bun scripts/summarize-asr.ts labels.json a.json [b.json ...]')
async function read(path: string) {
  const file = Bun.file(path)
  if (file.size > 8 * 1024 * 1024) throw new Error('Label or transcript file exceeds 8 MiB.')
  return file.json()
}
const gold: Gold = await read(reference)
const groups = ['filler','error','repeat'] as const
if (!/^[a-f0-9]{64}$/.test(gold.sha256) || !Array.isArray(gold.marks) || !gold.marks.length ||
    gold.marks.some(m => !groups.includes(m.type) || !tokenize(m.text).length ||
      !Number.isSafeInteger(m.startMs) || !Number.isSafeInteger(m.endMs) || m.startMs < 0 || m.endMs <= m.startMs))
  throw new Error('Invalid labels. Each mark needs an exact spoken form, type and time interval.')
function tokenize(text: string) {
  if (typeof text !== 'string') return []
  return text.toLowerCase().replaceAll('’',"'").match(/[a-z0-9]+(?:'[a-z0-9]+)*/g) ?? []
}
function find(needle: string[], haystack: string[]) {
  return haystack.reduce<number[]>((hits,_,i) => {
    if (needle.every((word,j) => word === haystack[i+j])) hits.push(i)
    return hits
  },[])
}
for (const file of files) {
  const sidecar: Sidecar & {mode?: string} = await read(file)
  if (sidecar.mode === 'reviewed') throw new Error('Use the original machine transcript, not reviewed text: ' + file)
  if (sidecar.sha256 !== gold.sha256 || !Array.isArray(sidecar.spans)) throw new Error('Sidecar does not match labels: '+file)
  const spans = [...sidecar.spans].sort((a,b) => a.startMs-b.startMs)
  const results = Object.fromEntries(groups.map(type => [type,{marked:0,retained:0}])) as Record<Gold['marks'][number]['type'],{marked:number;retained:number}>
  const timing: number[] = []
  for (const mark of gold.marks) {
    const expected = tokenize(mark.text)
    const local = spans.filter(span => span.endMs >= mark.startMs - 250 && span.startMs <= mark.endMs + 250)
    results[mark.type].marked++
    const lexical = find(expected,local.flatMap(span => tokenize(span.text)))
    if (!lexical.length) continue
    results[mark.type].retained++
    // Timed phrases or missing word rows can still retain a phrase, but cannot score its boundaries.
    const rows = local.flatMap(span => (span.words ?? []).flatMap(word => [{
      ...word, tokens: tokenize(word.text)
    }]).filter(word => word.tokens.length))
    if (rows.some(word => word.tokens.length !== 1)) continue
    const words = rows.flatMap(word => word.tokens)
    if (words.join(' ') !== local.flatMap(span => tokenize(span.text)).join(' ')) continue
    const boundaryErrors = lexical.map(i => Math.max(
      Math.abs(rows[i]!.startMs-mark.startMs), Math.abs(rows[i+expected.length-1]!.endMs-mark.endMs)
    ))
    timing.push(Math.min(...boundaryErrors))
  }
  timing.sort((a,b) => a-b)
  console.log(JSON.stringify({
    file, engine: sidecar.engine, model: sidecar.model, version: sidecar.version, results,
    timingMatches: timing.length, medianMaxBoundaryErrorMs: timing.length ? (timing[Math.floor((timing.length-1)/2)]! + timing[Math.floor(timing.length/2)]!) / 2 : null,
  }))
}
