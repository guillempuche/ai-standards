// Opening, changing and deleting files, whichever program does it.

import { type Command, type Word, word } from '../command.ts'
import type { Paths } from '../paths.ts'
import { type Call, type Context, first, optionsOf, type Reason, textsOf } from './call.ts'

const DEVICE = /^\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)$/

/** A file that another command finds, as in `grep -l a src | xargs sed`: `src/$(found)`. Only its folder is known. */
export const FOUND = '$(found)'

/** The part of a path before its first pattern: `src/*.ts` changes something in `src`. */
const beforePattern = (path: string) => path.slice(0, path.search(/[*?[{]/)).replace(/[^/]*$/, '') || '.'

/** `a.{js,ts}` is two names. */
const spread = (found: Word): ReadonlyArray<Word> => {
  const braces = found.glob ? /\{([^{}]*,[^{}]*)\}/.exec(found.text) : null
  if (braces === null) return [found]
  const end = braces.index + braces[0].length
  return braces[1]!.split(',').flatMap(part => {
    const text = found.text.slice(0, braces.index) + part + found.text.slice(end)
    return spread({ ...found, text, glob: /[*?[{]/.test(text) })
  })
}

// One part of a path as a pattern: `*`, `?` and `[ab]`.
const patternOf = (part: string) => {
  const source = part
    .replace(/[.+^$()|\\{}]/g, '\\$&')
    .replace(/\[!/g, '[^')
    .replace(/\*+/g, '.*')
    .replace(/\?/g, '.')
  try {
    // A shell leaves hidden files out of `*`.
    return new RegExp(part.startsWith('.') ? `^${source}$` : `^(?!\\.)${source}$`)
  } catch {
    return /^/
  }
}

const MAX_FILES = 1000

/** The files that a pattern such as `.env*` stands for now. */
const filesOf = (pattern: string, folder: string | undefined, paths: Paths): ReadonlyArray<string> => {
  const start = paths.follow(folder, beforePattern(pattern))
  if (start === undefined) return []
  const parts = pattern
    .slice(pattern.slice(0, pattern.search(/[*?[{]/)).lastIndexOf('/') + 1)
    .split('/')
    .filter(Boolean)
  let found = [start]
  for (const part of parts) {
    const name = patternOf(part)
    found = found
      .flatMap(at => paths.namesIn(at).flatMap(each => (name.test(each) ? [`${at}/${each}`] : [])))
      .slice(0, MAX_FILES)
  }
  return found
}

/**
 * Where a word of a command points. Nothing when that can't be told. In `logs/run-$i.txt` the name isn't known, but
 * the folder is.
 */
const placeOf = ({ text, open, glob }: Word, folder: string | undefined, paths: Paths) =>
  open && /^[$`~]/.test(text) ? undefined : paths.follow(folder, glob ? beforePattern(text) : text)

const isInside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`)

const groupOf = async (path: string, { paths, state }: Pick<Context, 'paths' | 'state'>) =>
  state && [...state.made].some(folder => isInside(path, folder)) ? 'own' : paths.groupOf(path)

/** Why changing this path should ask, when it isn't the repository's. */
export const changingOutside = async (
  target: Word,
  folder: string | undefined,
  context: Context,
): Promise<Reason> => {
  const path = placeOf(target, folder, context.paths)
  if (path === undefined)
    return target.text === FOUND
      ? "changes files it can't tell, which another command finds"
      : `changes a file it can't tell: ${target.text}`
  return (await groupOf(path, context)) === 'own'
    ? undefined
    : `changes something outside the repository: ${context.paths.show(path)}`
}

/** Why changing this path should ask: it isn't the repository's, or it is a file to be careful with. */
export const changing = (target: Word, folder: string | undefined, context: Context): Promise<Reason> =>
  first(spread(target), async each => {
    const { paths } = context
    if (DEVICE.test(each.text)) return undefined
    const outside = await changingOutside(each, folder, context)
    const path = placeOf(each, folder, paths)
    if (outside !== undefined || path === undefined) return outside
    if (paths.isSecret(path) && paths.exists(path)) return `changes a file with secrets: ${paths.show(path)}`
    if (await paths.isRule(path)) return `changes how agents or checks behave: ${paths.show(path)}`
    return each.glob && !each.open
      ? first(filesOf(each.text, folder, paths), file => changing(word(file), undefined, context))
      : undefined
  })

export const changingAll = (targets: ReadonlyArray<Word>, { folder, context }: Call) =>
  first(targets, target => changing(target, folder, context))

/** Why opening this path should ask. A path that can't be told is left to run. */
export const reading = async (
  path: string | undefined,
  context: Context,
  namesOnly = false,
): Promise<Reason> => {
  const { paths } = context
  if (path === undefined) return undefined
  if (!namesOnly && paths.isSecret(path)) return `opens a file with secrets: ${paths.show(path)}`
  return (await groupOf(path, context)) === 'private'
    ? `opens a private folder: ${paths.show(path)}`
    : undefined
}

/** The same for a word of a command, which can stand for several files. */
export const readingWord = (
  target: Word,
  folder: string | undefined,
  context: Context,
  namesOnly = false,
): Promise<Reason> =>
  first(spread(target), async each => {
    const reason = await reading(placeOf(each, folder, context.paths), context, namesOnly)
    if (reason !== undefined || !each.glob || each.open || namesOnly) return reason
    return first(filesOf(each.text, folder, context.paths), file => reading(file, context))
  })

// Folders that a build makes again. Only when git ignores them, so a real folder called `build` asks.
const BUILT =
  /^(?:\.?(?:build|cache|next|nuxt|output|parcel-cache|svelte-kit|turbo|vite|wrangler)|coverage|dist|node_modules|out|playwright-report|storybook-static|target|test-results|tmp|\.venv|__pycache__)$/

const isBuilt = async (
  found: ReadonlyArray<string>,
  folder: string | undefined,
  { git }: Context,
): Promise<boolean> => {
  if (folder === undefined || found.length === 0) return false
  const inside = found.map(path => (isInside(path, folder) ? path.slice(folder.length + 1) : path))
  if (
    !inside.every(path =>
      path
        .toLowerCase()
        .split('/')
        .some(part => BUILT.test(part)),
    )
  )
    return false
  const ignored = await git(folder, ['check-ignore', '--', ...found])
  return ignored?.trim().split('\n').length === found.length
}

export const deleting = (
  targets: ReadonlyArray<Word>,
  recursive: boolean,
  { folder, context }: Call,
): Promise<Reason> => {
  const { paths } = context
  return first(targets.flatMap(spread), async target => {
    const { text, open, glob } = target
    const path = placeOf(target, folder, paths)
    // What is left when the shell fills in nothing: with `$X` empty, `rm -r /tmp/$X` deletes `/tmp`.
    const least =
      path === undefined ? undefined : paths.follow(folder, text.replace(/[$`*?[{].*$/s, '') || '.')
    if (path !== undefined && least !== undefined && paths.isTemporary(path)) {
      return paths.isTemporaryRoot(least)
        ? `deletes the temporary files of other programs: ${text}`
        : undefined
    }
    if (text.includes(FOUND)) return 'deletes the files that another command finds'
    if (path === undefined || (open && recursive)) return `deletes something it can't tell: ${text}`
    if (glob) {
      const found = filesOf(text, folder, paths)
      if (found.length === 0 || (await isBuilt(found, folder, context))) return undefined
      return (await changing(target, folder, context)) ?? `deletes every file that matches ${text}`
    }
    const reason = await changing(target, folder, context)
    if (reason !== undefined || !recursive || !paths.exists(path)) return reason
    return (await isBuilt([path], folder, context))
      ? undefined
      : `deletes a folder and everything in it: ${paths.show(path)}`
  })
}

/** Programs that only leave out some of the lines they read. */
const FILTERS = /^(?:e?grep|rg|sort|uniq|head|tail|sed|awk|tr|cut|cat|tee)$/

/**
 * What the lines of a pipe are, when they are files: `src/$(found)` for `grep -l a -r src | sort`. Nothing when they
 * can be anything else.
 */
export const listing = (pipe: ReadonlyArray<Command>): string | undefined => {
  for (const { words } of pipe.toReversed()) {
    const name = words[0]?.text.split('/').at(-1) ?? ''
    const { rest, has } = optionsOf(
      words.slice(1),
      '-e -f -m -A -B -C -g --glob --include --exclude --exclude-dir -t --type -d --delimiter',
    )
    const sub = rest[0]?.text
    let roots: ReadonlyArray<Word> | undefined
    if (name === 'git') {
      const lists =
        sub === 'ls-files' ||
        (sub === 'grep' && has('-l', '--files-with-matches')) ||
        (sub === 'diff' && has('--name-only'))
      roots = lists && !has('-C') ? [] : undefined
    } else if (name === 'find') {
      const end = words.findIndex(({ text }, i) => i > 0 && /^[-(!]/.test(text))
      roots = words.slice(1, end === -1 ? words.length : end)
    } else if (name === 'fd' || name === 'fdfind') roots = rest.slice(1)
    else if (name === 'ls') roots = rest.length === 0 ? [] : undefined
    else if (/^(?:e?grep|rg)$/.test(name) && has('-l', '-L', '--files-with-matches', '--files'))
      roots = has('--files') ? rest : rest.slice(1)
    else if (FILTERS.test(name)) continue
    if (roots === undefined || roots.some(({ open }) => open)) return undefined
    const folders = roots.map(({ text, glob }) => (glob ? beforePattern(text) : text).replace(/\/$/, ''))
    if (folders.length === 1) return `${folders[0]}/${FOUND}`
    return folders.some(text => /^[/~]|\.\./.test(text)) ? undefined : `./${FOUND}`
  }
  return undefined
}

/** The text a command reads from the one before it: the SQL of `echo "select 1" | psql`. */
export const inputFrom = (pipe: ReadonlyArray<Command>): string | undefined => {
  const before = pipe.at(-1)
  const [program, ...words] = before?.words ?? []
  if (program?.text === 'cat' && words.length === 0) return before!.input
  if (program?.text !== 'echo' && program?.text !== 'printf') return undefined
  return words.some(({ open }) => open)
    ? undefined
    : textsOf(words)
        .filter(text => !/^-[neE]+$/.test(text))
        .join(' ')
}
