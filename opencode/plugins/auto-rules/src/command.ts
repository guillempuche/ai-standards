// Reads a shell command as the shell would, without running anything: which programs start, with which
// words, in which order, and where their output goes. It covers what agents type, not the whole language.
// A text it can't follow gives `undefined`, and whoever asked treats that as "can't tell".

/** One word of a command, as the program would get it: quotes gone, and known variables filled in. */
export type Word = {
  readonly text: string
  /** The shell still has to work part of it out: a variable, or the output of another command. */
  readonly open: boolean
  /** It has an unquoted pattern, such as `*`, so it can stand for several files. */
  readonly glob: boolean
  /** As it is written in the command. */
  readonly source?: string
}

export type Redirect = { readonly op: string; readonly to: Word }

export type Command = {
  readonly type: 'command'
  readonly words: ReadonlyArray<Word>
  /** `NAME=value` in front of the program, or alone. */
  readonly assigns: ReadonlyArray<readonly [name: string, value: Word]>
  readonly redirects: ReadonlyArray<Redirect>
  /** The text it reads from a heredoc or a here-string. */
  readonly input?: string | undefined
  /** It reads the output of the command before it. */
  readonly piped: boolean
  /** Its output becomes this variable, as in `TOKEN=$(command)`. */
  readonly into?: string
}

/** `for name in values`. */
export type Loop = { readonly type: 'loop'; readonly name: string; readonly values: ReadonlyArray<Word> }

/** A command, a loop, or the start or end of a part with a folder of its own: `( … )` and `$( … )`. */
export type Step = Command | Loop | { readonly type: 'enter' } | { readonly type: 'leave' }

/**
 * What each variable holds. `undefined` when it can't be known. The part of a value that isn't known stays as it is
 * written: `/tmp/run-$(date).log`.
 */
export type Variables = Map<string, string | undefined>

export type Reading = {
  readonly variables?: Variables
  /**
   * What the commands between `$(` and `)` print, when it is known without running them. `before` has the commands
   * that ran before, in the same shell.
   */
  readonly outputOf?: (commands: ReadonlyArray<Command>, before: ReadonlyArray<Command>) => string | undefined
}

const MAX_LENGTH = 64 * 1024
const MAX_DEPTH = 20
const SKIPPED = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '!', 'time', 'coproc'])
const ENDINGS = new Set(['fi', 'done', 'esac', '}'])
const REDIRECTS = ['&>>', '<<<', '<<-', '&>', '<<', '<>', '<&', '>&', '>>', '>|', '>', '<']
const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=/

class Unreadable extends Error {}

/** The word a program gets for a plain text. */
export const word = (text: string): Word => ({ text, open: false, glob: false })

