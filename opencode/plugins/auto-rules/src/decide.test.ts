// What OpenCode hands the plugin, and what it gets back. The questions are the ones OpenCode 2.6.7 and 2.7.0 send.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { makeProject, quietGit } from '../test/project.ts'
import { type Call, createRules, type Evaluation, readOptions, type Surroundings } from './decide.ts'
import type { Effect, Rule } from './rules.ts'

const { home, app, docs, temporary, remove } = makeProject()
after(remove)

const rule = (action: string, resource: string, effect: Effect): Rule => ({ action, resource, effect })
// OpenCode's own first rule, which a repository's and a person's rules come after.
const OWN = [rule('*', '*', 'allow'), rule('read', '*.env', 'ask')]
// What T3 Code sends in each of its modes, and what a terminal sends.
const AUTO = [rule('shell', '*', 'ask'), rule('edit', '*', 'ask'), rule('external_directory', '*', 'ask')]
const ACCEPT_EDITS = [
  rule('shell', '*', 'ask'),
  rule('edit', '*', 'allow'),
  rule('external_directory', '*', 'ask'),
]
const FULL_ACCESS = [rule('*', '*', 'allow')]
const TERMINAL: Rule[] = []

type Setup = {
  readonly client?: ReadonlyArray<Rule>
  readonly own?: ReadonlyArray<Rule>
  readonly options?: unknown
  readonly calls?: ReadonlyArray<Partial<Call>>
  readonly around?: Partial<Surroundings>
}

/** Asks the plugin about one action, as OpenCode would, and gives its answer. */
const decide = async (
  question: Pick<Evaluation, 'action' | 'effect'> & Partial<Evaluation>,
  { client = AUTO, own = OWN, options, calls = [], around = {} }: Setup = {},
) => {
  const { record, evaluate } = createRules(readOptions(options), {
    home,
    temporary: [temporary],
    git: quietGit,
    session: async () => ({ permissions: client, location: { directory: app } }),
    rulesOf: async () => own,
    report: () => {},
    ...around,
  })
  const event: Evaluation = {
    sessionID: 's',
    resources: [],
    source: { messageID: 'm', id: 'c' },
    ...question,
  }
  for (const call of calls) record({ tool: 'shell', sessionID: 's', messageID: 'm', id: 'c', ...call })
  await evaluate(event)
  return { effect: event.effect, message: event.message }
}

/** A shell command of one part. */
const shell = (command: string, effect: Effect, setup: Setup = {}, workdir?: string) =>
  decide(
    { action: 'shell', effect, resources: [command] },
    { calls: [{ input: { command, ...(workdir === undefined ? {} : { workdir }) } }], ...setup },
  )
const edit = (path: string, effect: Effect, setup?: Setup) =>
  decide({ action: 'edit', effect, resources: [path] }, setup)

const RUNS = { effect: 'allow', message: undefined }
const STAYS = { effect: 'ask', message: undefined }
const asks = (reason: string) => ({ effect: 'ask', message: `This asks because it ${reason}.` })

test("should run everyday actions in T3 Code's Auto", async () => {
  // GIVEN the questions that Auto makes of every command and every edit
  // WHEN they are everyday
  // THEN they run
  assert.deepEqual(await shell('pnpm test', 'ask'), RUNS)
  assert.deepEqual(await edit('src/a.ts', 'ask'), RUNS)
})

test("should ask before risky actions in T3 Code's Auto, and say why", async () => {
  assert.deepEqual(await shell('git push origin main', 'ask'), asks('pushes to main'))
  assert.deepEqual(await edit('AGENTS.md', 'ask'), asks('changes how agents or checks behave: AGENTS.md'))
  assert.deepEqual(
    await edit('../docs/README.md', 'ask'),
    asks('changes something outside the repository: ~/code/docs/README.md'),
  )
})

test('should add a question before risky actions in the terminal, where nothing asks', async () => {
  // GIVEN a session with no rules of a client
  const setup = { client: TERMINAL }
  // WHEN an action was going to run
  // THEN only a risky one gets a question
  assert.deepEqual(await shell('pnpm test', 'allow', setup), RUNS)
  assert.deepEqual(await shell('git push origin main', 'allow', setup), asks('pushes to main'))
  assert.deepEqual(await edit('src/a.ts', 'allow', setup), RUNS)
  assert.equal((await edit('AGENTS.md', 'allow', setup)).effect, 'ask')
})

