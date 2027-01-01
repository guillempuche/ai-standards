import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSecondLook, type Decide, withoutSecrets } from './second-look.ts'

const answer = (probability: number) => ({ answers: [{ type: 'predicate', name: 'ask', probability }] })
/** A stand-in for OpenCode, that keeps what it was asked. */
const openCode = (reply: (model: string) => unknown) => {
  const asked: { model: string; value: Readonly<Record<string, string>> }[] = []
  const decide: Decide = async ({ model, input }) => {
    asked.push({ model: `${model.providerID}/${model.id}`, value: input[0]!.value })
    return reply(model.providerID)
  }
  return { asked, decide }
}
const home = '/Users/me'

test('should give the probability that a command should ask', async () => {
  // GIVEN OpenCode's two ways of answering: the plain result, and the one inside `data`
  for (const reply of [answer(0.93), { data: answer(0.93) }]) {
    const { asked, decide } = openCode(() => reply)
    // WHEN a command is looked at
    const look = createSecondLook(['openrouter/typesafe/jev-1.14'], decide, { home })
    assert.deepEqual(await look('npx x deploy', '/Users/me/code/app'), { probability: 0.93, asks: true })
    // THEN the model got its whole name, the command and the folder, without the person's name
    assert.deepEqual(asked, [
      { model: 'openrouter/typesafe/jev-1.14', value: { command: 'npx x deploy', project: '~/code/app' } },
    ])
  }
})

test('should ask from the limit of the model that answered', async () => {
  // GIVEN a version that is surer of itself, so it needs a higher limit, and the others
  const cases: [model: string, probability: number, asks: boolean][] = [
    ['typesafe/jev-1.16.0', 0.89, false],
    ['typesafe/jev-1.16.0', 0.9, true],
    ['openrouter/typesafe/jev-1.14', 0.69, false],
    ['openrouter/typesafe/jev-1.14', 0.7, true],
    ['other/model', 0.7, true],
  ]
  for (const [model, probability, asks] of cases) {
    const look = createSecondLook([model], openCode(() => answer(probability)).decide, { home })
    assert.deepEqual(await look('x', '/x'), { probability, asks }, `${model} at ${probability}`)
  }
})

test('should ask only once about the same command in the same folder', async () => {
  const { asked, decide } = openCode(() => answer(0.1))
  const look = createSecondLook(['a/b'], decide, { home })
  await look('pnpm test', '/x')
  await look('pnpm test', '/x')
  assert.equal(asked.length, 1)
  await look('pnpm test', '/y')
  assert.equal(asked.length, 2)
})

test('should try the next model when the person has no login for the first', async () => {
  // GIVEN a person with only the second login
  const { asked, decide } = openCode(provider => {
    if (provider === 'typesafe') throw new Error('Model not found')
    return answer(0.8)
  })
  let time = 0
  const look = createSecondLook(['typesafe/jev', 'openrouter/jev'], decide, { home, now: () => time })
  // WHEN two commands are looked at, and one more after a while
  assert.equal((await look('a', '/x'))?.probability, 0.8)
  assert.equal((await look('b', '/x'))?.probability, 0.8)
  time = 6 * 60_000
  await look('c', '/x')
  // THEN the first model is left alone, and tried again later
  assert.deepEqual(
    asked.map(({ model }) => model.split('/')[0]),
    ['typesafe', 'openrouter', 'openrouter', 'typesafe', 'openrouter'],
  )
})

test('should say nothing when no model answers, and not wait for a slow one', async () => {
  // GIVEN models that fail, that answer something else, and that never answer
  for (const reply of [Promise.reject(new Error('no network')), {}, answer(7), new Promise(() => {})]) {
    if (reply instanceof Promise) reply.catch(() => {})
    const { decide } = openCode(() => reply)
    const look = createSecondLook(['a/b'], decide, { home, timeout: 20 })
    // THEN there is no answer, and nothing breaks
    assert.equal(await look('pnpm test', '/x'), undefined)
  }
})

test('should not send a very long command', async () => {
  const { asked, decide } = openCode(() => answer(0.9))
  assert.equal(await createSecondLook(['a/b'], decide, { home })('x'.repeat(4001), '/x'), undefined)
  assert.equal(asked.length, 0)
})

test('should hide the secrets that somebody typed in a command', () => {
  // GIVEN invented secrets, in the usual places
  const hidden: Record<string, string> = {
    'API_KEY=abcdef123456 node x': 'API_KEY=(hidden) node x',
    'curl -H "Authorization: Bearer abcdef123456" x': 'curl -H "Authorization: Bearer (hidden)" x',
    'login --password hunter2hunter2': 'login --password (hidden)',
    'psql postgres://me:hunter2@localhost/app': 'psql postgres://me:(hidden)@localhost/app',
    'echo ghp_abcdefghij0123456789': 'echo (hidden)',
    '{"token": "abcdef123456"}': '{"token": "(hidden)"}',
    'cat /Users/me/x': 'cat ~/x',
  }
  for (const [text, expected] of Object.entries(hidden)) assert.equal(withoutSecrets(text, home), expected)
  // AND what only names one stays
  for (const text of [
    'GH_TOKEN=$(gh auth token) gh pr view',
    'grep -rn TOKEN src/auth.ts',
    'login --token "$T"',
  ])
    assert.equal(withoutSecrets(text, home), text)
})
