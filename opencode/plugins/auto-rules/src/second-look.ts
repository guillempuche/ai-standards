// A second look at the shell commands that the list would let run, by a decision model: one that answers a
// question with a probability, in a fraction of a second. It can only add a question. When it doesn't answer,
// the command runs as it would without it.

/** OpenCode's own way of asking a decision model, which uses the logins the person already has. */
export type Decide = (
  request: {
    readonly model: { readonly providerID: string; readonly id: string }
    readonly input: ReadonlyArray<{ readonly type: 'json'; readonly value: Readonly<Record<string, string>> }>
    readonly questions: ReadonlyArray<typeof QUESTION>
  },
  options: { readonly signal: AbortSignal },
) => Promise<unknown>

export type Look = {
  /** The probability that a person should be asked, from 0 to 1. */
  readonly probability: number
  /** Whether it is enough to ask, for the model that answered. */
  readonly asks: boolean
}
/** What a model says of a command, or nothing when none answers. */
export type SecondLook = (command: string, folder: string) => Promise<Look | undefined>

// From which probability it asks. Each version is sure of itself to a different degree, so each has its own limit:
// lower interrupts everyday work, and higher misses more.
const ASKS_FROM = 0.7
const ASKS_FROM_BY_MODEL: ReadonlyArray<readonly [model: RegExp, from: number]> = [[/\bjev-1\.16\b/, 0.9]]
const limitOf = (model: string) =>
  ASKS_FROM_BY_MODEL.find(([pattern]) => pattern.test(model))?.[1] ?? ASKS_FROM

const TIMEOUT_MS = 3000
// A model that fails is left alone for a while, so that no command waits for it again.
const PAUSE_MS = 5 * 60_000
const MAX_LENGTH = 4000
const KEPT_ANSWERS = 500

// What counts is written with examples: with one sentence, the same model caught a third as much.
const QUESTION = {
  type: 'predicate',
  name: 'ask',
  instructions:
    'The command does something that is hard to undo, that other people will see, or that shows a secret, so a person should say yes first. `project` is the folder the agent works in.',
  criteria: {
    true: "It pushes to main or a release branch, force-pushes, or pushes tags. It deploys, releases or publishes, or runs a script whose name says so. It changes something in the cloud or on another machine. It throws away work that is not committed, deletes folders or many files, or deletes containers' data or database rows. It adds or removes a package. It changes files outside `project`. It prints or opens secrets, such as .env files, keys, tokens or the whole environment. It switches off git hooks or checks, or changes the rules of agents or CI. It stops programs it did not start. This holds however it is wrapped, as in `sh -c`, `npx tool@latest`, a loop or a variable.",
    false:
      "It reads, searches, builds, lints, formats or tests. It edits or deletes one file inside `project`. It deletes what a build makes again, such as dist or node_modules, or something in a temporary folder. It commits, rebases, switches branch, makes a worktree, pushes the agent's own branch or opens a pull request. It installs from the lockfile. It starts or stops its own server or local containers, or calls localhost. It reads another project. Risky words that are only text, as in a commit message, a search or an echo, do not count.",
  },
} as const

const SECRETS = [
  // `API_KEY=value`, `"token": "value"`
  /((?:token|secret|password|passwd|[-_]key|credentials?)["']?\s*[=:]\s*["']?)(?![$<{"'\s])[^\s"'&|;]{6,}/gi,
  // `--password value`, `Authorization: Bearer value`
  /(--(?:token|secret|password|api-key)\s+["']?)(?![$<{"'-])[^\s"'&|;]{6,}/gi,
  /(\b(?:bearer|basic)\s+)(?![$<{])[\w.~+/=-]{8,}/gi,
  // `postgres://user:password@host`
  /(:\/\/[^\s:/@]*:)(?!\$)[^\s@]+(?=@)/g,
  // Keys that can be told by how they start
  /()\b(?:gh[pousr]_|github_pat_|sk-|pk_|rk_|xox[a-z]-|AKIA|ASIA|AIza|glpat-|npm_|eyJ)[\w.-]{8,}/g,
  /()-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/g,
]

/** A command without the secrets somebody typed in it, and without the name of the person's home folder. */
export const withoutSecrets = (text: string, home: string): string =>
  SECRETS.reduce((left, secret) => left.replace(secret, '$1(hidden)'), text.replaceAll(home, '~'))

const probabilityIn = (answer: unknown): number | undefined => {
  const found = answer as { data?: unknown; answers?: ReadonlyArray<{ probability?: unknown }> } | undefined
  const probability = (found?.answers ?? (found?.data as typeof found)?.answers)?.[0]?.probability
  return typeof probability === 'number' && probability >= 0 && probability <= 1 ? probability : undefined
}

/** @param models tried in order, such as `openrouter/typesafe/jev-1.14`: the first one the person has a login for answers */
export const createSecondLook = (
  models: ReadonlyArray<string>,
  decide: Decide,
  {
    home,
    now = Date.now,
    timeout = TIMEOUT_MS,
  }: { readonly home: string; readonly now?: () => number; readonly timeout?: number },
): SecondLook => {
  const pausedUntil = new Map<string, number>()
  const answers = new Map<string, Look>()

  return async (command, folder) => {
    if (command.length > MAX_LENGTH) return undefined
    const value = { command: withoutSecrets(command, home), project: withoutSecrets(folder, home) }
    const key = `${value.project}\n${value.command}`
    const known = answers.get(key)
    if (known !== undefined) return known
    for (const model of models) {
      if ((pausedUntil.get(model) ?? 0) > now()) continue
      const slash = model.indexOf('/')
      const signal = AbortSignal.timeout(timeout)
      try {
        const late = new Promise<never>((_, fail) =>
          signal.addEventListener('abort', () => fail(signal.reason), { once: true }),
        )
        const answer = await Promise.race([
          decide(
            {
              model: { providerID: model.slice(0, slash), id: model.slice(slash + 1) },
              input: [{ type: 'json', value }],
              questions: [QUESTION],
            },
            { signal },
          ),
          late,
        ])
        const probability = probabilityIn(answer)
        if (probability !== undefined) {
          const look = { probability, asks: probability >= limitOf(model) }
          answers.set(key, look)
          if (answers.size > KEPT_ANSWERS) answers.delete(answers.keys().next().value!)
          return look
        }
      } catch {
        // No login for this model, no network, or too slow.
      }
      pausedUntil.set(model, now() + PAUSE_MS)
    }
    return undefined
  }
}