test('should leave alone a client that was told to allow', async () => {
  // GIVEN Full access, and edits in Auto-accept edits
  assert.deepEqual(await shell('git push origin main', 'allow', { client: FULL_ACCESS }), RUNS)
  assert.deepEqual(await edit('AGENTS.md', 'allow', { client: FULL_ACCESS }), RUNS)
  assert.deepEqual(await edit('AGENTS.md', 'allow', { client: ACCEPT_EDITS }), RUNS)
  // AND in Auto-accept edits the commands are still judged
  assert.equal((await shell('git push origin main', 'ask', { client: ACCEPT_EDITS })).effect, 'ask')
})

test('should respect "allow for this session"', async () => {
  // GIVEN a person who already allowed pushes for this session
  const client = [...AUTO, rule('shell', 'git push *', 'allow')]
  const command = 'git push origin main && pnpm test'
  // WHEN a command has that push and an everyday part
  const answer = await decide(
    { action: 'shell', effect: 'ask', resources: ['git push origin main', 'pnpm test'] },
    { client, calls: [{ input: { command } }] },
  )
  // THEN it runs without asking again
  assert.deepEqual(answer, RUNS)
})

test("should still ask for the part that wasn't allowed", async () => {
  const client = [...AUTO, rule('shell', 'pnpm test *', 'allow')]
  const answer = await decide(
    { action: 'shell', effect: 'ask', resources: ['pnpm test', 'git push origin main'] },
    { client, calls: [{ input: { command: 'pnpm test && git push origin main' } }] },
  )
  assert.deepEqual(answer, asks('pushes to main'))
})

test('should respect what the repository or the person allowed on purpose', async () => {
  // GIVEN an own rule that allows one risky command
  const own = [...OWN, rule('shell', 'pnpm run deploy *', 'allow')]
  // THEN it runs in Auto and in the terminal
  assert.deepEqual(await shell('pnpm run deploy', 'ask', { own }), RUNS)
  assert.deepEqual(await shell('pnpm run deploy', 'allow', { own, client: TERMINAL }), RUNS)
})

test('should keep every question that somebody wrote on purpose', async () => {
  // GIVEN a repository's `ask` and `deny` on an everyday command, which T3 Code's general rule came after
  for (const effect of ['ask', 'deny'] as const) {
    const own = [...OWN, rule('shell', 'git commit *', effect)]
    assert.deepEqual(await shell('git commit -m x', 'ask', { own }), STAYS)
    // AND on one part among others
    const answer = await decide(
      { action: 'shell', effect: 'ask', resources: ['pnpm test', 'git commit -m x'] },
      { own, calls: [{ input: { command: 'pnpm test && git commit -m x' } }] },
    )
    assert.deepEqual(answer, STAYS)
  }
  // AND a person who wants every question
  assert.deepEqual(await shell('ls', 'ask', { own: [...OWN, rule('shell', '*', 'ask')] }), STAYS)
  // AND a client that asks for this in particular
  assert.deepEqual(await shell('ls', 'ask', { client: [...AUTO, rule('shell', 'ls *', 'ask')] }), STAYS)
})

test('should find an own rule by the full path of a file', async () => {
  const own = [...OWN, rule('edit', join(app, 'src/*'), 'deny')]
  assert.deepEqual(await edit('src/a.ts', 'ask', { own }), STAYS)
})

test("should keep another plugin's question", async () => {
  // GIVEN a question with a message, and one in a session where no rule asks
  const withMessage = {
    action: 'shell',
    effect: 'ask',
    resources: ['ls'],
    message: 'Is the server up?',
  } as const
  // THEN both stay as they were
  assert.deepEqual(await decide(withMessage), { effect: 'ask', message: 'Is the server up?' })
  assert.deepEqual(await shell('ls', 'ask', { client: TERMINAL }), STAYS)
  assert.deepEqual(await shell('ls', 'ask', { client: FULL_ACCESS }), STAYS)
})

test('should never touch a refusal, or an action on nothing', async () => {
  assert.deepEqual(await shell('ls', 'deny'), { effect: 'deny', message: undefined })
  assert.deepEqual(await decide({ action: 'shell', effect: 'ask' }), STAYS)
})

