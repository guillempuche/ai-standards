// OpenCode's permission rules, matched as OpenCode matches them: a list of rules, and the last one that
// matches wins. The hook gets only the result, so this finds out again which rule gave it.

export type Effect = 'allow' | 'ask' | 'deny'

export type Rule = { readonly action: string; readonly resource: string; readonly effect: Effect }

// macOS and Windows open the same file whatever its capitals, so there OpenCode ignores them for files.
const IGNORES_CASE = process.platform === 'darwin' || process.platform === 'win32'
const FILES = new Set(['read', 'edit', 'external_directory'])

/** `*` is any text and `?` is one character. A final ` *` is optional, so `git push *` also matches `git push`. */
export const matches = (pattern: string, text: string, ignoreCase = false): boolean => {
  const source = pattern
    .replaceAll('\\', '/')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
    .replace(/ \.\*$/, '( .*)?')
  return new RegExp(`^${source}$`, ignoreCase ? 'si' : 's').test(text.replaceAll('\\', '/'))
}

/** The rule that decides, for an action on something that can have several names, such as a relative and an absolute path. */
export const lastRule = (
  rules: ReadonlyArray<Rule>,
  action: string,
  names: ReadonlyArray<string>,
): Rule | undefined =>
  rules.findLast(
    rule =>
      matches(rule.action, action) &&
      names.some(name => matches(rule.resource, name, IGNORES_CASE && FILES.has(action))),
  )

/** What a list of rules says of one part of a call. */
export type Say =
  /** No rule is about it. */
  | 'nothing'
  /** A rule for everything of its kind, such as `shell *`. */
  | 'allow all'
  | 'ask all'
  /** A rule for this in particular, such as `git push *`. */
  | 'allow this'
  /** It asks for this in particular, or refuses it. */
  | 'other'

export const say = (rules: ReadonlyArray<Rule>, action: string, names: ReadonlyArray<string>): Say => {
  const rule = lastRule(rules, action, names)
  if (rule === undefined) return 'nothing'
  const all = rule.resource === '*'
  if (rule.effect === 'allow') return all ? 'allow all' : 'allow this'
  return rule.effect === 'ask' && all ? 'ask all' : 'other'
}
