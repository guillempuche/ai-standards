// A person's home folder for the tests, made from nothing: a project with a remote, another project beside
// it, and a few private files. Git is the real one. No command under test is ever run.

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runGit } from '../src/paths.ts'

export type Project = {
  readonly home: string
  /** The session's project, on the branch `feat`, with a remote called `origin`. */
  readonly app: string
  /** Another project of the same person. */
  readonly docs: string
  /** What the plugin takes as the temporary folder. The real one holds this whole home. */
  readonly temporary: string
  readonly write: (path: string, text?: string) => void
  readonly git: (folder: string, ...args: string[]) => void
  readonly remove: () => void
}

export const makeProject = (): Project => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'auto-rules-')))
  const home = join(root, 'home/me')
  const app = join(home, 'code/app')
  const docs = join(home, 'code/docs')
  const temporary = join(root, 'temporary')
  const write = (path: string, text = 'x\n') => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  // Without the person's own settings, which could change where a push goes.
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
  }
  const git = (folder: string, ...args: string[]) => {
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: folder,
      env,
      stdio: 'ignore',
    })
  }
  mkdirSync(temporary, { recursive: true })
  for (const path of ['src/a.ts', 'AGENTS.md', '.env.example', '.github/workflows/ci.yml'])
    write(join(app, path))
  for (const program of [
    'vitest',
    'wrangler',
    'prisma',
    'turbo',
    'nx',
    'prettier',
    'lerna',
    'lefthook',
    'cross-env',
  ])
    write(join(app, 'node_modules/.bin', program))
  write(join(app, 'node_modules/@biomejs/biome/package.json'))
  for (const path of ['dist/a.js', 'dist/assets/a.css', 'packages/web/dist/a.js']) write(join(app, path))
  write(join(app, '.env'), 'TOKEN=invented\n')
  write(join(app, '.gitignore'), 'dist\nnode_modules\n.env\n')
  write(join(docs, 'README.md'))
  write(join(home, 'Documents/taxes.md'))
  write(join(home, '.agents/skills/tidy/SKILL.md'))
  for (const folder of [app, docs]) {
    git(folder, 'init', '-q', '-b', 'main')
    git(folder, 'add', '-A')
    git(folder, 'commit', '-q', '-m', 'First')
  }
  git(app, 'remote', 'add', 'origin', 'https://github.com/me/app.git')
  git(app, 'switch', '-q', '-c', 'feat')
  return {
    home,
    app,
    docs,
    temporary,
    write,
    git,
    remove: () => rmSync(root, { recursive: true, force: true }),
  }
}

/** The plugin's own way of asking git, without the settings of whoever runs the tests. */
export const quietGit: typeof runGit = (folder, args) =>
  runGit(folder, ['-c', 'push.default=simple', '-c', 'push.followTags=false', ...args])