test('should judge a command from the folder it runs in', async () => {
  // GIVEN the same command in the project and in another one
  assert.deepEqual(await shell('rm README.md', 'ask'), RUNS)
  const outside = asks('changes something outside the repository: ~/code/docs/README.md')
  assert.deepEqual(await shell('rm README.md', 'ask', {}, docs), outside)
  // AND a `cd` that OpenCode leaves out of the parts
  const answer = await decide(
    { action: 'shell', effect: 'ask', resources: ['rm README.md'] },
    { calls: [{ input: { command: 'cd ../docs && rm README.md' } }] },
  )
  assert.deepEqual(answer, outside)
})

test('should see the risk of what OpenCode leaves out of the parts', async () => {
  // GIVEN a `cd` into a private folder, and a file written by the shell
  for (const [command, part, reason] of [
    ['cd ~/Documents && ls', 'ls', 'opens a private folder: ~/Documents'],
    ['ls > ~/.zshrc', 'ls', 'changes something outside the repository: ~/.zshrc'],
    ['ls; > ~/.zshrc', 'ls', 'changes something outside the repository: ~/.zshrc'],
  ] as const) {
    const answer = await decide(
      { action: 'shell', effect: 'ask', resources: [part] },
      { calls: [{ input: { command } }] },
    )
    assert.deepEqual(answer, asks(reason), command)
  }
})

test('should follow the variables of the whole command, which a part does not show', async () => {
  // GIVEN a command whose parts only name a variable
  const part = (command: string, resource: string) =>
    decide({ action: 'shell', effect: 'ask', resources: [resource] }, { calls: [{ input: { command } }] })
  // WHEN the value is a file of the project, or of another one
  // THEN the part is judged by the value, in the folder of the command
  assert.deepEqual(await part('f=src/a.ts; rm "$f"', 'rm "$f"'), RUNS)
  assert.deepEqual(await part('for f in src/a.ts src/b.ts; do rm "$f"; done', 'rm "$f"'), RUNS)
  assert.deepEqual(
    await part('for f in src/a.ts ../docs/README.md; do rm "$f"; done', 'rm "$f"'),
    asks('changes something outside the repository: ~/code/docs/README.md'),
  )
})

test('should judge a command with others inside it in the folder of the whole', async () => {
  // GIVEN how OpenCode sends them: the outer command as one part, and the inner one as another
  const both = (command: string, inner: string) =>
    decide(
      { action: 'shell', effect: 'ask', resources: [command, inner] },
      { calls: [{ input: { command } }] },
    )
  const message = "cat <<'EOF'\nfix: x\n\n- Did it.\nEOF"
  // THEN everyday ones run
  assert.deepEqual(await both(`git commit -m "$(${message}\n)"`, message), RUNS)
  assert.deepEqual(
    await both('git push -u origin $(git branch --show-current)', 'git branch --show-current'),
    RUNS,
  )
  assert.deepEqual(await both('mkdir -p "$(dirname src/gen/types.ts)"', 'dirname src/gen/types.ts'), RUNS)
  // AND a risky one asks, outside or inside
  assert.deepEqual(
    await both('rm -rf "$(dirname src/a.ts)"', 'dirname src/a.ts'),
    asks('deletes a folder and everything in it: src'),
  )
  assert.deepEqual(
    await both('echo "$(git push origin main)"', 'git push origin main'),
    asks('pushes to main'),
  )
})

test('should be careful when it does not know the folder of a command', async () => {
  // GIVEN a question that matches no recorded call
  // THEN changing a relative path asks, and reading doesn't
  assert.deepEqual(
    await shell('rm a.ts', 'ask', { calls: [] }),
    asks("deletes something it can't tell: a.ts"),
  )
  assert.deepEqual(await shell('git log -1', 'ask', { calls: [] }), RUNS)
})

test('should consider every command of a script that the question can be about', async () => {
  // GIVEN a script that runs the same command in two folders at once: only the message is known
  const script = { tool: 'execute', id: 'c', input: { code: '…' } }
  const here = { id: 'c1', input: { command: 'rm README.md' } }
  const there = { id: 'c2', input: { command: 'rm README.md', workdir: docs } }
  const question = { action: 'shell', effect: 'ask', resources: ['rm README.md'] } as const
  // WHEN one of them is risky
  // THEN it asks
  assert.equal((await decide(question, { calls: [script, here, there] })).effect, 'ask')
  assert.deepEqual(await decide(question, { calls: [script, here] }), RUNS)
})

