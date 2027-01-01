// Judges a whole command: what each part does, in the folder it runs in, after what the parts before it did.

import {
  type Command,
  MAX_ROUNDS,
  type Reading,
  readCommand,
  type Step,
  variablesOf,
  type Word,
  word,
} from '../command.ts'
import { matches } from '../rules.ts'
import {
  type Call,
  type Changes,
  type Context,
  first,
  named,
  optionsOf,
  type Reason,
  type State,
  textsOf,
} from './call.ts'
import { changing, inputFrom, listing, reading, readingWord } from './files.ts'
import { GIT_READS, GIT_VARIABLE, switchedTo } from './git.ts'
import { PROGRAMS, STARTS_OTHERS } from './programs.ts'

const MAX_DEPTH = 12

/** Files a command reads or writes with `<` and `>`. */
const redirecting = (command: Command, folder: string | undefined, context: Context) =>
  first(command.redirects, ({ op, to }) =>
    op === '<' ? readingWord(to, folder, context) : changing(to, folder, context),
  )

// ---- Files that a program opens because its words name them, whatever the program is

// These show a file's name, and not what is in it.
const NAMES_ONLY =
  /^(?:\[|basename|chmod|dirname|du|file|find|ls|mkdir|readlink|realpath|stat|test|touch|tree|type|which)$/
// The words of these aren't files, or are looked at by their own check.
const NOT_FILES =
  /^(?:claude|codex|docker|echo|export|false|gh|git|glab|kill|opencode|podman|printf|sleep|true)$/
const PATTERN_FIRST = /^(?:ack|ag|awk|e?grep|fgrep|gawk|gsed|jq|perl|rg|sed|yq)$/
const GIVES_PATTERN = ['-e', '-f', '--regexp', '--file', '--expression']
// What follows one of these isn't a file to open.
const BEFORE_TEXT = /^--(?:eval|print|message|env-file|exclude|exclude-dir|include|glob|iglob)$/
// The short ones depend on the program: `node -p 1+1` gives code, and `bat -p .env` a file.
const SHORT_BEFORE_TEXT: ReadonlyArray<readonly [programs: RegExp, options: RegExp]> = [
  [/^(?:bun|deno|node|php|python3?|ruby|tsx)$/, /^-[cemp]$/],
  [/^(?:ack|ag|e?grep|fgrep|rg)$/, /^-[egm]$/],
  [/^(?:g?sed|perl)$/, /^-e$/],
]

const opening = async ({ name, words, folder, context }: Call): Promise<Reason> => {
  const inFolder = await reading(folder, context)
  if (inFolder !== undefined) return inFolder
  if (NOT_FILES.test(name) || STARTS_OTHERS.test(name)) return undefined
  const namesOnly = NAMES_ONLY.test(name)
  let pattern = PATTERN_FIRST.test(name) && !optionsOf(words).has(...GIVES_PATTERN)
  // `jq --arg name value '.env' file`
  const skipped = new Set(
    words.flatMap(({ text }, i) =>
      /^--(?:arg|argjson|slurpfile|rawfile)$/.test(text) ? [i + 1, i + 2] : [],
    ),
  )
  for (const [i, { text, open, glob }] of words.entries()) {
    if (skipped.has(i) || text.includes('\n') || text.length > 1000 || /^\w+:\/\//.test(text)) continue
    const before = words[i - 1]?.text ?? ''
    const isText =
      BEFORE_TEXT.test(before) ||
      SHORT_BEFORE_TEXT.some(([programs, options]) => programs.test(name) && options.test(before))
    if (isText && !namesOnly) continue
    let path = text
    if (text.startsWith('-')) {
      if (!text.includes('=') || /^--(?:env-file|exclude|glob|include)/.test(text)) continue
      path = text.slice(text.indexOf('=') + 1)
    } else if (pattern) {
      pattern = false
      continue
    }
    if (path.startsWith('@')) path = path.slice(1)
    if (path === '') continue
    const reason = await readingWord({ text: path, open, glob }, folder, context, namesOnly)
    if (reason !== undefined) return reason
  }
  return undefined
}

// ---- One command

const SETS_VARIABLES = /^(?:env|export|declare|typeset|readonly)$/

type Place = {
  readonly folder: string | undefined
  readonly context: Context
  readonly pipe: ReadonlyArray<Command>
  readonly next: Command | undefined
  readonly depth: number
}

const riskOf = async (command: Command, place: Place, namesSeen = false): Promise<Reason> => {
  const { folder, context, pipe, next, depth } = place
  if (depth > MAX_DEPTH) return "runs a command it can't tell"
  if (!namesSeen) {
    const reason = await redirecting(command, folder, context)
    if (reason !== undefined) return reason
  }
  const [program, ...words] = command.words
  const sets = SETS_VARIABLES.test(program?.text.split('/').at(-1) ?? '') ? textsOf(words) : []
  const variable = [
    ...command.assigns.map(([name]) => name),
    ...sets.map(text => text.slice(0, Math.max(0, text.indexOf('=')))),
  ].find(name => GIT_VARIABLE.test(name))
  if (variable !== undefined) return `changes what programs or hooks git runs (${variable})`
  if (program === undefined) return undefined
  if (program.open || program.glob) return `runs a program it can't tell: ${program.text}`
  const name = program.text.split('/').at(-1)!.toLowerCase()

  const texts = textsOf(words)
  // The repository's own list: with and without options, and with the program as it is written.
  const plain = [name, ...texts.filter(text => !text.startsWith('-'))].join(' ')
  const ways = [plain, [name, ...texts].join(' '), [program.text, ...texts].join(' ').replace(/^\.\//, '')]
  const added = context.commands.find(pattern =>
    ways.some(way => matches(`${pattern.replace(/^\.\//, '')} *`, way)),
  )
  if (added !== undefined) return `is on this repository's own list: ${added}`

  const run = (inner: ReadonlyArray<Word>, changes: Changes = {}) =>
    riskOf(
      // What it writes was looked at above. What it reads can matter to the other: `env A=1 psql < x.sql`.
      { ...command, words: inner, redirects: command.redirects.filter(({ op }) => op === '<') },
      {
        ...place,
        folder: 'folder' in changes ? changes.folder : folder,
        context: changes.context ?? context,
        depth: depth + 1,
      },
      changes.namesSeen ?? false,
    )
  const read = (text: string) => riskOfText(text, folder, context, depth + 1)
  const call: Call = { name, words, command, pipe, next, folder, context, run, read }
  const check = Object.hasOwn(PROGRAMS, name) ? PROGRAMS[name] : undefined
  // A script by its path can be called `deploy.sh`.
  const reason = check ? await check(call) : /[/.]/.test(program.text) ? named(program.text) : undefined
  return reason ?? (namesSeen ? undefined : opening(call))
}

// ---- Commands that only show something

const ONLY_SHOWS =
  /^(?:\[|basename|cat|cd|cut|date|df|diff|dirname|du|echo|e?grep|false|file|head|jq|ls|nl|printf|pwd|readlink|realpath|rg|seq|sleep|sort|stat|tail|test|tr|tree|true|type|uniq|wc|which)$/

/** Whether all that a text does is show something, so that nobody has to look at it again. */
export const onlyShows = (text: string): boolean => {
  const steps = readCommand(text)?.filter(step => step.type === 'command')
  return (
    steps !== undefined &&
    steps.every(({ words, redirects }) => {
      const [program, sub] = textsOf(words)
      if (redirects.some(({ op, to }) => op !== '<' && to.text !== '/dev/null')) return false
      if (words.some(({ text }) => /^(?:-o|--output)/.test(text))) return false
      if (program === undefined) return true
      return program === 'git' ? GIT_READS.has(sub ?? '') : ONLY_SHOWS.test(program)
    })
  )
}

// ---- A whole text

export type Judged = { readonly words: string; readonly reason: Reason }

/** How a command is written, without its extra spaces: the same for OpenCode's parts and for ours. */
export const plainWords = (command: Command) =>
  command.words
    .map(({ text, source }) => source ?? text)
    .filter(text => text !== '')
    .join(' ')

const isInside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`)

/** What is known before the commands of a text: what its variables hold, and what some commands print. */
const readingFor = async (
  { git, paths, variables }: Context,
  text: string,
  folder: string | undefined,
  round: number,
): Promise<Reading> => {
  const ask = async (words: RegExp, args: ReadonlyArray<string>) =>
    folder !== undefined && words.test(text) ? (await git(folder, args))?.trim() || undefined : undefined
  const top = await ask(/--show-toplevel/, ['rev-parse', '--show-toplevel'])
  const branch = await ask(/--show-current|--abbrev-ref|symbolic-ref/, [
    'symbolic-ref',
    '--short',
    '-q',
    'HEAD',
  ])

  const folderAfter = (before: ReadonlyArray<Command>) => {
    let at = folder
    for (const { words } of before) {
      if (words[0]?.text === 'popd' || words[1]?.text === '-') at = words[0]?.text === 'cd' ? undefined : at
      else if (words[0]?.text === 'cd' || words[0]?.text === 'pushd')
        at = words[1] === undefined || words[1].open ? undefined : paths.follow(at, words[1].text)
    }
    return at
  }
  const branchAfter = (before: ReadonlyArray<Command>) => {
    const switched = before
      .filter(({ words }) => words[0]?.text === 'git')
      .map(({ words }) => switchedTo(words[1]?.text ?? '', words.slice(2)))
      .findLast(Boolean)
    return switched === undefined ? branch : switched.to === '-' ? undefined : switched.to
  }

  const outputOf = (commands: ReadonlyArray<Command>, before: ReadonlyArray<Command>) => {
    const [command] = commands
    if (command === undefined || commands.length > 1) return listing(commands)
    const [program, ...words] = command.words
    const args = textsOf(words)
    const name = program?.text.split('/').at(-1)
    switch (name) {
      case 'mktemp':
        return `${variables.get('TMPDIR') ?? '/tmp'}/new-temporary-file`
      case 'pwd':
        return folderAfter(before)
      case 'cat':
        return args.length === 0 ? command.input : undefined
      case 'dirname':
        return args.length === 1 ? args[0]!.replace(/\/?[^/]*$/, '') || '.' : undefined
      case 'basename': {
        const last = args[0]?.replace(/\/$/, '').split('/').at(-1)
        return args[1] !== undefined && last?.endsWith(args[1]) ? last.slice(0, -args[1].length) : last
      }
      case 'git': {
        const at = folderAfter(before)
        const asked = args.join(' ')
        if (at === undefined || folder === undefined || args[0] === '-C') return undefined
        // In a subfolder, the answer is the same.
        const same = at === folder || (top !== undefined && isInside(at, top))
        if (asked === 'rev-parse --show-toplevel') return same ? top : undefined
        if (
          /^(?:branch --show-current|rev-parse --abbrev-ref HEAD|symbolic-ref --short (?:-q )?HEAD)$/.test(
            asked,
          )
        )
          return same || isInside(at, folder) ? branchAfter(before) : undefined
        return listing(commands)
      }
      default:
        return listing(commands)
    }
  }
  return { outputOf, variables: variablesOf(text, variables, { outputOf, listed: listing, round }) }
}

const FINDS = /^(?:pgrep|pidof|lsof|ps)$/
const nameOf = (command: Command | undefined) => command?.words[0]?.text.split('/').at(-1) ?? ''

/** The variables that get a login token, or the number of a program that the text looks for. */
const heldIn = (steps: ReadonlyArray<Step>): Pick<State, 'tokens' | 'finds'> => {
  const tokens = new Set<string>()
  const finds = new Set<string>()
  let previous: Command | undefined
  for (const step of steps) {
    if (step.type === 'loop' && step.values.some(({ text }) => /\b(?:pgrep|pidof|lsof)\b/.test(text)))
      finds.add(step.name)
    if (step.type !== 'command') continue
    if (step.into !== undefined && /^(?:gh|glab) auth token/.test(textsOf(step.words).join(' ')))
      tokens.add(step.into)
    if (step.into !== undefined && FINDS.test(nameOf(step))) finds.add(step.into)
    if (nameOf(step) === 'read' && step.piped && FINDS.test(nameOf(previous)))
      for (const { text } of step.words.slice(1)) finds.add(text)
    previous = step
  }
  return { tokens, finds }
}

const judgeRound = async (
  text: string,
  folder: string | undefined,
  outer: Context,
  depth: number,
  whole: string,
  round: number,
): Promise<Judged[] | undefined> => {
  const known = await readingFor(outer, whole, folder, round)
  const steps = readCommand(text, known)
  if (steps === undefined || depth > MAX_DEPTH) return undefined
  const held = heldIn(steps)
  const state: State = {
    branches: outer.state?.branches ?? new Map(),
    tags: outer.state?.tags ?? new Set(),
    made: outer.state?.made ?? new Set(),
    tokens: new Set([...(outer.state?.tokens ?? []), ...held.tokens]),
    finds: new Set([...(outer.state?.finds ?? []), ...held.finds]),
  }
  const context: Context = { ...outer, state, variables: known.variables ?? outer.variables }

  const judged: Judged[] = []
  // Each part in brackets has its own folder and its own pipes.
  type Level = { at: string | undefined; back: (string | undefined)[]; pipe: Command[]; previous?: Command }
  const levels: Level[] = [{ at: folder, back: [], pipe: [] }]
  for (const [i, step] of steps.entries()) {
    const level = levels.at(-1)!
    if (step.type === 'enter') levels.push({ at: level.at, back: [], pipe: [] })
    else if (step.type === 'leave') levels.pop()
    else if (step.type === 'command') {
      level.pipe = step.piped && level.previous ? [...level.pipe, level.previous] : []
      level.previous = step
      const input = step.input ?? (step.piped ? inputFrom(level.pipe) : undefined)
      const next = steps.slice(i + 1).find(each => each.type === 'command')
      const place = {
        folder: level.at,
        context,
        pipe: level.pipe,
        next: next?.type === 'command' && next.piped ? next : undefined,
        depth,
      }
      judged.push({ words: plainWords(step), reason: await riskOf({ ...step, input }, place) })
      moveTo(step, level, context)
    }
  }
  return judged
}

// Follows `cd`, `pushd` and `popd`.
const moveTo = (
  { words: [program, target] }: Command,
  level: { at: string | undefined; back: (string | undefined)[] },
  { paths, variables }: Context,
) => {
  const name = program?.text
  if (name === 'popd' || (name === 'cd' && target?.text === '-')) {
    const from = level.at
    level.at = level.back.pop()
    if (name === 'cd') level.back.push(from)
  } else if (name === 'cd' || name === 'pushd') {
    const { text, open } = target ?? word(variables.get('HOME') ?? '$HOME')
    level.back.push(level.at)
    level.at = open || text === '$HOME' ? undefined : paths.follow(level.at, text)
  }
}

/**
 * Judges every command of a text in the folder it runs in, following each `cd`. Nothing when the text can't be read.
 * What is in a loop is judged once for each value.
 * @param whole the text that gives the variables their values, when `text` is only a part of it
 */
export const judge = async (
  text: string,
  folder: string | undefined,
  context: Context,
  depth = 0,
  whole = text,
): Promise<ReadonlyArray<Judged> | undefined> => {
  const judged = await judgeRound(text, folder, context, depth, whole, 0)
  const loops = readCommand(whole)?.flatMap(step => (step.type === 'loop' ? [step.values.length] : [])) ?? []
  const rounds = Math.min(Math.max(0, ...loops), MAX_ROUNDS)
  for (let round = 1; judged !== undefined && round < rounds; round++)
    judged.push(...((await judgeRound(text, folder, context, depth, whole, round)) ?? []))
  return judged
}

const riskOfText = async (
  text: string,
  folder: string | undefined,
  context: Context,
  depth: number,
): Promise<Reason> => {
  const judged = await judge(text, folder, context, depth)
  return judged === undefined
    ? "runs a command it can't read"
    : judged.find(({ reason }) => reason !== undefined)?.reason
}
