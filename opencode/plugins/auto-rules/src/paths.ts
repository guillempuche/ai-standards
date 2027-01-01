// Whose a path is, and whether it is one to be careful with: a file with secrets, or one that decides how
// agents and checks behave.

import { execFile } from 'node:child_process'
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

/** What git answers in a folder, or nothing when it fails. */
export type Git = (folder: string, args: ReadonlyArray<string>) => Promise<string | undefined>

// Without git's own variables (GIT_DIR, …), which would point every call at another repository.
const environment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))

export const runGit: Git = (folder, args) =>
  new Promise(done => {
    execFile(
      'git',
      ['-C', folder, ...args],
      { encoding: 'utf8', env: environment(), timeout: 5000 },
      (error, output) => done(error ? undefined : output),
    )
  })

/**
 * - `own`: the repository's checkouts, temporary folders and OpenCode's saved outputs.
 * - `readable`: other Git projects, skills, package stores and the system. Reading there is everyday.
 * - `private`: the rest of the home folder, other people's, and other disks.
 */
export type Group = 'own' | 'readable' | 'private'

export type Paths = {
  /** Where a path written in `folder` ends, links followed, or nothing when the folder isn't known. */
  readonly follow: (folder: string | undefined, path: string) => string | undefined
  readonly groupOf: (path: string) => Promise<Group>
  /** A folder that holds temporary files, and not something inside it. */
  readonly isTemporaryRoot: (path: string) => boolean
  readonly isTemporary: (path: string) => boolean
  /** Whether it decides how agents, hooks or checks behave in this repository. */
  readonly isRule: (path: string) => Promise<boolean>
  readonly isSecret: (path: string) => boolean
  readonly exists: (path: string) => boolean
  /** The names of what a folder holds. */
  readonly namesIn: (folder: string) => ReadonlyArray<string>
  /** Shorter, for a message. */
  readonly show: (path: string) => string
}

const inside = (path: string, folder: string) =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep)

/** Follows the links of the part of a path that exists. */
export const realPath = (path: string): string => {
  let known = path
  while (!existsSync(known) && dirname(known) !== known) known = dirname(known)
  try {
    return join(realpathSync.native(known), path.slice(known.length))
  } catch {
    return path
  }
}

// In the home folder: what agents and package managers keep there. Settings files aren't here: they can hold keys.
const READABLE_AT_HOME = [
  '.agents',
  '.claude/agents',
  '.claude/commands',
  '.claude/plugins',
  '.claude/skills',
  '.codex/worktrees',
  '.codex/agents',
  '.codex/skills',
  '.config/opencode/agents',
  '.config/opencode/commands',
  '.config/opencode/plugins',
  '.config/opencode/skills',
  '.bun',
  '.cache',
  '.cargo/env',
  '.cargo/registry',
  '.local/bin',
  '.local/share/mise',
  '.local/share/opencode/log',
  '.local/share/pnpm',
  '.local/state/nix',
  '.nix-profile',
  '.npm',
  '.nvm',
  '.opencode/bin',
  '.pnpm-store',
  '.rustup',
  '.t3/worktrees',
  'go/pkg',
  'Library/Caches',
  'Library/pnpm',
]

const SECRET_AT_HOME = [
  '.aws',
  '.azure',
  '.config/gcloud',
  '.config/gh',
  '.docker/config.json',
  '.gnupg',
  '.infisical',
  '.kube',
  '.netrc',
  '.npmrc',
  '.password-store',
  '.pypirc',
  '.ssh',
  '.local/share/opencode/auth.json',
  '.codex/auth.json',
  'Library/Keychains',
]
const PUBLIC_IN_SSH = /\.ssh\/(?:known_hosts.*|config|.*\.pub)$/

const EXAMPLE = /\.(?:example|sample|template|dist)$/
const SECRET_NAME =
  /^(?:\.env(?:\..+)?|\.dev\.vars(?:\..+)?|\.envrc\.local|\.pgpass|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)|client_secret.*\.json|service[-_]account.*\.json|credentials\.json|.+\.(?:pem|p8|p12|pfx|jks|keystore|kdbx|ppk))$/

const RULE_FILE =
  /(?:^|\/)(?:opencode\.jsonc?|agents(?:\.override|\.local)?\.md|claude(?:\.local)?\.md|gemini\.md|\.mcp\.json|\.envrc|codeowners|\.?lefthook(?:-local)?\.(?:ya?ml|toml|jsonc?)|\.pre-commit-config\.yaml|\.gitlab-ci\.yml|\.gitmodules)$/