test('should forget old calls, so that a long session does not fill the memory', async () => {
  // GIVEN a call in another folder, and two hundred messages after it
  const old = { input: { command: 'rm a.ts' } }
  const later = Array.from({ length: 200 }, (_, i) => ({ messageID: `m${i}`, input: { command: 'ls' } }))
  const question = { action: 'shell', effect: 'ask', resources: ['rm a.ts'] } as const
  // THEN its folder isn't known any more, and the plugin is careful
  assert.deepEqual(await decide(question, { calls: [old] }), RUNS)
  assert.equal((await decide(question, { calls: [old, ...later] })).effect, 'ask')
})

test("should ask for a command that OpenCode couldn't read", async () => {
  const answer = await decide(
    { action: 'shell', effect: 'ask', resources: ['ls'], metadata: { reason: 'unparsable' } },
    { calls: [{ input: { command: 'ls' } }] },
  )
  assert.deepEqual(answer, asks("runs a command it can't read"))
})

const folder = (path: string, call: Partial<Call>, setup: Setup = {}) =>
  decide(
    { action: 'external_directory', effect: 'ask', resources: [`${path}/*`] },
    { calls: [call], ...setup },
  )

test('should open another project to read, and ask for a private folder', async () => {
  for (const tool of ['read', 'grep', 'glob', 'list']) {
    assert.deepEqual(await folder(docs, { tool, input: { path: docs } }), RUNS, tool)
    assert.deepEqual(
      await folder(join(home, 'Documents'), { tool, input: {} }),
      asks('opens a private folder: ~/Documents'),
      tool,
    )
  }
  assert.deepEqual(await folder(join(home, '.agents/skills/tidy'), { tool: 'skill' }), RUNS)
  // AND a folder that nobody can say why it is opened for
  assert.deepEqual(
    await folder(docs, { messageID: 'other' }),
    asks("opens a folder for a call it can't tell"),
  )
  assert.deepEqual(await folder(docs, { tool: 'new-tool' }), asks('opens a folder for new-tool'))
})

test("should leave a command's folder to the question about the command", async () => {
  // GIVEN a command that runs in a private folder, in Auto: OpenCode asks for the folder and then for the command
  const call = { input: { command: 'ls', workdir: join(home, 'Documents') } }
  const reason = asks('opens a private folder: ~/Documents')
  // THEN only the second asks
  assert.deepEqual(await folder(join(home, 'Documents'), call), RUNS)
  assert.deepEqual(await shell('ls', 'ask', {}, join(home, 'Documents')), reason)
  // AND when the person already allowed the command, so the second never comes, the first one does
  const client = [...AUTO, rule('shell', 'ls *', 'allow')]
  assert.deepEqual(await folder(join(home, 'Documents'), call, { client }), reason)
})

test("should not count on a later question that the person's own rules already settled", async () => {
  // GIVEN own rules that allow `cat` and one folder of another project
  const own = [...OWN, rule('shell', 'cat *', 'allow'), rule('edit', join(docs, 'notes/*'), 'allow')]
  const taxes = { input: { command: 'cat ~/Documents/taxes.md' } }
  // WHEN a private folder is opened for an allowed command
  // THEN the folder's question stays, because the command's won't come
  assert.deepEqual(
    await folder(join(home, 'Documents'), taxes, { own }),
    asks('opens a private folder: ~/Documents/taxes.md'),
  )
  const change = (path: string) => folder(docs, { tool: 'write', input: { path } }, { own })
  assert.equal((await change(join(docs, 'notes/a.md'))).effect, 'ask')
  // AND for a file that they don't allow, the file's question is enough
  assert.deepEqual(await change(join(docs, 'README.md')), RUNS)
})

