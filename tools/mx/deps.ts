// Reads V8's DEPS. It is written in Python, as gclient runs it: names that get texts, numbers, lists and tables, put together with
// `+`, `Var(...)` and `Str(...)`. That much is read here and nothing is run; anything else in the file stops with its line.

type Value = string | number | boolean | null | Value[] | { [name: string]: Value }
type Token = { readonly kind: 'text' | 'number' | 'name' | 'sign' | 'end'; readonly said: string; readonly line: number }

const TOKEN = /[ \t\r\n]+|#[^\n]*|('''[^]*?'''|"""[^]*?"""|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")|(\d+)|([A-Za-z_]\w*)|([()[\]{},:+=])/y
const WORDS: Record<string, Value> = { True: true, False: false, None: null }

function tokens(source: string): Token[] {
  const found: Token[] = []
  let line = 1
  for (let at = 0; at < source.length; ) {
    TOKEN.lastIndex = at
    const match = TOKEN.exec(source)
    if (!match) throw new Error(`DEPS, line ${line}: ${JSON.stringify(source.slice(at, at + 20))} is not read here`)
    const [whole, text, number, name, sign] = match
    if (text !== undefined) found.push({ kind: 'text', said: unquoted(text, line), line })
    else if (number !== undefined) found.push({ kind: 'number', said: number, line })
    else if (name !== undefined) found.push({ kind: 'name', said: name, line })
    else if (sign !== undefined) found.push({ kind: 'sign', said: sign, line })
    line += whole.split('\n').length - 1
    at += whole.length
  }
  found.push({ kind: 'end', said: 'the end', line })
  return found
}

function unquoted(text: string, line: number): string {
  const quotes = /^('''|""")/.test(text) ? 3 : 1
  return text.slice(quotes, -quotes).replace(/\\([^])/g, (whole, sign: string) => {
    if (sign === '\n') return ''
    if (`'"\\`.includes(sign)) return sign
    if (sign === 'n') return '\n'
    throw new Error(`DEPS, line ${line}: ${whole} in a text is not read here`)
  })
}

/** Every name that the file sets, with its value. */
export function readNames(source: string): Map<string, Value> {
  const names = new Map<string, Value>()
  const all = tokens(source)
  let at = 0

  const stop = (token: Token): never => {
    throw new Error(`DEPS, line ${token.line}: ${JSON.stringify(token.said)} is not read here`)
  }
  const next = (): Token => all[at++]!
  const is = (sign: string): boolean => all[at]!.kind === 'sign' && all[at]!.said === sign
  const take = (sign: string): void => {
    const token = next()
    if (token.kind !== 'sign' || token.said !== sign) stop(token)
  }
  /** What stands up to the closing sign, with commas between, also after the last. */
  const upTo = (end: string, one: () => void): void => {
    while (!is(end)) {
      one()
      if (!is(end)) take(',')
    }
    take(end)
  }

  function called(token: Token): Value {
    if (token.said !== 'Var' && token.said !== 'Str') stop(token)
    take('(')
    const given = value()
    take(')')
    if (typeof given !== 'string') return stop(token)
    if (token.said === 'Str') return given
    const own = names.get('vars')
    if (own === null || typeof own !== 'object' || Array.isArray(own) || !Object.hasOwn(own, given)) {
      throw new Error(`DEPS, line ${token.line}: Var names ${given}, which vars has not`)
    }
    return own[given]!
  }

  function single(): Value {
    const token = next()
    if (token.kind === 'number') return Number(token.said)
    if (token.kind === 'text') {
      let text = token.said
      while (all[at]!.kind === 'text') text += next().said
      return text
    }
    if (token.kind === 'name') return Object.hasOwn(WORDS, token.said) ? WORDS[token.said]! : called(token)
    if (token.kind === 'sign' && token.said === '(') {
      const inside = value()
      take(')')
      return inside
    }
    if (token.kind === 'sign' && token.said === '[') {
      const list: Value[] = []
      upTo(']', () => list.push(value()))
      return list
    }
    if (token.kind === 'sign' && token.said === '{') {
      const table: { [name: string]: Value } = Object.create(null)
      upTo('}', () => {
        const start = all[at]!
        const key = value()
        if (typeof key !== 'string') return stop(start)
        take(':')
        table[key] = value()
      })
      return table
    }
    return stop(token)
  }

  function value(): Value {
    let left = single()
    while (is('+')) {
      const plus = next()
      const right = single()
      if (typeof left !== 'string' || typeof right !== 'string') return stop(plus)
      left += right
    }
    return left
  }

  while (all[at]!.kind !== 'end') {
    const name = next()
    if (name.kind !== 'name') stop(name)
    take('=')
    names.set(name.said, value())
  }
  return names
}

/** The git repositories that DEPS names: folder to URL and revision. */
export function readDeps(source: string): Map<string, readonly [url: string, revision: string]> {
  const deps = readNames(source).get('deps')
  if (deps === null || typeof deps !== 'object' || Array.isArray(deps)) throw new Error('DEPS has no table deps')
  const found = new Map<string, readonly [string, string]>()
  for (const [folder, entry] of Object.entries(deps)) {
    const table = entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? entry : { url: entry }
    const address = table['url']
    if (typeof address !== 'string' || !address.includes('@')) continue
    const cut = address.lastIndexOf('@')
    found.set(folder, [address.slice(0, cut), address.slice(cut + 1)])
  }
  return found
}
