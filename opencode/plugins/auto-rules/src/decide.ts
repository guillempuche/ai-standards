// Decides whether the person is asked. OpenCode has already applied every rule when it calls this, and it
// gives only the result. So this looks again at whose rule asked: a client's general rule, such as the one
// T3 Code's Auto sends, or one that somebody wrote on purpose.

import { tmpdir } from 'node:os'
import { readCommand, type Variables, word } from './command.ts'
import { type Git, type Paths, pathsOf, runGit } from './paths.ts'
import type { Context as RiskContext } from './risks/call.ts'
import { changing, reading } from './risks/files.ts'
import { judge, onlyShows, plainWords } from './risks/judge.ts'
import { type Effect, matches, type Rule, say } from './rules.ts'
import type { SecondLook } from './second-look.ts'

/** What OpenCode is about to do with an action, as its `permission.evaluate` hook gives it. */
export type Evaluation = {
  readonly sessionID: string
  readonly agent?: string
  readonly action: string
  readonly resources: ReadonlyArray<string>
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly source?: { readonly messageID?: string; readonly id?: string }
  effect: Effect
  message?: string
}

/** A call of a tool before it runs, as OpenCode's `tool.execute.before` hook gives it. */
export type Call = {
  readonly tool: string
  readonly sessionID: string
  readonly messageID?: string
  readonly id?: string
  readonly input?: unknown
}

export type Session = {
  readonly agent?: string
  /** The rules of the client that opened the session. */
  readonly permissions?: ReadonlyArray<Rule>
  readonly location: { readonly directory: string }
}

export type Surroundings = {
  readonly session: (id: string) => Promise<Session>
  /** The rules of an agent: OpenCode's own, the repository's and the person's. */
  readonly rulesOf: (agent: string | undefined) => Promise<ReadonlyArray<Rule> | undefined>
  /** Judges again the shell commands that would run, in the repositories that list a model for it. */
  readonly secondLook?: SecondLook | undefined
  readonly home: string
  readonly temporary?: ReadonlyArray<string>
  readonly git?: Git
  readonly report?: (error: unknown) => void
}

export type Options = {
  readonly commands: ReadonlyArray<string>
  readonly tools: ReadonlyArray<string>
  /** The decision models of the second look. With none, no command leaves the computer. */
  readonly secondLook: ReadonlyArray<string>
}

const isList = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every(each => typeof each === 'string' && each.trim() !== '')

/**
 * Reads the options of a repository's `opencode.jsonc`. They can only add questions. With a mistake in them the
 * plugin can't know what the repository wanted to add, so it gives the error, and nothing is lifted.
 */
export const readOptions = (value: unknown): Options & { readonly error?: string } => {
  const { commands = [], tools = [], secondLook = [], ...others } = (value ?? {}) as Record<string, unknown>
  const problems = [
    ...(isList(commands) ? [] : ['"commands" has to be a list of texts']),
    ...(isList(tools) ? [] : ['"tools" has to be a list of texts']),
    ...(isList(secondLook) && secondLook.every(model => /^[^/\s]+\/\S+$/.test(model))
      ? []
      : ['"secondLook" has to be a list of models, such as "openrouter/typesafe/jev-1.14"']),
    ...Object.keys(others).map(name => `there is no option "${name}"`),
  ]
  const options = {
    commands: isList(commands) ? commands : [],
    tools: isList(tools) ? tools : [],
    secondLook: isList(secondLook) ? secondLook : [],
  }
  return problems.length === 0 ? options : { ...options, error: problems.join(', ') }
}

/** The client's rules, and the ones of the repository and the person. */
type Rules = { readonly client: ReadonlyArray<Rule>; readonly own: ReadonlyArray<Rule> }

const CHANGES_FILES = new Set(['write', 'edit', 'patch', 'multiedit', 'apply_patch'])
const READS_FILES = new Set(['read', 'grep', 'glob', 'list', 'skill'])
const KEPT_MESSAGES = 200

// The command that a part is, without the ones inside its `$( )`.
const outerOf = (part: string, variables: Variables): string | undefined => {
  const outer: string[] = []
  let depth = 0
  for (const step of readCommand(part, { variables }) ?? []) {
    if (step.type === 'enter') depth++
    else if (step.type === 'leave') depth--
    else if (step.type === 'command' && depth === 0) outer.push(plainWords(step))
  }
  return outer.length === 1 ? outer[0] : undefined
}

const ask = (reason: string) => `This asks because it ${reason}.`