/** Whether the shell still has to work out a part of a value. */
const isOpen = (value: string) => /[$`]/.test(value)
/** The same as a word, for a value that may have parts that aren't known. */
const valueWord = (text: string): Word => ({ text, open: isOpen(text), glob: /[*?]/.test(text) })

// The index of the bracket that closes the one at `start`, past quotes, heredocs and nested brackets.
const closing = (text: string, start: number, open: string, close: string): number => {
  let depth = 0
  const heredocs: string[] = []
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (c === '\\') i++
    else if (c === '#' && open === '(' && /[\s;(]/.test(text[i - 1] ?? '')) {
      i = text.indexOf('\n', i)
      if (i === -1) break
    } else if (
      c === '<' &&
      open === '(' &&
      text[i - 1] !== '<' &&
      /^<<-?\s*["'\\]?\w/.test(text.slice(i, i + 40))
    ) {
      const mark = /^<<-?\s*(["'\\]?)([\w.-]+)\1?/.exec(text.slice(i))!
      heredocs.push(mark[2]!)
      i += mark[0].length - 1
    } else if (c === '\n' && heredocs.length > 0) {
      for (const end of heredocs.splice(0)) {
        const stop = new RegExp(`^[\\t]*${end.replace(/[.-]/g, '\\$&')}$`, 'm')
        const found = stop.exec(text.slice(i + 1))
        if (found === null) throw new Unreadable()
        i += found.index + found[0].length
      }
    } else if (c === "'" && open === '(') {
      i = text.indexOf("'", i + 1)
      if (i === -1) break
    } else if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\') i++
        else if (text.startsWith('$(', i)) i = closing(text, i + 1, '(', ')')
      }
    } else if (c === open) depth++
    else if (c === close && --depth === 0) return i
  }
  throw new Unreadable()
}

const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r' }

const PWD: Command = { type: 'command', words: [word('pwd')], assigns: [], redirects: [], piped: false }

// `${name%.js}` and the like, for a value that is known.
const cut = (value: string, how: string, what: string): string | undefined => {
  if (how.startsWith('%')) {
    if (what === '/*') return value.slice(0, Math.max(0, value.lastIndexOf('/')))
    if (what === '.*') return value.replace(/\.[^./]*$/, '')
    return /[*?[]/.test(what) ? undefined : value.endsWith(what) ? value.slice(0, -what.length) : value
  }
  if (what === '*/') return value.slice(value.lastIndexOf('/') + 1)
  return /[*?[]/.test(what) ? undefined : value.startsWith(what) ? value.slice(what.length) : value
}

const readSteps = (
  text: string,
  reading: Reading,
  depth: number,
  outer: ReadonlyArray<Command> = [],
): Step[] => {
  if (text.length > MAX_LENGTH || depth > MAX_DEPTH) throw new Unreadable()
  const variables = reading.variables ?? new Map<string, string | undefined>()
  const steps: Step[] = []
  const waiting: { readonly end: string; readonly tabs: boolean; owner: { input?: string | undefined } }[] =
    []
  let i = 0
  let level = 0
  const fresh = (piped = false) => ({
    type: 'command' as const,
    words: [] as Word[],
    assigns: [] as (readonly [string, Word])[],
    redirects: [] as Redirect[],
    piped,
    input: undefined as string | undefined,
    // The head of a `for` or a `case`: words, but not a command.
    head: undefined as string | undefined,
  })
  let current = fresh()

  // The commands that ran before, without the ones of a part with a folder of its own.
  const before = () => {
    const parts: Command[][] = [[...outer]]
    for (const step of steps) {
      if (step.type === 'enter') parts.push([])
      else if (step.type === 'leave') parts.pop()
      else if (step.type === 'command') parts.at(-1)!.push(step)
    }
    return parts.flat()
  }
  const valueNamed = (name: string) =>
    name === 'PWD' ? reading.outputOf?.([PWD], before()) : variables.get(name)

  const inside = (script: string, into?: string) => {
    const ran = before()
    const found = readSteps(script, reading, depth + 1, ran)
    steps.push(
      { type: 'enter' },
      ...found.map(step => (into !== undefined && step.type === 'command' ? { ...step, into } : step)),
      { type: 'leave' },
    )
    return reading.outputOf?.(
      found.filter(step => step.type === 'command'),
      ran,
    )
  }

  const end = (piped = false) => {
    const { head, input, ...command } = current
    if (head === 'for' && command.words[0] !== undefined)
      steps.push({ type: 'loop', name: command.words[0].text, values: command.words.slice(2) })
    if (
      head === undefined &&
      (command.words.length > 0 || command.assigns.length > 0 || command.redirects.length > 0)
    ) {
      const step = { ...command, input }
      steps.push(step)
      for (const heredoc of waiting) if (heredoc.owner === current) heredoc.owner = step
    }
    current = fresh(piped)
  }

  // What `$…` or a backtick at `i` stands for. Moves `i` past it.
  const expansion = (into?: string): { text: string; open: boolean; glob?: boolean } => {
    const start = i
    if (text[i] === '`') {
      let close = i + 1
      while (close < text.length && text[close] !== '`') close += text[close] === '\\' ? 2 : 1
      if (close >= text.length) throw new Unreadable()
      inside(text.slice(i + 1, close).replace(/\\([`\\$])/g, '$1'), into)
      i = close + 1
      return { text: text.slice(start, i), open: true }
    }
    if (text.startsWith('$((', i)) {
      i = closing(text, i + 1, '(', ')') + 1
      return { text: text.slice(start, i), open: true }
    }
    if (text[i + 1] === '(') {
      const close = closing(text, i + 1, '(', ')')
      const script = text.slice(i + 2, close)
      i = close + 1
      const output = inside(script, into)
      return output === undefined ? { text: text.slice(start, i), open: true } : valueWord(output)
    }
    const name = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/.exec(text.slice(i, i + 200))
    if (name) {
      i += name[0].length
      const value = valueNamed((name[1] ?? name[2])!)
      return value === undefined ? { text: name[0], open: true } : valueWord(value)
    }
    const changed = /^\$\{([A-Za-z_]\w*)(%%?|##?|:?-)([^{}$`]*)\}/.exec(text.slice(i, i + 200))
    if (changed) {
      i += changed[0].length
      const [, of, how, what] = changed as unknown as [string, string, string, string]
      const known = valueNamed(of)
      const value = how.endsWith('-') ? (known ?? what) : known && cut(known, how, what)
      return value === undefined ? { text: changed[0], open: true } : valueWord(value)
    }
    if (text[i + 1] === '{') {
      i = closing(text, i + 1, '{', '}') + 1
      return { text: text.slice(start, i), open: true }
    }
    if (/[\d@*#?$!-]/.test(text[i + 1] ?? '')) {
      i += 2
      return { text: text.slice(start, i), open: true }
    }
    i++
    return { text: '$', open: false }
  }

  const readWord = (): Word => {
    const start = i
    let value = ''
    let open = false
    let glob = false
    let quoted = false
    const expand = () => {
      const assigned = ASSIGNMENT.exec(value)
      const found = expansion(assigned && assigned[0].length === value.length ? assigned[1] : undefined)
      value += found.text
      open ||= found.open
      glob ||= found.glob ?? false
    }
    if (text[i] === '~') {
      const home = variables.get('HOME')
      if (home !== undefined && /^~(?:[/\s;|&<>()]|$)/.test(text.slice(i, i + 2))) value = home
      else {
        value = '~'
        open = true
      }
      i++
    }
    while (i < text.length) {
      const c = text[i]!
      // `DIR=~/x` is in the home folder too.
      if (
        c === '~' &&
        !quoted &&
        /^[A-Za-z_]\w*=$/.test(value) &&
        /^~(?:[/\s;|&)]|$)/.test(text.slice(i, i + 2))
      ) {
        const home = variables.get('HOME')
        value += home ?? '~'
        open ||= home === undefined
        i++
      } else if (/[\s;|&<>()]/.test(c)) {
        // `name=(a b)` is a list, and it is one word.
        if (c !== '(' || !ASSIGNMENT.test(value) || !value.endsWith('=')) break
        i = closing(text, i, '(', ')') + 1
        open = true
      } else if (c === "'") {
        const close = text.indexOf("'", i + 1)
        if (close === -1) throw new Unreadable()
        value += text.slice(i + 1, close)
        quoted = true
        i = close + 1
      } else if (c === '"') {
        quoted = true
        for (i++; text[i] !== '"'; ) {
          if (i >= text.length) throw new Unreadable()
          if (text[i] === '\\' && /[$`"\\\n]/.test(text[i + 1] ?? '')) {
            if (text[i + 1] !== '\n') value += text[i + 1]
            i += 2
          } else if (text[i] === '$' || text[i] === '`') expand()
          else value += text[i++]
        }
        i++
      } else if (c === '\\') {
        if (text[i + 1] !== '\n') value += text[i + 1] ?? ''
        i += 2
      } else if (text.startsWith("$'", i)) {
        for (i += 2; text[i] !== "'"; i++) {
          if (i >= text.length) throw new Unreadable()
          if (text[i] === '\\') {
            i++
            value += ESCAPES[text[i] ?? ''] ?? text[i] ?? ''
          } else value += text[i]
        }
        quoted = true
        i++
      } else if (c === '$' || c === '`') expand()
      else {
        if (
          /[*?]/.test(c) ||
          (c === '[' && /^\[[^\]\s]+\]/.test(text.slice(i))) ||
          (c === '{' && /^\{[^}\s]*(?:,|\.\.)[^}\s]*\}/.test(text.slice(i)))
        )
          glob = true
        value += c
        i++
      }
    }
    return {
      text: value,
      open,
      glob: glob && !(quoted && !/[*?[{]/.test(value)),
      source: text.slice(start, i),
    }
  }

  const redirect = () => {
    const op = REDIRECTS.find(name => text.startsWith(name, i))!
    i += op.length
    while (/[ \t]/.test(text[i] ?? '')) i++
    const to = readWord()
    if (op === '<<' || op === '<<-') waiting.push({ end: to.text, tabs: op === '<<-', owner: current })
    else if (op === '<<<') current.input = to.text
    else if (!(op.endsWith('&') && /^(?:\d+|-)$/.test(to.text))) current.redirects.push({ op, to })
  }

  const readHeredocs = () => {
    for (const { end: last, tabs, owner } of waiting.splice(0)) {
      const lines: string[] = []
      while (i < text.length) {
        const stop = text.indexOf('\n', i)
        const line = text.slice(i, stop === -1 ? text.length : stop)
        i = stop === -1 ? text.length : stop + 1
        if ((tabs ? line.replace(/^\t+/, '') : line) === last) break
        lines.push(line)
      }
      owner.input = lines.join('\n')
    }
  }

  const add = (found: Word, plain: boolean) => {
    if (current.head === 'function') {
      if (found.text === '{') current = fresh()
      return
    }
    if (current.words.length === 0 && plain && current.assigns.length === 0) {
      if (SKIPPED.has(found.text) || ENDINGS.has(found.text)) return
      if (
        found.text === 'for' ||
        found.text === 'select' ||
        found.text === 'case' ||
        found.text === 'function'
      ) {
        current.head = found.text
        return
      }
    }
    const assigned = current.words.length === 0 ? ASSIGNMENT.exec(found.text) : null
    if (assigned)
      current.assigns.push([assigned[1]!, { ...found, text: found.text.slice(assigned[0].length) }])
    else current.words.push(found)
  }

  while (i < text.length) {
    const c = text[i]!
    if (c === '\n') {
      end()
      i++
      readHeredocs()
    } else if (/\s/.test(c)) i++
    else if (text.startsWith('\\\n', i)) i += 2
    else if (c === '#') {
      while (i < text.length && text[i] !== '\n') i++
    } else if (c === ';') {
      end()
      i++
    } else if (text.startsWith('&>', i)) redirect()
    else if (c === '&') {
      end()
      i += text[i + 1] === '&' ? 2 : 1
    } else if (c === '|') {
      const or = text[i + 1] === '|'
      end(!or)
      i += or || text[i + 1] === '&' ? 2 : 1
    } else if ((c === '<' || c === '>') && text[i + 1] === '(') {
      const close = closing(text, i + 1, '(', ')')
      inside(text.slice(i + 2, close))
      current.words.push({ text: '/dev/fd/63', open: true, glob: false })
      i = close + 1
    } else if (c === '<' || c === '>') redirect()
    else if (text.startsWith('((', i) && current.words.length === 0) i = closing(text, i, '(', ')') + 1
    else if (c === '(') {
      // `name() { … }`: what follows are commands, and the name isn't one.
      if (/^\(\s*\)/.test(text.slice(i)) && (current.words.length === 1 || current.head === 'function')) {
        current = fresh()
        i = text.indexOf(')', i) + 1
      } else {
        end()
        steps.push({ type: 'enter' })
        level++
        i++
      }
    } else if (c === ')') {
      if (level === 0)
        current = fresh() // the pattern of a `case`
      else {
        end()
        steps.push({ type: 'leave' })
        level--
      }
      i++
    } else if (/^\d+[<>]/.test(text.slice(i, i + 12))) {
      while (/\d/.test(text[i]!)) i++
      if (text[i + 1] === '(') throw new Unreadable()
      redirect()
    } else if (text.startsWith('[[', i) && current.words.length === 0) {
      const close = text.indexOf(']]', i)
      if (close === -1) throw new Unreadable()
      i = close + 2
    } else {
      const start = i
      const found = readWord()
      if (i === start) throw new Unreadable()
      const source = text.slice(start, i)
      // `CMD="git push"; $CMD` starts git: without quotes, a shell splits the value.
      if (/^\$(?:\w+|\{\w+\})$/.test(source) && /\S\s+\S/.test(found.text))
        for (const [at, part] of found.text.trim().split(/\s+/).entries())
          add({ ...valueWord(part), source: at === 0 ? source : '' }, true)
      else add(found, !/['"\\$`]/.test(source))
    }
  }
  end()
  readHeredocs()
  return steps
}

/** The commands of a shell text, in order, or nothing when it can't be followed. */
export const readCommand = (text: string, reading: Reading = {}): ReadonlyArray<Step> | undefined => {
  try {
    return readSteps(text, reading, 0)
  } catch (error) {
    if (error instanceof Unreadable || error instanceof RangeError) return undefined
    throw error
  }
}

/** A loop over more values than this isn't followed. */
export const MAX_ROUNDS = 20

const DECLARES = new Set(['export', 'declare', 'typeset', 'local', 'readonly'])

/**
 * The variables a text gives a value to, on top of the ones known before it. One that gets two values, or one that
 * starts with something unknown, can't be known.
 * @param listed what each line of a pipe is, for `git ls-files | while read -r file`
 * @param round the time round a loop, counted from 0: its variable has the value of that time
 */
export const variablesOf = (
  text: string,
  known: Variables,
  {
    outputOf,
    listed,
    round = 0,
  }: Pick<Reading, 'outputOf'> & {
    readonly listed?: (pipe: ReadonlyArray<Command>) => string | undefined
    readonly round?: number
  } = {},
): Variables => {
  const variables: Variables = new Map(known)
  const seen = new Map<string, string | undefined>()
  // `run-$(date).log` is known well enough: it is in this folder.
  const knownPart = (value: Word | undefined) =>
    value === undefined || (value.open && /^[$`~]/.test(value.text)) ? undefined : value.text
  // Each pass fills in the values that use the ones of the pass before: `A=/tmp/x; B=$A/y`.
  for (let pass = 0; pass < 3; pass++) {
    seen.clear()
    const steps = readCommand(text, outputOf ? { variables, outputOf } : { variables })
    if (steps === undefined) return new Map(known)
    let pipe: Command[] = []
    let previous: Command | undefined
    for (const step of steps) {
      if (step.type === 'loop') {
        const { name, values } = step
        const value = values.length > MAX_ROUNDS ? undefined : values[round % values.length]
        seen.set(name, seen.has(name) ? undefined : knownPart(value))
      }
      if (step.type !== 'command') continue
      pipe = step.piped && previous ? [...pipe, previous] : []
      previous = step
      const program = step.words[0]?.text ?? ''
      if (program === 'read') {
        const names = step.words.slice(1).filter(({ text }) => /^[A-Za-z_]\w*$/.test(text))
        for (const [at, { text: name }] of names.entries())
          seen.set(name, at === 0 && names.length === 1 && !seen.has(name) ? listed?.(pipe) : undefined)
      }
      const declared = DECLARES.has(program)
      if (step.words.length > 0 && !declared) continue
      const pairs = declared
        ? step.words.slice(1).flatMap(found => {
            const name = ASSIGNMENT.exec(found.text)
            return name ? [[name[1]!, { ...found, text: found.text.slice(name[0].length) }] as const] : []
          })
        : step.assigns
      for (const [name, value] of pairs) {
        const next = knownPart(value)
        seen.set(name, seen.has(name) && seen.get(name) !== next ? undefined : next)
      }
    }
    for (const name of text.matchAll(/\bselect\s+([A-Za-z_]\w*)/g)) seen.set(name[1]!, undefined)
    for (const [name, value] of seen) variables.set(name, value)
  }
  return variables
}
