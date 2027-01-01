// git, GitHub and GitLab: what loses work, what others see, and what switches the checks off.

import { type Word, word } from '../command.ts'
import type { Git } from '../paths.ts'
import {
  type Call,
  type Check,
  type Context,
  first,
  isHelp,
  optionsOf,
  type Reason,
  textsOf,
} from './call.ts'
import { changing, changingAll, reading } from './files.ts'

export const GIT_READS = new Set(
  'annotate blame cat-file check-attr check-ignore check-ref-format cherry count-objects describe diff diff-files diff-index diff-tree difftool fetch for-each-ref fsck grep hash-object help interpret-trailers log ls-files ls-remote ls-tree merge-base merge-tree name-rev range-diff rerere rev-list rev-parse shortlog show show-branch show-ref status var verify-commit verify-tag version whatchanged'.split(
    ' ',
  ),
)
const CHANGES = new Set(
  'add am apply archive bisect branch checkout checkout-index cherry-pick clean clone commit commit-graph config filter-branch filter-repo format-patch gc init lfs maintenance merge merge-file mergetool mv notes pack-refs prune pull push read-tree rebase reflog remote repack replace reset restore revert rm sparse-checkout stash submodule subtree switch symbolic-ref tag update-index update-ref worktree write-tree'.split(
    ' ',
  ),
)
const RUNS_PROGRAMS =
  /^(?:alias\.|core\.(?:hookspath|sshcommand|fsmonitor|askpass|gitproxy|worktree)|credential|include|includeif|url\..*insteadof|.*\.(?:helper|cmd|command|driver|process|clean|smudge|textconv|program|uploadpack|receivepack|vcs|proxy))/i
const MAIN_BRANCH = /^(?:main|master|trunk|develop|production|prod|staging|release.*|gh-pages)$/i

/** Variables that change which programs git runs, or that switch its hooks off. */
export const GIT_VARIABLE =
  /^(?:GIT_(?:DIR|WORK_TREE|SSH|SSH_COMMAND|CONFIG\w*|EXTERNAL_DIFF)|LEFTHOOK\w*|HUSKY\w*)$/

const DROPS = 'drops changes that are not committed'
const UNCHECKED = 'commits without the checks'
const PROGRAMS = 'changes what programs or hooks git runs'

/** The branch a folder is on, after what the commands before did. */
const branchOf = async (folder: string, { git, state }: Context): Promise<string | undefined> =>
  state?.branches.has(folder)
    ? state.branches.get(folder)!.now
    : (await git(folder, ['symbolic-ref', '--short', '-q', 'HEAD']))?.trim() || undefined

// Where `git push` without a branch goes, from the settings on this machine, without asking the server.
const pushedBranch = async (
  current: string | undefined,
  remote: string,
  folder: string,
  git: Git,
): Promise<string | undefined> => {
  if (!current) return undefined
  const settings = (await git(folder, ['config', '--get-regexp', '^(push|remote)\\.'])) ?? ''
  const setting = (name: string) =>
    settings
      .split('\n')
      .filter(line => line.toLowerCase().startsWith(`${name.toLowerCase()} `))
      .at(-1)
      ?.slice(name.length + 1)
  if (setting('push.followtags') === 'true' || setting(`remote.${remote}.mirror`) === 'true') return undefined
  const usual = ['simple', 'current', undefined].includes(setting('push.default')?.toLowerCase())
  if (usual && setting(`remote.${remote}.push`) === undefined) return current
  const target = (await git(folder, ['rev-parse', '--abbrev-ref', `${current}@{push}`]))?.trim()
  return target?.startsWith(`${remote}/`) ? target.slice(remote.length + 1) : undefined
}

