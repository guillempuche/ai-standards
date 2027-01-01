import assert from 'node:assert/strict'
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { makeProject } from '../test/project.ts'
import { pathsOf } from './paths.ts'

const { home, app, docs, temporary, write, git, remove } = makeProject()
after(remove)
const pathsIn = (session: string) => pathsOf(session, { home, temporary: [temporary] })
const paths = pathsIn(app)

test("should tell the repository's own folders, other projects and private folders apart", async () => {
  // GIVEN paths all over the machine, some of them not there yet
  const groups = {
    own: [app, join(app, 'src/a.ts'), join(app, 'new/file.ts'), join(temporary, 'x')],
    readable: [
      docs,
      join(docs, 'README.md'),
      join(docs, 'deleted/file.md'),
      join(home, '.agents/skills/tidy/SKILL.md'),
      join(home, '.npm/_logs/x.log'),
      '/etc/hosts',
      '/usr/bin/git',
    ],
    private: [
      home,
      join(home, 'code'), // it holds every project
      join(home, 'Documents/taxes.md'),
      join(home, '.zshrc'),
      join(home, '.config/opencode/opencode.jsonc'),
      join(dirname(home), 'someone-else/notes.md'),
      '/Volumes/disk/photo.jpg',
    ],
  }
  // WHEN each one is looked up
  // THEN it is in its group
  for (const [expected, all] of Object.entries(groups))
    for (const path of all) assert.equal(await paths.groupOf(path), expected, path)
})

test("should take OpenCode's saved outputs as the session's own", async () => {
  assert.equal(await paths.groupOf(join(home, '.local/share/opencode/tool-output/x')), 'own')
  assert.equal(await paths.groupOf(join(home, '.local/share/opencode/auth.json')), 'private')
})

test('should not take a folder whose name only starts the same as its own', async () => {
  write(join(home, 'code/app-old/a.ts'))
  assert.equal(await paths.groupOf(join(home, 'code/app-old/a.ts')), 'private')
})

test('should take every worktree as its own, also one made later', async () => {
  // GIVEN a session that already looked up its folders
  const later = join(home, '.t3/worktrees/app/later')
  assert.equal(await paths.groupOf(app), 'own')
  // WHEN another worktree is made, and some time passes
  git(app, 'worktree', 'add', '-q', later, '-b', 'later')
  await new Promise(done => setTimeout(done, 2100))
  // THEN it is the repository's too, and from inside it so is the first one
  assert.equal(await paths.groupOf(join(later, 'src/a.ts')), 'own')
  assert.equal(await pathsIn(later).groupOf(join(app, 'src/a.ts')), 'own')
})

test('should follow links to where they end', async () => {
  // GIVEN links in the repository to another project and to a private folder
  symlinkSync(docs, join(app, 'linked-docs'))
  symlinkSync(join(home, 'Documents'), join(app, 'linked-documents'))
  // WHEN files behind them are looked up, one of them not there yet
  const behind = (path: string) => paths.groupOf(paths.follow(app, path)!)
  // THEN what counts is where they are
  assert.equal(await behind('linked-docs/new.md'), 'readable')
  assert.equal(await behind('linked-documents/taxes.md'), 'private')
  rmSync(join(app, 'linked-docs'))
  rmSync(join(app, 'linked-documents'))
})

test('should follow a path from the folder it is written in', () => {
  assert.equal(paths.follow(app, '../docs/README.md'), join(docs, 'README.md'))
  assert.equal(paths.follow(join(app, 'src'), '../AGENTS.md'), join(app, 'AGENTS.md'))
  // AND without a folder, only a full path can be followed
  assert.equal(paths.follow(undefined, 'a.ts'), undefined)
  assert.equal(paths.follow(undefined, join(app, 'src/a.ts')), join(app, 'src/a.ts'))
})

test("should keep a session outside git to its own folder, and never own the person's home", async () => {
  // GIVEN a folder that isn't in git, and a home folder that is
  const plain = join(home, 'plain')
  write(join(plain, 'a.ts'))
  assert.equal(await pathsIn(plain).groupOf(join(plain, 'a.ts')), 'own')
  assert.equal(await pathsIn(plain).groupOf(join(home, 'Documents/taxes.md')), 'private')
  // WHEN the home folder itself is kept in git, as some do with their settings
  git(home, 'init', '-q')
  // THEN what is in it stays private, for a session in a project and for one in the home folder
  assert.equal(await paths.groupOf(join(home, 'Documents/taxes.md')), 'private')
  assert.equal(await pathsIn(home).groupOf(join(home, '.zshrc')), 'private')
  rmSync(join(home, '.git'), { recursive: true })
})

test('should know the files with secrets by their names', () => {
  const secret = [
    '.env',
    '.env.local',
    'apps/web/.env.production',
    '.dev.vars',
    '.envrc.local',
    'server.pem',
    'id_ed25519',
    'credentials.json',
  ]
  const plain = [
    '.env.example',
    '.env.sample',
    '.envrc',
    'src/env.ts',
    'environment.md',
    'token.ts',
    'cert.pem.md',
  ]
  for (const name of secret) assert.equal(paths.isSecret(join(app, name)), true, name)
  for (const name of plain) assert.equal(paths.isSecret(join(app, name)), false, name)
  // AND by their folder in the person's home
  assert.equal(paths.isSecret(join(home, '.ssh/work')), true)
  assert.equal(paths.isSecret(join(home, '.aws/credentials')), true)
  assert.equal(paths.isSecret('/proc/self/environ'), true)
  assert.equal(paths.isSecret(join(home, '.ssh/known_hosts')), false)
  assert.equal(paths.isSecret(join(home, '.ssh/work.pub')), false)
})

test('should know the files that decide how agents and checks behave', async () => {
  const rules = [
    'opencode.jsonc',
    'AGENTS.md',
    'packages/x/CLAUDE.md',
    '.mcp.json',
    '.claude/settings.json',
    '.opencode/plugins/a.ts',
    '.github/workflows/ci.yml',
    '.husky/pre-commit',
    'lefthook.yml',
    '.envrc',
    '.git/config',
  ]
  const plain = [
    'README.md',
    'docs/agents.ts',
    '.github/pull_request_template.md',
    'src/opencode.ts',
    '.gitignore',
  ]
  for (const name of rules) assert.equal(await paths.isRule(join(app, name)), true, name)
  for (const name of plain) assert.equal(await paths.isRule(join(app, name)), false, name)
  // AND only this repository's: another project's are somebody else's question
  assert.equal(await paths.isRule(join(docs, 'AGENTS.md')), false)
})

test('should shorten a path for a message', () => {
  assert.equal(paths.show(join(app, 'src/a.ts')), 'src/a.ts')
  assert.equal(paths.show(app), '.')
  assert.equal(paths.show(join(docs, 'README.md')), '~/code/docs/README.md')
  assert.equal(paths.show('/etc/hosts'), '/etc/hosts')
})

test('should keep to its own folder when git does not answer', async () => {
  // GIVEN a machine where git fails
  const alone = pathsOf(app, { home, temporary: [temporary], git: async () => undefined })
  mkdirSync(join(temporary, 'x'), { recursive: true })
  // THEN the session's folder and the temporary one are its own, and no other
  assert.equal(await alone.groupOf(join(app, 'src/a.ts')), 'own')
  assert.equal(await alone.groupOf(join(temporary, 'x')), 'own')
  assert.equal(await alone.groupOf(join(docs, 'README.md')), 'readable')
})