test('should ask for the folder when the person already allowed the command in it', async () => {
  // GIVEN commands allowed for this session, used after a `cd`, so that only the folder is asked about
  const client = [...AUTO, rule('shell', 'cat *', 'allow'), rule('shell', 'rm *', 'allow')]
  const opened = (path: string, command: string) => folder(path, { input: { command } }, { client })
  // WHEN the folder is private, or what changes is another project's
  // THEN the folder's question stays
  assert.deepEqual(
    await opened(join(home, 'Documents'), 'cd ~/Documents && cat taxes.md'),
    asks('opens a private folder: ~/Documents'),
  )
  assert.deepEqual(
    await opened(docs, 'cd ../docs && rm README.md'),
    asks('changes something outside the repository: ~/code/docs/README.md'),
  )
  // AND reading another project doesn't ask, as always
  assert.deepEqual(await opened(docs, 'cd ../docs && cat README.md'), RUNS)
})

test('should ask once for a change in another project', async () => {
  const call = { tool: 'write', input: { path: join(docs, 'README.md') } }
  const outside = 'changes something outside the repository: ~/code/docs'
  // GIVEN Auto, where the folder and then the file are asked about
  // THEN only the file's question is left
  assert.deepEqual(await folder(docs, call), RUNS)
  assert.deepEqual(await edit(join(docs, 'README.md'), 'ask'), asks(`${outside}/README.md`))
  // GIVEN Auto-accept edits, where the file's never comes
  // THEN the folder's stays
  assert.deepEqual(await folder(docs, call, { client: ACCEPT_EDITS }), asks(`${outside}/file`))
  // GIVEN the terminal, where the folder isn't asked about
  const opened = { action: 'external_directory', effect: 'allow', resources: [`${docs}/*`] } as const
  assert.deepEqual(await decide(opened, { client: TERMINAL, calls: [call] }), RUNS)
  assert.equal((await edit(join(docs, 'README.md'), 'allow', { client: TERMINAL })).effect, 'ask')
})

test('should keep the files with secrets closed', async () => {
  const read = (path: string) =>
    decide({ action: 'read', effect: 'allow', resources: [path] }, { client: AUTO })
  // GIVEN a client with no rule about reading
  // THEN a file with secrets asks, in any project, and any other runs
  assert.deepEqual(await read('.env'), asks('opens a file with secrets: .env'))
  assert.deepEqual(await read(join(docs, '.env')), asks('opens a file with secrets: ~/code/docs/.env'))
  assert.deepEqual(await read('.env.example'), RUNS)
  // AND a search can't look inside one either
  const grep = (path: string) =>
    decide(
      { action: 'grep', effect: 'allow', resources: ['TOKEN'] },
      { calls: [{ tool: 'grep', input: { pattern: 'TOKEN', path } }] },
    )
  assert.deepEqual(await grep('.env'), asks('searches a file with secrets'))
  assert.deepEqual(await grep('src'), RUNS)
})

test("should ask before a script changes something through OpenCode's server", async () => {
  const api = (request: string) => decide({ action: 'opencode_api', effect: 'allow', resources: [request] })
  assert.deepEqual(await api('GET /api/session'), RUNS)
  assert.deepEqual(await api('POST /api/session'), asks("changes something through OpenCode's own server"))
})

test("should ask for the repository's own commands and tools", async () => {
  // GIVEN a repository that lists both
  const options = { commands: ['pnpm cli prod'], tools: ['cloudflare-api_*'] }
  // THEN they ask, and the ones like them don't
  assert.equal((await shell('pnpm cli prod', 'ask', { options })).effect, 'ask')
  assert.deepEqual(await shell('pnpm cli dev', 'ask', { options }), RUNS)
  const tool = (action: string) => decide({ action, effect: 'allow', resources: ['*'] }, { options })
  assert.deepEqual(
    await tool('cloudflare-api_execute'),
    asks("uses cloudflare-api_execute, which is on this repository's own list"),
  )
  assert.deepEqual(await tool('linear_list'), RUNS)
})

test('should say what is wrong with the options', () => {
  assert.equal(readOptions(undefined).error, undefined)
  assert.equal(readOptions({ commands: ['a'], tools: [] }).error, undefined)
  assert.equal(readOptions({ commands: 'a' }).error, '"commands" has to be a list of texts')
  assert.equal(readOptions({ tools: [' '] }).error, '"tools" has to be a list of texts')
  assert.equal(readOptions({ secondLook: ['openrouter/typesafe/jev-1.14'] }).error, undefined)
  assert.equal(
    readOptions({ secondLook: ['jev'] }).error,
    '"secondLook" has to be a list of models, such as "openrouter/typesafe/jev-1.14"',
  )
  // AND an option to allow something doesn't exist, on purpose
  assert.equal(readOptions({ allow: ['git push'] }).error, 'there is no option "allow"')
})

