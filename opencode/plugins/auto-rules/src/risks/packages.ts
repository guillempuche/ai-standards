// Package managers: adding a package, running one that isn't installed, and starting a project's own programs.

import type { Word } from '../command.ts'
import {
  type Call,
  type Check,
  innerOf,
  isHelp,
  isTrial,
  named,
  optionsOf,
  type Reason,
  textsOf,
} from './call.ts'
import { isServerProgram } from './servers.ts'

const NEW_PACKAGE = 'installs or changes a package'
const PUBLISHES = 'publishes or changes a package that others install'
const LOGIN = 'changes or prints a login'

// Whether a program is installed in this project, so that running it downloads nothing.
const isInstalled = (program: string, { folder, context: { paths } }: Call) => {
  // `@biomejs/biome@2` is the package `@biomejs/biome`.
  const name = program.replace(/(?<=.)@[^/]*$/, '')
  for (
    let at = folder;
    at !== undefined;
    at = at.includes('/') && at.length > 1 ? at.slice(0, at.lastIndexOf('/')) : undefined
  ) {
    if (paths.exists(`${at}/node_modules/.bin/${name}`) || paths.exists(`${at}/node_modules/${name}`))
      return true
  }
  return false
}

const RUNNER = '-p --package -c --call -w --workspace --from --with --python'

/** `npx x`, `pnpm dlx x`, `uvx x`. */
export const runner = async (words: ReadonlyArray<Word>, call: Call): Promise<Reason> => {
  if (isHelp(words.slice(0, 1))) return undefined
  const inner = innerOf(words, RUNNER)
  const { has, value } = optionsOf(words.slice(0, words.length - inner.length), RUNNER)
  const script = value('-c', '--call')
  if (script) return call.read(script.text)
  const program = inner[0]
  if (program === undefined) return undefined
  const risk = await call.run(inner)
  if (risk !== undefined) return risk
  return has('--no-install', '--no') || isInstalled(program.text, call)
    ? undefined
    : `downloads and runs ${program.text}`
}

const VALUED =
  '-C --dir --filter -F --reporter --loglevel --workspace-concurrency --prefix -w --workspace --cwd --config --registry --omit --include --network-timeout --store-dir'

export const javascript: Check = async call => {
  const { name, words } = call
  // `-w` is `--workspace-root` in pnpm, and takes nothing.
  const valued = name === 'pnpm' ? VALUED.replace(' -w', '') : VALUED
  const all = optionsOf(words, valued)
  const at = all.value('-C', '--dir', '--prefix', '--cwd')
  const folder =
    at === undefined ? call.folder : at.open ? undefined : call.context.paths.follow(call.folder, at.text)
  const here: Call = { ...call, folder, run: (inner, changes) => call.run(inner, { folder, ...changes }) }
  const sub = all.rest[0]
  if (sub === undefined) return undefined
  if (sub.open) return `runs a ${name} command it can't tell`
  const after = words.slice(words.indexOf(sub) + 1)
  const { rest: more, has } = optionsOf(after, valued)
  const what = more[0]?.text
  switch (sub.text) {
    case 'i':
    case 'install':
    case 'ci':
    case 'install-clean':
      return more.length > 0 ? NEW_PACKAGE : undefined
    case 'add':
    case 'remove':
    case 'rm':
    case 'un':
    case 'uninstall':
    case 'up':
    case 'update':
    case 'upgrade':
    case 'link':
    case 'approve-builds':
    case 'approve':
    case 'self-update':
      return NEW_PACKAGE
    case 'audit':
      return what === 'fix' || has('--fix') ? NEW_PACKAGE : undefined
    case 'publish':
    case 'unpublish':
      return isTrial(after) ? undefined : PUBLISHES
    case 'deprecate':
    case 'dist-tag':
    case 'owner':
    case 'access':
      return PUBLISHES
    case 'login':
    case 'logout':
    case 'adduser':
    case 'token':
      return LOGIN
    case 'config':
    case 'set':
      return sub.text === 'set' || ['set', 'delete', 'rm', 'edit'].includes(what ?? '')
        ? `changes ${name}'s settings`
        : undefined
    case 'dlx':
    case 'x':
    case 'create':
      return runner(after, here)
    case 'init':
      return more.length > 0 ? `downloads and runs create-${what}` : undefined
    case 'exec':
      return name === 'npm' ? runner(after, here) : here.run(innerOf(after, '-c --shell-mode'))
    case 'run':
    case 'run-script': {
      const script = more[0]
      if (script === undefined) return undefined
      if (script.open) return "runs a script it can't tell"
      const inner = after.slice(after.indexOf(script)).filter(({ text }) => text !== '--')
      // `npm run wrangler -- deploy`: a script called like the program that it starts.
      return named(script.text) ?? (isServerProgram(script.text) ? here.run(inner) : undefined)
    }
    case 'deploy':
      return 'deploys'
    case 'global':
      return ['add', 'remove', 'upgrade'].includes(what ?? '') ? NEW_PACKAGE : undefined
    case 'workspace':
      // `yarn workspace web add x`
      return name === 'yarn' ? javascript({ ...here, words: after.slice(1) }) : undefined
    case 'workspaces':
      return more.map(({ text }) => named(text)).find(Boolean)
    default:
      // `pnpm wrangler deploy` and `yarn release`: a program of the project, or one of its scripts.
      return name === 'npm' ? undefined : (named(sub.text) ?? here.run([sub, ...after]))
  }
}