const RULE_FOLDER =
  /(?:^|\/)(?:\.opencode|\.claude|\.codex|\.cursor|\.agents|\.husky|\.lefthook|\.git|\.circleci|\.github\/(?:workflows|actions))(?:\/|$)/

/** How long an answer about the checkouts is good for, when a path isn't in any of them. */
const FRESH_MS = 2000

/** The paths of a session that works in `session`, for a person whose home folder is `home`. */
export const pathsOf = (
  session: string,
  {
    home,
    temporary,
    git = runGit,
  }: { readonly home: string; readonly temporary: ReadonlyArray<string>; readonly git?: Git },
): Paths => {
  const here = realPath(session)
  const person = realPath(home)
  const people = dirname(person)
  const temporaryRoots = [...new Set(temporary.flatMap(folder => [folder, realPath(folder)]))]
  const outputs = ['tool-output', 'shell'].map(name => join(person, '.local/share/opencode', name))

  let asked = 0
  let checkouts: Promise<ReadonlyArray<string>> | undefined
  const listCheckouts = async () => {
    const listed = await git(here, ['worktree', 'list', '--porcelain'])
    const found = (listed ?? '')
      .split('\n')
      .filter(line => line.startsWith('worktree '))
      .map(line => realPath(line.slice('worktree '.length)))
      // A home folder kept in git doesn't make everything in it the project's.
      .filter(checkout => !inside(person, checkout))
    if (found.length > 0) return found
    return inside(person, here) ? [] : [here]
  }
  // The checkout a path is in. Git is asked again when it isn't in a known one: a worktree can be new.
  const checkoutOf = async (path: string): Promise<string | undefined> => {
    const find = async () =>
      (await checkouts!).filter(checkout => inside(path, checkout)).sort((a, b) => b.length - a.length)[0]
    if (checkouts !== undefined) {
      const known = await find()
      if (known !== undefined || Date.now() - asked < FRESH_MS) return known
    }
    asked = Date.now()
    checkouts = listCheckouts()
    return find()
  }

  const isTemporaryRoot = (path: string) => temporaryRoots.includes(path)
  const isTemporary = (path: string) => temporaryRoots.some(folder => inside(path, folder))

  // A project: a folder with a `.git`, below the home folder or a disk, and not the home folder itself.
  const isInProject = (path: string, limit: string) => {
    for (
      let folder = path;
      inside(folder, limit) && folder !== limit && folder !== dirname(folder);
      folder = dirname(folder)
    ) {
      if (existsSync(join(folder, '.git'))) return true
    }
    return false
  }

  return {
    follow: (folder, path) => {
      if (isAbsolute(path)) return realPath(resolve(path))
      return folder === undefined ? undefined : realPath(resolve(folder, path))
    },
    groupOf: async path => {
      if (isTemporary(path) || outputs.some(folder => inside(path, folder))) return 'own'
      if ((await checkoutOf(path)) !== undefined) return 'own'
      if (inside(path, person)) {
        if (READABLE_AT_HOME.some(folder => inside(path, join(person, folder)))) return 'readable'
        return isInProject(path, person) ? 'readable' : 'private'
      }
      if (people !== sep && inside(path, people)) return 'private'
      const disk = ['/Volumes', '/mnt', '/media', '/root'].find(folder => inside(path, folder))
      if (disk === undefined) return 'readable'
      return isInProject(path, disk) ? 'readable' : 'private'
    },
    isTemporaryRoot,
    isTemporary,
    isRule: async path => {
      const checkout = await checkoutOf(path)
      if (checkout === undefined) return false
      const name = path
        .slice(checkout.length + 1)
        .replaceAll(sep, '/')
        .toLowerCase()
      return RULE_FILE.test(name) || RULE_FOLDER.test(name)
    },
    isSecret: path => {
      // On Linux, the environment of a program.
      if (/^\/proc\/[^/]+\/environ$/.test(path)) return true
      const name = basename(path).toLowerCase()
      if (SECRET_NAME.test(name) && !EXAMPLE.test(name)) return true
      return SECRET_AT_HOME.some(folder => inside(path, join(person, folder))) && !PUBLIC_IN_SSH.test(path)
    },
    exists: existsSync,
    namesIn: folder => {
      try {
        return readdirSync(folder)
      } catch {
        return []
      }
    },
    show: path => {
      if (inside(path, here)) return path.slice(here.length + 1) || '.'
      return inside(path, person) ? `~${path.slice(person.length)}` : path
    },
  }
}