/** The plugin's two answers, for OpenCode's two hooks. */
export const createRules = (
  options: ReturnType<typeof readOptions>,
  {
    session,
    rulesOf,
    secondLook,
    home,
    temporary = ['/tmp', '/var/folders', tmpdir()],
    git = runGit,
    report = console.error,
  }: Surroundings,
) => {
  // The calls of each message, because a question doesn't say the folder a command runs in.
  const calls = new Map<string, Call[]>()
  const paths = new Map<string, Paths>()

  const pathsIn = (folder: string): Paths => {
    let found = paths.get(folder)
    if (found === undefined) {
      found = pathsOf(folder, { home, temporary, git })
      paths.set(folder, found)
    }
    return found
  }

  const record = (call: Call): void => {
    if (call.messageID === undefined) return
    calls.set(call.messageID, [...(calls.get(call.messageID) ?? []), call])
    if (calls.size > KEPT_MESSAGES) calls.delete(calls.keys().next().value!)
  }

  // The call a question is about. Inside a script only the message is known, so it can be one of several.
  const callsOf = ({ source }: Evaluation): ReadonlyArray<Call> => {
    const found = calls.get(source?.messageID ?? '') ?? []
    const same = found.filter(({ id, tool }) => id === source?.id && tool !== 'execute')
    return same.length > 0 ? same : found.filter(({ tool }) => tool !== 'execute')
  }

  const inputOf = ({ input }: Call) => (input ?? {}) as Readonly<Record<string, unknown>>

  // The risk of each part of a shell command, in the order of the parts.
  const shellRisks = async (
    event: Evaluation,
    context: RiskContext,
  ): Promise<ReadonlyArray<string | undefined>> => {
    const { resources } = event
    if (typeof event.metadata?.reason === 'string') return resources.map(() => "runs a command it can't read")
    const keys = resources.map(part => outerOf(part, context.variables))
    const candidates = callsOf(event).filter(call => {
      const { command } = inputOf(call)
      return (
        call.tool === 'shell' &&
        typeof command === 'string' &&
        resources.every(part => command.includes(part))
      )
    })
    // Without the whole command, its folder isn't known either.
    const texts: { text: string; folder: string | undefined }[] = candidates.map(call => {
      const { command, workdir } = inputOf(call)
      const folder =
        typeof workdir === 'string' ? context.paths.follow(context.session, workdir) : context.session
      return { text: command as string, folder }
    })
    const risks: (string | undefined)[] = resources.map(() => undefined)
    for (const { text, folder } of texts) {
      const judged = await judge(text, folder, context)
      for (const [i, part] of resources.entries()) {
        // A part that isn't in our own reading of the command is judged alone, in a folder that isn't known.
        const same = judged?.filter(({ words }) => words === keys[i])
        const found =
          same !== undefined && same.length > 0
            ? same
            : ((await judge(part, undefined, context, 0, text)) ?? [
                { reason: "runs a command it can't read" },
              ])
        risks[i] ??= found.find(({ reason }) => reason !== undefined)?.reason
      }
      // Ours can see what OpenCode's parts leave out: a `cd` into a private folder, or what a shell reads.
      const missed = judged?.find(
        ({ words, reason }) => reason !== undefined && !keys.includes(words),
      )?.reason
      if (missed !== undefined) risks[0] ??= missed
      if (judged === undefined) risks[0] ??= "runs a command it can't read"
    }
    if (texts.length === 0) {
      for (const [i, part] of resources.entries()) {
        risks[i] = (
          (await judge(part, undefined, context)) ?? [{ reason: "runs a command it can't read" }]
        ).find(({ reason }) => reason !== undefined)?.reason
      }
    }
    return risks
  }

  // A folder question comes before the question of the same call about the file or the command. When that one
  // will decide, this one only repeats it.
  const folderRisk = async (
    event: Evaluation,
    resource: string,
    { client, own }: Rules,
    context: RiskContext,
  ) => {
    const folder = resource.replace(/[/\\]?\*$/, '') || '/'
    const found = callsOf(event)
    if (found.length === 0) return "opens a folder for a call it can't tell"
    for (const call of found) {
      if (call.tool === 'shell') {
        // No question will come for the parts that somebody already allowed, so this one is for them.
        const { command, workdir } = inputOf(call)
        const at =
          typeof workdir === 'string' ? context.paths.follow(context.session, workdir) : context.session
        const judged = await judge(String(command ?? ''), at, context)
        const reason = judged?.find(
          each =>
            each.reason !== undefined &&
            [client, own].some(rules => say(rules, 'shell', [each.words]) === 'allow this'),
        )?.reason
        if (reason !== undefined) return reason
        if (say(client, 'shell', [String(command ?? '')]) === 'ask all') continue
      } else if (CHANGES_FILES.has(call.tool)) {
        const { path } = inputOf(call)
        const names = namesOf('edit', typeof path === 'string' ? path : `${folder}/file`, context)
        if (say(client, 'edit', names) === 'ask all' && say(own, 'edit', names) !== 'allow this') continue
        const reason = await changing(word(`${folder}/file`), undefined, context)
        if (reason !== undefined) return reason
        continue
      } else if (!READS_FILES.has(call.tool)) return `opens a folder for ${call.tool}`
      const reason = await reading(context.paths.follow(undefined, folder), context)
      if (reason !== undefined) return reason
    }
    return undefined
  }

  const risksOf = async (
    event: Evaluation,
    rules: Rules,
    context: RiskContext,
  ): Promise<ReadonlyArray<string | undefined>> => {
    const { action, resources } = event
    if (options.tools.some(pattern => matches(pattern, action)))
      return resources.map(() => `uses ${action}, which is on this repository's own list`)
    const each = (risk: (resource: string) => Promise<string | undefined>) => Promise.all(resources.map(risk))
    switch (action) {
      case 'shell':
        return shellRisks(event, context)
      case 'edit':
        return each(path => changing(word(path), context.session, context))
      case 'external_directory':
        return each(folder => folderRisk(event, folder, rules, context))
      case 'read':
        return each(async path => {
          const full = context.paths.follow(context.session, path)
          return full !== undefined && context.paths.isSecret(full)
            ? `opens a file with secrets: ${context.paths.show(full)}`
            : undefined
        })
      case 'grep': {
        const secret = callsOf(event).find(call => {
          const { path } = inputOf(call)
          const full = typeof path === 'string' ? context.paths.follow(context.session, path) : undefined
          return full !== undefined && context.paths.isSecret(full)
        })
        return resources.map(() => (secret ? 'searches a file with secrets' : undefined))
      }
      case 'opencode_api':
        return each(async request =>
          /^GET /i.test(request) ? undefined : "changes something through OpenCode's own server",
        )
      default:
        return resources.map(() => undefined)
    }
  }

  // A file is also known by its full path, which is how somebody may have written a rule about it.
  const namesOf = (action: string, resource: string, context: RiskContext) => {
    if (action !== 'edit' && action !== 'read') return [resource]
    const full = context.paths.follow(context.session, resource)
    return full === undefined || full === resource ? [resource] : [resource, full]
  }

  // What a model says of a command that our own list would let run.
  const lookAgain = async (event: Evaluation, context: RiskContext): Promise<string | undefined> => {
    if (secondLook === undefined || event.action !== 'shell') return undefined
    const whole = callsOf(event).flatMap(call => {
      const { command, workdir } = inputOf(call)
      if (typeof command !== 'string' || !event.resources.every(part => command.includes(part))) return []
      return [{ command, folder: typeof workdir === 'string' ? workdir : context.session }]
    })
    const commands =
      whole.length > 0 ? whole : [{ command: event.resources.join('\n'), folder: context.session }]
    for (const { command, folder } of commands) {
      const look = onlyShows(command) ? undefined : await secondLook(command, folder)
      if (look?.asks)
        return `may be hard to undo, according to a second look (${Math.round(look.probability * 100)}%)`
    }
    return undefined
  }

  const decide = async (event: Evaluation): Promise<void> => {
    const { action, resources } = event
    if (resources.length === 0) return
    const { permissions: client = [], location, agent } = await session(event.sessionID)
    const context: RiskContext = {
      paths: pathsIn(location.directory),
      git,
      session: location.directory,
      commands: options.commands,
      variables: new Map([
        ['HOME', home],
        ['TMPDIR', tmpdir()],
      ]),
    }
    const names = resources.map(resource => namesOf(action, resource, context))
    const clientSays = names.map(name => say(client, action, name))

    if (event.effect === 'allow') {
      // Only where the client says nothing, as in OpenCode's terminal. A client that allows was told to.
      if (!clientSays.includes('nothing') || action === 'external_directory') return
      const own = (await rulesOf(event.agent ?? agent)) ?? []
      const risks = await risksOf(event, { client, own }, context)
      const unsaid = clientSays.map(
        (says, i) => says === 'nothing' && say(own, action, names[i]!) !== 'allow this',
      )
      // What somebody allowed on purpose isn't looked at again.
      const reason =
        risks.find((risk, i) => risk !== undefined && unsaid[i]) ??
        (unsaid.every(Boolean) ? await lookAgain(event, context) : undefined)
      if (reason === undefined) return
      event.effect = 'ask'
      event.message = ask(reason)
      return
    }

    // Another plugin asked: it left a message, or the rules alone would have allowed every part.
    if (event.message !== undefined) return
    const own = await rulesOf(event.agent ?? agent)
    if (own === undefined) return
    const both = [...own, ...client]
    if (names.every(name => say(both, action, name).startsWith('allow'))) return

    const mine = names.map(name => say(own, action, name))
    const open = clientSays.map((says, i) => says === 'ask all' && mine[i] === 'allow all')
    const settled = clientSays.map(
      (says, i) => says.startsWith('allow') || (says === 'ask all' && mine[i] === 'allow this'),
    )
    // Somebody wrote a rule about this part, and it asks.
    if (open.some((each, i) => !each && !settled[i])) return
    const risks = await risksOf(event, { client, own }, context)
    const reason =
      risks.find((risk, i) => risk !== undefined && open[i]) ??
      (open.every(Boolean) ? await lookAgain(event, context) : undefined)
    if (reason !== undefined) event.message = ask(reason)
    else if (options.error === undefined) event.effect = 'allow'
  }

  const evaluate = async (event: Evaluation): Promise<void> => {
    if (event.effect === 'deny') return
    try {
      await decide(event)
    } catch (error) {
      report(error)
      // OpenCode would stop the call with this error. Asking is the careful answer.
      if (event.effect === 'allow' && ['shell', 'edit', 'opencode_api'].includes(event.action)) {
        event.effect = 'ask'
        event.message = ask("couldn't be checked: the auto-rules plugin failed")
      }
    }
  }

  return { record, evaluate }
}
