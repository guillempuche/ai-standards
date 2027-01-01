// An OpenCode 2 plugin: everyday actions run, and the person is asked only before one that is hard to
// undo. What counts as one is in src/risks/, and who is asked when is in src/decide.ts.

import { homedir } from 'node:os'

import { type Call, createRules, type Evaluation, readOptions, type Session } from './src/decide.ts'
import type { Rule } from './src/rules.ts'
import { createSecondLook, type Decide } from './src/second-look.ts'

/** The parts of OpenCode's plugin context this uses, written by hand from `@opencode/plugin` 2.6.7. */
type Context = {
  readonly options?: unknown
  readonly session: { get(input: { readonly sessionID: string }): Promise<Session> }
  readonly agent: { list(): Promise<unknown> }
  readonly permission: {
    hook(name: 'evaluate', callback: (event: Evaluation) => Promise<void>): Promise<unknown>
  }
  /** Older versions may not have it, and it can change. */
  readonly experimental?: { readonly generate?: { readonly decisions?: Decide } }
  readonly tool: { hook(name: 'execute.before', callback: (call: Call) => Promise<void>): Promise<unknown> }
}

type Agent = { readonly id: string; readonly permissions?: ReadonlyArray<Rule> }

const setup = async (context: Context): Promise<void> => {
  const options = readOptions(context.options)
  if (options.error !== undefined)
    console.error(`auto-rules: ${options.error}. Every question stays until this is fixed.`)
  const ask = context.experimental?.generate?.decisions
  const { record, evaluate } = createRules(options, {
    secondLook:
      ask !== undefined && options.secondLook.length > 0
        ? createSecondLook(options.secondLook, ask, { home: homedir() })
        : undefined,
    home: homedir(),
    session: id => context.session.get({ sessionID: id }),
    rulesOf: async agent => {
      const listed = (await context.agent.list()) as
        | ReadonlyArray<Agent>
        | { readonly data: ReadonlyArray<Agent> }
      const agents = 'data' in listed ? listed.data : listed
      return agents.find(({ id }) => id === (agent ?? 'build'))?.permissions
    },
  })
  await context.tool.hook('execute.before', async call => record(call))
  await context.permission.hook('evaluate', evaluate)
}

export default { id: 'auto-rules', setup }
