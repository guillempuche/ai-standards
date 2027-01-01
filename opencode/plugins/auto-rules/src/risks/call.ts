// What every check works with: one command, split into options and the rest, and what is known around it.

import type { Command, Variables, Word } from '../command.ts'
import type { Git, Paths } from '../paths.ts'

/** Why a command should ask, or nothing. It finishes the sentence "This asks because it …". */
export type Reason = string | undefined

/** What the commands of a text did so far. The ones after them depend on it: `git switch main && git push`. */
export type State = {
  /** The branch each folder is on, and the one of before, for `git switch -`. */
  readonly branches: Map<string, { readonly now: string | undefined; readonly before: string | undefined }>
  /** The tags it makes. */
  readonly tags: Set<string>
  /** The worktrees it makes. */
  readonly made: Set<string>
  /** The variables that hold a login token. */
  readonly tokens: ReadonlySet<string>
  /** The variables that hold the number of a program it looked for, as in `PID=$(pgrep node)`. */
  readonly finds: ReadonlySet<string>
}

export type Context = {
  readonly paths: Paths
  readonly git: Git
  /** The folder the session works in. */
  readonly session: string
  /** Commands a repository added to the list, such as `pnpm cli prod`. */
  readonly commands: ReadonlyArray<string>
  /** Known before the command: HOME, TMPDIR. */
  readonly variables: Variables
  readonly state?: State
  /** Whether it runs inside a container, whose files and names are its own. */
  readonly container?: boolean
}

export type Call = {
  /** The program's name, without its folder and in small letters. */
  readonly name: string
  /** What follows the program. */
  readonly words: ReadonlyArray<Word>
  readonly command: Command
  /** The commands whose output it reads, in order: the `git ls-files` of `git ls-files | xargs rm`. */
  readonly pipe: ReadonlyArray<Command>
  /** The command that reads its output. */
  readonly next: Command | undefined
  /** The folder it runs in, or nothing when it can't be known. */
  readonly folder: string | undefined
  readonly context: Context
  /** The risk of a command that this one starts, given by its words. */
  readonly run: (words: ReadonlyArray<Word>, changes?: Changes) => Promise<Reason>
  /** The risk of a text that this one runs as a shell would. */
  readonly read: (text: string) => Promise<Reason>
}

/** How a command that another one starts differs from it. */
export type Changes = {
  readonly folder?: string | undefined
  readonly context?: Context
  /** The files its words name were already looked at, or aren't files. */
  readonly namesSeen?: boolean
}

export type Check = (call: Call) => Reason | Promise<Reason>

export type Options = {
  /** The words that aren't options or their values. */
  readonly rest: ReadonlyArray<Word>
  readonly has: (...names: string[]) => boolean
  readonly value: (...names: string[]) => Word | undefined
}

/** Splits options from the rest. `valued` names the ones followed by a value: `-C --dir`. */
export const optionsOf = (words: ReadonlyArray<Word>, valued = ''): Options => {
  const takes = new Set(valued.split(' ').filter(Boolean))
  const found = new Map<string, Word | undefined>()
  const rest: Word[] = []
  for (let i = 0; i < words.length; i++) {
    const { text } = words[i]!
    if (text === '--') {
      rest.push(...words.slice(i + 1))
      break
    }
    if (text.startsWith('--') || (text.startsWith('-') && takes.has(text))) {
      const equals = text.indexOf('=')
      if (equals !== -1) found.set(text.slice(0, equals), { ...words[i]!, text: text.slice(equals + 1) })
      else found.set(text, takes.has(text) ? words[++i] : undefined)
    } else if (text.startsWith('-') && text.length > 1) {
      found.set(text, undefined)
      for (let at = 1; at < text.length; at++) {
        const name = `-${text[at]}`
        if (!takes.has(name)) found.set(name, undefined)
        else {
          const value = text.slice(at + 1).replace(/^=/, '')
          found.set(name, value === '' ? words[++i] : { ...words[i]!, text: value })
          break
        }
      }
    } else rest.push(words[i]!)
  }
  return {
    rest,
    has: (...names) => names.some(name => found.has(name)),
    value: (...names) => names.map(name => found.get(name)).find(value => value !== undefined),
  }
}

/** The command a wrapper starts: what follows its own options. */
export const innerOf = (words: ReadonlyArray<Word>, valued = ''): ReadonlyArray<Word> => {
  const takes = new Set(valued.split(' ').filter(Boolean))
  let i = 0
  while (i < words.length && words[i]!.text.startsWith('-') && words[i]!.text !== '-') {
    if (words[i]!.text === '--') return words.slice(i + 1)
    i += takes.has(words[i]!.text) ? 2 : 1
  }
  return words.slice(i)
}

export const textsOf = (words: ReadonlyArray<Word>) => words.map(({ text }) => text)

// `-h` and `--version` are also options of other commands: `psql -h localhost`, `helm upgrade --version 1.2`.
export const isHelp = (words: ReadonlyArray<Word>) =>
  words.some(({ text }) => text === '--help') ||
  words.at(-1)?.text === '-h' ||
  /^(?:help|version|--version|-V)$/.test(words[0]?.text ?? '')

/** It only says what it would do. */
export const isTrial = (words: ReadonlyArray<Word>) =>
  words.some(({ text }) => /^--dry-run(?:=|$)/.test(text))

export const first = async <A>(
  items: ReadonlyArray<A>,
  check: (item: A) => Reason | Promise<Reason>,
): Promise<Reason> => {
  for (const item of items) {
    const reason = await check(item)
    if (reason !== undefined) return reason
  }
  return undefined
}

const SERIOUS =
  /(?:^|[^a-z])(?:deploy|deployment|release|publish|promote|prod|production|destroy|teardown|wipe|nuke|reset|purge|rollback|drop|truncate|fresh)(?:[^a-z]|$)/i
const HARMLESS =
  /^(?:build|check|dev|dry|lint|plan|preview|serve|start|test|typecheck|validate|verify)(?:[^a-z]|$)|[._-](?:test|spec)$/i
const SCRIPT = /\.(?:[cm]?[jt]sx?|sh|bash|zsh|py|rb|pl|php|exs?)$/

/** A script, a `make` target or a file whose name says that it deploys, publishes or wipes something. */
export const named = (name: string | undefined): Reason => {
  const parts = name?.replace(SCRIPT, '').split('/') ?? []
  // `scripts/deploy/index.mjs`
  const plain = parts.length > 1 && /^(?:index|main)$/.test(parts.at(-1)!) ? parts.at(-2) : parts.at(-1)
  return plain !== undefined && SERIOUS.test(plain) && !HARMLESS.test(plain)
    ? `runs a script called ${name}`
    : undefined
}