const push = async (
  words: ReadonlyArray<Word>,
  folder: string | undefined,
  context: Context,
): Promise<Reason> => {
  const { git, state } = context
  const { rest, has } = optionsOf(words, '-o --push-option --repo --receive-pack --exec')
  if (has('--dry-run') || (has('-n') && !has('--no-verify'))) return undefined
  if (has('-f', '--force', '--force-with-lease', '--force-if-includes')) return 'force-pushes'
  if (has('-d', '--delete', '--prune')) return 'deletes a branch on the server'
  if (has('--tags', '--follow-tags')) return 'pushes tags'
  if (has('--all', '--branches', '--mirror')) return 'pushes every branch'
  if (has('--no-verify')) return 'pushes without the checks'
  if (has('--repo', '--receive-pack', '--exec')) return 'pushes in an unusual way'
  if (rest.some(({ open, glob }) => open || glob) || folder === undefined)
    return "pushes somewhere it can't tell"
  const remotes = ((await git(folder, ['remote'])) ?? '').split('\n').filter(Boolean)
  const branch = await branchOf(folder, context)
  const own = branch
    ? ((await git(folder, ['config', `branch.${branch}.pushRemote`])) ??
      (await git(folder, ['config', 'remote.pushDefault'])) ??
      (await git(folder, ['config', `branch.${branch}.remote`])))
    : undefined
  const remote = rest[0]?.text ?? own?.trim() ?? (remotes.length === 1 ? remotes[0]! : 'origin')
  if (!remotes.includes(remote)) return `pushes to ${remote}, which isn't a remote of this repository`
  const main = (await git(folder, ['symbolic-ref', '--short', '-q', `refs/remotes/${remote}/HEAD`]))
    ?.trim()
    .slice(remote.length + 1)
  const exists = async (ref: string) =>
    (await git(folder, ['rev-parse', '-q', '--verify', ref])) !== undefined
  const refs = rest.length > 1 ? textsOf(rest.slice(1)) : [undefined]
  return first(refs, async ref => {
    if (ref?.startsWith('+')) return 'force-pushes'
    if (ref?.startsWith(':')) return 'deletes a branch on the server'
    if (ref === 'tag' || ref?.includes('refs/tags/')) return 'pushes tags'
    const written = ref?.split(':').at(-1)
    const target =
      written === undefined || (written === 'HEAD' && !ref!.includes(':'))
        ? ref === undefined
          ? await pushedBranch(branch, remote, folder, git)
          : branch
        : written
    const name = target?.replace(/^refs\/heads\//, '')
    if (!name) return "pushes somewhere it can't tell"
    if (name === main || MAIN_BRANCH.test(name)) return `pushes to ${name}`
    if (ref === undefined || ref === 'HEAD' || ref.includes(':') || name === branch) return undefined
    // `git push origin v1.2` sends the tag when there is no branch with that name.
    if (state?.tags.has(name) || (await exists(`refs/tags/${name}`))) return 'pushes tags'
    return /^v?\d+\.\d/.test(name) && !(await exists(`refs/heads/${name}`)) ? 'pushes tags' : undefined
  })
}

const VALUED: Readonly<Record<string, string>> = {
  branch: '-u --set-upstream-to --sort --format --contains --merged',
  checkout: '-b -B --orphan',
  commit: '-m --message -F --file -C -c --author --date --fixup --squash -t --template',
  rebase: '-x --exec --onto -X -s',
  switch: '-c -C --orphan',
  tag: '-m --message -F --file -u --local-user --sort --format',
  worktree: '-b -B --reason',
}

const change = async (sub: string, words: ReadonlyArray<Word>, call: Call): Promise<Reason> => {
  const { folder, context } = call
  const { git, paths } = context
  // `-uno` says what to show, and isn't `-n`.
  const given = sub === 'commit' ? words.filter(({ text }) => !/^-u(?:no|normal|all)$/.test(text)) : words
  const { rest, has, value } = optionsOf(given, VALUED[sub])
  const what = rest[0]?.text
  if (sub !== 'push' && has('--no-verify')) return UNCHECKED
  switch (sub) {
    case 'push':
      return push(words, folder, context)
    case 'commit':
      return has('-n') ? UNCHECKED : undefined
    case 'add':
      return first(rest, ({ text, open }) => {
        const path = open ? undefined : paths.follow(folder, text)
        return path !== undefined && paths.isSecret(path) && paths.exists(path)
          ? `puts a file with secrets in git: ${paths.show(path)}`
          : undefined
      })
    case 'reset':
      return has('--hard', '--merge', '--keep') ? DROPS : undefined
    case 'clean':
      return has('-n', '--dry-run') ? undefined : 'deletes files that git does not keep'
    case 'checkout': {
      if (has('-f', '--force')) return DROPS
      if (has('-B')) return 'moves a branch'
      if (has('-b', '--orphan')) return undefined
      const files =
        words.some(({ text }) => text === '--') ||
        rest.length > 1 ||
        has('-p', '--patch', '--ours', '--theirs', '--pathspec-from-file')
      if (files) return DROPS
      if (rest[0]?.open) return "may drop changes: it can't tell a branch from a file"
      const path = what === undefined ? undefined : paths.follow(folder, what)
      const isFile = what === '.' || (path !== undefined && paths.exists(path))
      if (!isFile || folder === undefined) return undefined
      return what !== '.' &&
        (await git(folder, ['rev-parse', '-q', '--verify', `refs/heads/${what}`])) !== undefined
        ? undefined
        : DROPS
    }
    case 'switch':
      if (has('-f', '--force', '--discard-changes')) return DROPS
      return has('-C', '--force-create') ? 'moves a branch' : undefined
    case 'restore':
      return has('-S', '--staged') && !has('-W', '--worktree') ? undefined : DROPS
    case 'stash':
      return what === 'drop' || what === 'clear' ? 'drops changes that were set aside' : undefined
    case 'branch':
      if (has('-D') || (has('-d', '--delete') && has('-f', '--force')))
        return 'deletes a branch, merged or not'
      return has('-f', '--force', '-M', '-C') ? 'moves a branch' : undefined
    case 'tag':
      if (has('-d', '--delete', '-f', '--force')) return 'deletes or moves a tag'
      if (what !== undefined && !has('-l', '--list')) context.state?.tags.add(what)
      return undefined
    case 'worktree': {
      if (what === 'remove' && has('-f', '--force')) return 'deletes a worktree with its changes'
      const made = what === 'add' && rest[1]?.open === false ? paths.follow(folder, rest[1].text) : undefined
      if (made !== undefined) context.state?.made.add(made)
      return undefined
    }
    case 'rm':
      if (has('-f', '--force')) return 'deletes files with changes that are not committed'
      return has('--cached') ? undefined : changingAll(rest, { ...call, folder })
    case 'mv':
      return changingAll(rest, { ...call, folder })
    case 'reflog':
      return what === 'expire' || what === 'delete' || what === 'drop'
        ? "deletes git's record of earlier commits"
        : undefined
    case 'gc':
      return has('--prune') ? "deletes git's record of earlier commits" : undefined
    case 'filter-branch':
    case 'filter-repo':
    case 'prune':
    case 'replace':
    case 'update-ref':
      return has('-n', '--dry-run') ? undefined : "rewrites the repository's history"
    case 'remote':
      return ['add', 'set-url', 'remove', 'rm', 'rename'].includes(what ?? '')
        ? 'changes where this repository is pushed'
        : undefined
    case 'config': {
      if (
        has('--get', '--get-all', '--get-regexp', '--get-urlmatch', '-l', '--list') ||
        what === 'get' ||
        what === 'list'
      )
        return undefined
      const names = what === 'set' || what === 'unset' ? rest.slice(1) : rest
      const removes =
        has('--unset', '--unset-all', '--remove-section', '--rename-section') || what === 'unset'
      if (names.length < 2 && !removes && !has('-e', '--edit')) return undefined
      if (has('--global', '--system', '-f', '--file')) return 'changes git for every repository'
      return RUNS_PROGRAMS.test(names[0]?.text ?? '') ? PROGRAMS : undefined
    }
    case 'rebase': {
      const script = value('-x', '--exec')
      return script && call.read(script.text)
    }
    case 'bisect':
      return what === 'run' ? call.run(rest.slice(1)) : undefined
    case 'submodule':
      return what === 'foreach' ? call.read(textsOf(rest.slice(1)).join(' ')) : undefined
    case 'subtree':
      return what === 'push' ? 'pushes to another repository' : undefined
    case 'symbolic-ref':
      return rest.length > 1 || has('-d', '--delete') ? 'moves a branch' : undefined
    default:
      return undefined
  }
}

/** The branch that a command leaves its folder on, for a `git push` after it. `-` is the branch of before. */
export const switchedTo = (
  sub: string,
  words: ReadonlyArray<Word>,
): { readonly to: string | undefined } | undefined => {
  const { rest, has, value } = optionsOf(words, '-b -B -c -C --orphan')
  const name = (branch: Word | undefined) => (branch === undefined || branch.open ? undefined : branch.text)
  if (sub === 'branch') return has('-m', '-M', '--move') ? { to: name(rest.at(-1)) } : undefined
  if (sub !== 'switch' && sub !== 'checkout') return undefined
  if (has('--detach', '-d')) return { to: undefined }
  return { to: name(value('-b', '-B', '-c', '-C', '--orphan') ?? rest[0]) }
}

// What only shows something, among the commands that can also change it.
const onlyReads = async (sub: string, words: ReadonlyArray<Word>, call: Call): Promise<boolean> => {
  const { rest } = optionsOf(words)
  const what = rest[0]?.text ?? ''
  switch (sub) {
    case 'config':
      return rest.length < 2 && (await change('config', words, call)) === undefined
    case 'stash':
    case 'notes':
    case 'worktree':
    case 'bisect':
    case 'submodule':
      return ['list', 'show', 'log', 'status', 'view'].includes(what)
    case 'branch':
    case 'tag':
    case 'remote':
    case 'reflog':
      return (
        (rest.length === 0 || ['show', 'get-url', 'exists'].includes(what)) &&
        !words.some(({ text }) => /^-[dDmMcCf]|^--(?:delete|move|copy|force)/.test(text))
      )
    case 'symbolic-ref':
      return rest.length < 2
    default:
      return false
  }
}

export const git: Check = async call => {
  const { context } = call
  const words = [...call.words]
  let { folder } = call
  if (call.command.assigns.some(([name]) => name === 'SKIP')) return UNCHECKED
  while (words[0]?.text.startsWith('-')) {
    const option = words.shift()!.text
    if (option === '-C') {
      const target = words.shift()
      folder = target === undefined || target.open ? undefined : context.paths.follow(folder, target.text)
    } else if (option === '-c' || option.startsWith('--config-env')) {
      const setting = option === '-c' ? words.shift()?.text : option.slice('--config-env='.length)
      if (RUNS_PROGRAMS.test(setting ?? '')) return PROGRAMS
    } else if (/^--(?:git-dir|work-tree|namespace|exec-path)\b/.test(option)) {
      if (!option.includes('=')) words.shift()
      folder = undefined
    }
  }
  const sub = words.shift()
  if (sub === undefined) return undefined
  if (sub.open) return "runs a git command it can't tell"
  if (words.some(({ text }) => /^--(?:upload-pack|receive-pack|ext-diff|open-files-in-pager)\b/.test(text)))
    return 'runs a program through git'
  const output = optionsOf(words, '--output').value('--output')
  if (output) return changing(output, folder, context)
  const inFolder = await reading(folder, context)
  if (inFolder) return inFolder
  if (GIT_READS.has(sub.text)) return undefined
  if (sub.text.startsWith('credential')) return 'prints or changes a saved password'
  if (!CHANGES.has(sub.text)) return `runs git ${sub.text}, which isn't one of git's usual commands`
  const here: Call = { ...call, folder }
  if (await onlyReads(sub.text, words, here)) return undefined
  if (sub.text === 'clone' || sub.text === 'init') {
    const { rest } = optionsOf(words, '-b --branch --depth -o --origin')
    const named = rest.length > (sub.text === 'clone' ? 1 : 0)
    if (!named && folder === undefined) return undefined
    return changing(named ? rest.at(-1)! : word('.'), folder, context)
  }
  const risk = await change(sub.text, words, here)
  if (risk !== undefined) return risk
  const switched = switchedTo(sub.text, words)
  if (switched !== undefined && folder !== undefined) {
    const now = await branchOf(folder, context)
    const to = switched.to === '-' ? context.state?.branches.get(folder)?.before : switched.to
    context.state?.branches.set(folder, { now: to, before: now })
  }
  if (folder === undefined) return "changes a repository it can't tell"
  return (await reading(folder, context)) ?? (await isOwn(folder, context))
}

const isOwn = async (folder: string, { paths, state }: Context): Promise<Reason> =>
  state?.made.has(folder) || (await paths.groupOf(folder)) === 'own'
    ? undefined
    : `changes another repository: ${paths.show(folder)}`

// ---- GitHub and GitLab

const HOST_READS: Readonly<Record<string, RegExp>> = {
  alias: /^list$/,
  attestation: /^verify$/,
  auth: /^status$/,
  browse: /.*/,
  cache: /^list$/,
  ci: /^(?:get|lint|list|status|trace|view)$/,
  config: /^(?:get|list)$/,
  extension: /^(?:list|search)$/,
  gist: /^(?:list|view)$/,
  'gpg-key': /^list$/,
  issue: /^(?:list|status|view)$/,
  label: /^list$/,
  mr: /^(?:approvers|create|diff|issues|list|view)$/,
  org: /^list$/,
  pipeline: /^(?:list|status|view)$/,
  pr: /^(?:checks|create|diff|list|status|view)$/,
  project: /^(?:.*-list|list|view)$/,
  release: /^(?:download|list|view)$/,
  repo: /^(?:clone|list|search|view)$/,
  ruleset: /^(?:check|list|view)$/,
  run: /^(?:download|list|view|watch)$/,
  search: /.*/,
  secret: /^list$/,
  'ssh-key': /^list$/,
  status: /.*/,
  variable: /^(?:get|list)$/,
  workflow: /^(?:list|view)$/,
}

const ON_SERVER = 'changes something on the server'

export const host: Check = async ({ name, words, command, folder, context }) => {
  if (isHelp(words)) return undefined
  const { rest, has, value } = optionsOf(
    words,
    '-R --repo -X --method -f --raw-field -F --field --input -H --header -q --jq -t --template --json -b --body -B --base --title -L --limit --hostname --head --state --search --author --label --interval -u --user',
  )
  const [group, verb] = textsOf(rest)
  if (rest[0]?.open || (rest[1]?.open && group !== 'api')) return `runs a ${name} command it can't tell`
  if (group === undefined) return undefined
  if (group === 'auth' && (verb === 'token' || has('--show-token'))) {
    // `TOKEN=$(gh auth token)` keeps it in the command, and `echo` checks that it isn't printed later.
    return command.into === undefined ? 'prints a login token' : undefined
  }
  if (group === 'api') {
    const method = value('-X', '--method')?.text.toUpperCase()
    if (verb === 'graphql')
      return words.some(
        ({ text, open }) =>
          /\bmutation\b/.test(text) || (open && /^query=/.test(text)) || /^query=@/.test(text),
      ) || has('--input')
        ? ON_SERVER
        : undefined
    const sends = has('-f', '--raw-field', '-F', '--field', '--input')
    return (method ?? (sends ? 'POST' : 'GET')) === 'GET' ? undefined : ON_SERVER
  }
  if ((group === 'pr' || group === 'mr') && verb === 'checkout')
    return "puts another person's code in this folder, with its own rules for agents"
  if (group === 'repo' && verb === 'set-default' && has('--view')) return undefined
  if (!HOST_READS[group]?.test(verb ?? ''))
    return `runs ${name} ${group}${verb ? ` ${verb}` : ''}, which others can see or which changes the repository on the server`
  if ((group === 'pr' || group === 'mr') && verb === 'create') {
    const other = value('-R', '--repo')?.text
    if (other === undefined) return undefined
    const urls =
      folder === undefined
        ? ''
        : ((await context.git(folder, ['config', '--get-regexp', '^remote\\..*\\.url$'])) ?? '')
    return urls.toLowerCase().includes(other.toLowerCase()) ? undefined : `opens a pull request in ${other}`
  }
  return undefined
}