const READS_PACKAGES =
  /^(?:audit|cat|check|cleanup|config|deps|desc|doctor|download|env|fetch|freeze|home|info|inspect|leaves|list|log|ls|metadata|options|outdated|policy|query|search|services|shellenv|show|tree|uses|why)$/
/** The machine's own: `brew`, `apt`. */
export const installer: Check = ({ words }) => {
  const { rest } = optionsOf(words)
  const sub = rest[0]?.text
  if (isHelp(words) || sub === undefined || words[0]!.text.startsWith('--')) return undefined
  if (sub === 'services' && !/^(?:list|info)$/.test(rest[1]?.text ?? 'list'))
    return "changes this machine's settings or services"
  return READS_PACKAGES.test(sub) ? undefined : NEW_PACKAGE
}

// `pip install .` and `go install ./cmd/app` install this project.
const isHere = (what: string | undefined) => what === undefined || /^\.{1,2}(?:\/|$)/.test(what)

export const python: Check = call => {
  const { rest, has } = optionsOf(call.words, '-r --requirement -e --editable --python')
  const [sub, next, what] = textsOf(rest)
  const fromList = has('-r', '--requirement', '-e', '--editable')
  if (call.name === 'uv') {
    if (sub === 'run')
      return call.run(innerOf(call.words.slice(1), '--with --python --project --group --extra --directory'))
    if (sub === 'tool')
      return next === 'run' ? runner(call.words.slice(2), call) : next === 'list' ? undefined : NEW_PACKAGE
    if (sub === 'publish') return isTrial(call.words) ? undefined : PUBLISHES
    if (sub === 'pip')
      return ['install', 'uninstall', 'sync'].includes(next ?? '') && !fromList && !isHere(what)
        ? NEW_PACKAGE
        : undefined
    return sub === 'add' || sub === 'remove' || sub === 'self' ? NEW_PACKAGE : undefined
  }
  return ['install', 'uninstall'].includes(sub ?? '') && !fromList && !isHere(next) ? NEW_PACKAGE : undefined
}

const ADDS = /^(?:add|get|install|remove|require|uninstall|update|upgrade)$/
/** The package managers of other languages, which are alike: `cargo add x`, `composer require x`, `bundle exec x`. */
export const toolchain: Check = call => {
  const { name, words } = call
  const { rest } = optionsOf(words, '-C --manifest-path -p --package --project --directory')
  const [sub, what, last] = textsOf(rest)
  if (sub === 'publish' || sub === 'yank' || sub === 'push' || sub === 'owner')
    return isTrial(words) ? undefined : PUBLISHES
  if (sub === 'login' || sub === 'logout') return LOGIN
  if (sub === 'exec' || sub === 'run') {
    // `cargo run` and `go run` start the project, and the others any program.
    if (/^(?:cargo|go|dotnet|flutter)$/.test(name)) return named(what)
    return call.run(innerOf(words.slice(words.findIndex(({ text }) => text === sub) + 1)))
  }
  // `dotnet add package x`, `flutter pub add x`
  if (/^(?:dotnet|flutter)$/.test(name))
    return (sub === 'add' && what === 'package') ||
      (sub === 'pub' && /^(?:add|remove|upgrade)$/.test(what ?? ''))
      ? NEW_PACKAGE
      : undefined
  // Without a name, `install` uses what the lockfile says.
  if (!ADDS.test(sub ?? '') || (sub === 'install' && (isHere(what) || name === 'bundle'))) return undefined
  return last === undefined && sub === 'get' && isHere(what) ? undefined : NEW_PACKAGE
}

const CHANGES_PROGRAMS = "changes this machine's programs"
export const nix: Check = call => {
  const { words, name } = call
  if (name === 'nix-env' || name === 'nix-collect-garbage' || name === 'nix-channel') return CHANGES_PROGRAMS
  const { rest, value } = optionsOf(words, '-c --command --profile --option --run')
  const script = value('--run')
  if (script) return call.read(script.text)
  const [sub, what] = textsOf(rest)
  if (sub === 'profile' || sub === 'upgrade-nix') return what === 'list' ? undefined : CHANGES_PROGRAMS
  if (sub === 'store') return ['delete', 'gc'].includes(what ?? '') ? CHANGES_PROGRAMS : undefined
  if (sub === 'flake' && what === 'update') return NEW_PACKAGE
  const at = words.findIndex(({ text }) => text === '-c' || text === '--command')
  if (at !== -1) return call.run(words.slice(at + 1))
  // `nix run .#deploy`
  return sub === 'run' ? named(what?.split('#').at(-1)) : undefined
}
