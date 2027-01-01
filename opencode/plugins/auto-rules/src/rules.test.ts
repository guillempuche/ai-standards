import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lastRule, matches, type Rule, say } from './rules.ts'

const rule = (action: string, resource: string, effect: Rule['effect']): Rule => ({
  action,
  resource,
  effect,
})

test('should match a pattern as OpenCode does', () => {
  // GIVEN patterns and the texts they are for
  const cases: [pattern: string, text: string, expected: boolean][] = [
    ['*', 'anything at all', true],
    ['git push *', 'git push origin x', true],
    ['git push *', 'git push', true], // a final ` *` is optional
    ['git push *', 'git pushx', false],
    ['git push', 'git push origin', false],
    ['*.env', 'a/b/.env', true],
    ['a?c', 'abc', true],
    ['a?c', 'ac', false],
    ['x.(y)+', 'x.(y)+', true], // the other signs are only text
    ['x.y', 'xay', false],
    ['git *', 'git a\nb', true],
    ['a\\b', 'a/b', true],
  ]
  // WHEN each one is matched
  // THEN the answer is OpenCode's
  for (const [pattern, text, expected] of cases)
    assert.equal(matches(pattern, text), expected, `${pattern} on ${text}`)
})

test('should let the last matching rule decide', () => {
  // GIVEN a general rule, one in particular, and one about something else
  const rules = [rule('shell', '*', 'allow'), rule('shell', 'git push *', 'deny'), rule('edit', '*', 'ask')]
  // WHEN a push and another command are looked up
  // THEN each gets the last rule that is about it
  assert.equal(lastRule(rules, 'shell', ['git push'])?.effect, 'deny')
  assert.equal(lastRule(rules, 'shell', ['ls'])?.effect, 'allow')
  assert.equal(lastRule(rules, 'read', ['a']), undefined)
})

test('should find a rule about a file by any of its names', () => {
  // GIVEN a rule written with the full path
  const rules = [rule('edit', '/code/app/docs/*', 'deny')]
  // WHEN the file comes with its relative and its full path
  // THEN the rule is found
  assert.equal(lastRule(rules, 'edit', ['docs/a.md', '/code/app/docs/a.md'])?.effect, 'deny')
})

test('should tell a rule for everything from a rule for one thing', () => {
  // GIVEN what T3 Code's Auto sends, and what it adds after "allow for this session"
  const auto = [rule('shell', '*', 'ask')]
  const answered = [...auto, rule('shell', 'git status *', 'allow')]
  // WHEN the rules are asked about a command
  // THEN a general rule and one in particular are told apart
  assert.equal(say(auto, 'shell', ['git status']), 'ask all')
  assert.equal(say(answered, 'shell', ['git status']), 'allow this')
  assert.equal(say(answered, 'shell', ['ls']), 'ask all')
  assert.equal(say([rule('*', '*', 'allow')], 'shell', ['ls']), 'allow all')
  assert.equal(say([rule('shell', 'ls', 'ask')], 'shell', ['ls']), 'other')
  assert.equal(say([rule('shell', '*', 'deny')], 'shell', ['ls']), 'other')
  assert.equal(say([], 'shell', ['ls']), 'nothing')
})