test('should lift nothing while the options are wrong', async () => {
  // GIVEN a mistake, so the plugin can't know what the repository wanted to add
  const options = { commnads: ['pnpm cli prod'] }
  // THEN every question stays, and the built-in ones are still added
  assert.deepEqual(await shell('ls', 'ask', { options }), STAYS)
  assert.equal((await shell('git push origin main', 'allow', { options, client: TERMINAL })).effect, 'ask')
})

test('should ask when something fails', async () => {
  const reported: unknown[] = []
  const broken = {
    session: async () => {
      throw new Error('no answer')
    },
    report: (error: unknown) => reported.push(error),
  }
  // GIVEN an OpenCode that doesn't answer
  // THEN a question stays, and a command that was going to run gets one
  assert.deepEqual(await shell('ls', 'ask', { around: broken }), STAYS)
  assert.deepEqual(
    await shell('ls', 'allow', { around: broken }),
    asks("couldn't be checked: the auto-rules plugin failed"),
  )
  assert.equal(reported.length, 2)
  // AND a file that was only going to be read is left to OpenCode
  assert.deepEqual(
    await decide({ action: 'read', effect: 'allow', resources: ['a'] }, { around: broken }),
    RUNS,
  )
  // AND without the own rules it can't tell who asked
  assert.deepEqual(await shell('ls', 'ask', { around: { rulesOf: async () => undefined } }), STAYS)
})

test('should add a question when the second look says so', async () => {
  // GIVEN a model that finds one command risky, which our own list doesn't know
  const looked: string[] = []
  const around = {
    secondLook: async (command: string) => {
      looked.push(command)
      return command.includes('risky') ? { probability: 0.93, asks: true } : { probability: 0.1, asks: false }
    },
  }
  const reason = asks('may be hard to undo, according to a second look (93%)')
  // THEN it asks, in Auto and in the terminal
  assert.deepEqual(await shell('./risky.sh', 'ask', { around }), reason)
  assert.deepEqual(await shell('./risky.sh', 'allow', { around, client: TERMINAL }), reason)
  // AND an everyday command runs
  assert.deepEqual(await shell('pnpm test', 'ask', { around }), RUNS)
  assert.deepEqual(looked, ['./risky.sh', './risky.sh', 'pnpm test'])
})

test('should never remove a question, or send more than it needs', async () => {
  // GIVEN a model that finds everything harmless, and then one that finds everything risky
  const looked: string[] = []
  const saying = (probability: number | undefined) => ({
    secondLook: async (command: string) => {
      looked.push(command)
      return probability === undefined ? undefined : { probability, asks: probability > 0 }
    },
  })
  // THEN our own question stays, and the model isn't even asked
  assert.deepEqual(await shell('git push origin main', 'ask', { around: saying(0) }), asks('pushes to main'))
  const around = saying(1)
  // AND neither about what somebody allowed on purpose, what only shows something, or an edit
  const client = [...AUTO, rule('shell', './deploy-it.sh *', 'allow')]
  assert.deepEqual(await shell('./deploy-it.sh', 'allow', { around, client }), RUNS)
  assert.deepEqual(await shell('git log -3 | head; ls src 2> /dev/null', 'ask', { around }), RUNS)
  assert.deepEqual(await edit('src/a.ts', 'ask', { around }), RUNS)
  // AND a client that was told to allow
  assert.deepEqual(await shell('./risky.sh', 'allow', { around, client: FULL_ACCESS }), RUNS)
  assert.deepEqual(looked, [])
  // AND without an answer the command runs, as it would without a second look
  assert.deepEqual(await shell('./risky.sh', 'ask', { around: saying(undefined) }), RUNS)
  // AND what writes a file isn't only showing something
  await shell('echo x > src/b.ts', 'ask', { around })
  assert.deepEqual(looked, ['./risky.sh', 'echo x > src/b.ts'])
})
