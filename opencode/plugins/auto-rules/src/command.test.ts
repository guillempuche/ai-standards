import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Command, readCommand, variablesOf } from './command.ts'

const commands = (text: string, variables?: Record<string, string>): Command[] => {
  const steps = readCommand(text, { variables: new Map(Object.entries(variables ?? {})) })
  assert.ok(steps, `can't read: ${text}`)
  return steps.filter(step => step.type === 'command')
}
/** The words of each command: `a b; c` gives [['a', 'b'], ['c']]. */
const words = (text: string, variables?: Record<string, string>) =>
  commands(text, variables).map(command => command.words.map(({ text }) => text))

test('should split a text into its commands', () => {
  // GIVEN the ways of joining commands
  // WHEN the text is read
  // THEN there are two commands
  for (const joined of ['a b && c', 'a b || c', 'a b; c', 'a b | c', 'a b & c', 'a b\nc', 'a b |& c'])
    assert.deepEqual(words(joined), [['a', 'b'], ['c']], joined)
})

test('should give the words as the program would get them', () => {
  // GIVEN one command, written in several ways
  const ways = [
    'git push main',
    'git  push   main',
    `git "push" 'main'`,
    'git pu"sh" main',
    'git \\\n push main',
  ]
  // WHEN it is read
  // THEN the words are the same
  for (const way of [...ways, "git $'push' main", 'git p\\ush main'])
    assert.deepEqual(words(way), [['git', 'push', 'main']], way)
})

test('should not take the text inside quotes as commands', () => {
  // GIVEN a commit message with a command in it
  // WHEN it is read
  // THEN it stays one word
  assert.deepEqual(words('git commit -m "a; rm -rf x && b"'), [['git', 'commit', '-m', 'a; rm -rf x && b']])
  assert.deepEqual(words("echo 'a | b' # rm x"), [['echo', 'a | b']])
})

test('should find the commands inside other commands', () => {
  // GIVEN a command in `$( )`, in backticks, in a group and inside quotes
  // WHEN each text is read
  // THEN the inner command is there, before the one that uses it
  assert.deepEqual(words('echo $(git push)')[0], ['git', 'push'])
  assert.deepEqual(words('echo `git push`')[0], ['git', 'push'])
  assert.deepEqual(words('echo "now: $(git push)"')[0], ['git', 'push'])
  assert.deepEqual(words('(cd a && rm b); c'), [['cd', 'a'], ['rm', 'b'], ['c']])
  assert.deepEqual(words('diff <(git show a) b')[0], ['git', 'show', 'a'])
  assert.deepEqual(words("echo '$(git push)'"), [['echo', '$(git push)']])
  // AND a bracket that is only text doesn't end it
  assert.deepEqual(words('echo $(ls a\\) && git push) b')[1], ['git', 'push'])
})

test('should find the commands of loops, conditions and functions', () => {
  assert.deepEqual(words('for f in *.ts; do rm "$f"; done'), [['rm', '$f']])
  assert.deepEqual(words('if test -f a; then rm a; else ls; fi'), [['test', '-f', 'a'], ['rm', 'a'], ['ls']])
  assert.deepEqual(words('while true; do ls; done'), [['true'], ['ls']])
  assert.deepEqual(words('clean() { rm a; }; clean'), [['rm', 'a'], ['clean']])
  assert.deepEqual(words('function clean { rm a; }; clean'), [['rm', 'a'], ['clean']])
  assert.deepEqual(words('case $x in a) rm a;; *) ls;; esac'), [['rm', 'a'], ['ls']])
  assert.deepEqual(words('[[ a > b ]] && ls'), [['ls']])
})

test('should keep a heredoc as the input of its command', () => {
  // GIVEN a heredoc with text that looks like a command, and a command after it
  const [first, second] = commands("cat > a <<'EOF' && ls\nrm -rf x\nEOF")
  // WHEN it is read
  // THEN the text is the input of `cat`, and not a command
  assert.equal(first?.input, 'rm -rf x')
  assert.deepEqual(
    second?.words.map(({ text }) => text),
    ['ls'],
  )
  assert.equal(commands("git commit -m \"$(cat <<'EOF'\nit's done\nEOF\n)\"").length, 2)
  assert.equal(commands('cat <<-EOF\n\tx\n\tEOF\nls').length, 2)
  assert.equal(commands('sh <<< "git push"')[0]?.input, 'git push')
})

test('should say where the output goes', () => {
  const to = (text: string) => commands(text)[0]?.redirects.map(({ op, to }) => `${op} ${to.text}`)
  assert.deepEqual(to('a > b 2> c'), ['> b', '> c'])
  assert.deepEqual(to('a >> b'), ['>> b'])
  assert.deepEqual(to('a &> b'), ['&> b'])
  // `2>&1` joins two outputs and writes no file.
  assert.deepEqual(to('a 2>&1'), [])
  assert.deepEqual(to('a >&2'), [])
})

test('should mark what only the shell can work out', () => {
  // GIVEN a known variable, an unknown one and a pattern
  const [known, unknown, pattern, quoted] = commands('x $A $B *.ts "*.ts"', { A: '/a' })[0]!.words.slice(1)
  // WHEN the command is read
  // THEN the known one is filled in, and the others are marked
  assert.deepEqual(known, { text: '/a', open: false, glob: false, source: '$A' })
  assert.equal(unknown?.open, true)
  assert.equal(pattern?.glob, true)
  assert.equal(quoted?.glob, false)
  // `[` alone is a program and not a pattern.
  assert.equal(commands('[ -n a ]')[0]?.words[0]?.glob, false)
})

test('should fill in the home folder', () => {
  assert.deepEqual(words('ls ~/a ~', { HOME: '/me' }), [['ls', '/me/a', '/me']])
  assert.deepEqual(words('ls a~', { HOME: '/me' }), [['ls', 'a~']])
})

test('should tell a variable in front from the program', () => {
  const [command] = commands('A=1 B="2 3" node x')
  assert.deepEqual(
    command?.assigns.map(([name, { text }]) => [name, text]),
    [
      ['A', '1'],
      ['B', '2 3'],
    ],
  )
  assert.deepEqual(
    command?.words.map(({ text }) => text),
    ['node', 'x'],
  )
  assert.equal(commands('T=$(gh auth token)')[0]?.into, 'T')
})

test('should give up on a text it cannot follow', () => {
  // GIVEN texts that are broken, or too long
  // WHEN they are read
  // THEN there is no answer, so that whoever asked can be careful
  for (const broken of [
    'echo "a',
    "echo 'a",
    "echo $'a",
    'echo `a',
    'echo $(a',
    'echo $(a # b',
    'echo ${a',
    'x=$(cat <<EOF\na)',
    '[[ a',
    `echo ${'a'.repeat(70_000)}`,
  ])
    assert.equal(readCommand(broken), undefined, broken.slice(0, 20))
})

test('should follow the variables that a command sets', () => {
  const known = new Map<string, string | undefined>([['HOME', '/me']])
  const after = (text: string, name: string) => variablesOf(text, known).get(name)
  // GIVEN a value, one that uses another, and the same with `export`
  assert.equal(after('A=/x; B=$A/y; ls $B', 'B'), '/x/y')
  assert.equal(after('export A=/x', 'A'), '/x')
  // GIVEN two values, a value from a command, and the variable of a loop
  // THEN it can't be known
  assert.equal(after('A=1; A=2', 'A'), undefined)
  assert.equal(after('A=$(date)', 'A'), undefined)
  // AND one that is known only in part keeps what is
  assert.equal(after('A=/tmp/run-$(date).log', 'A'), '/tmp/run-$(date).log')
  assert.equal(after('A=1; for A in 2 3; do ls; done', 'A'), undefined)
  assert.equal(after('for A in $(ls); do ls; done', 'A'), undefined)
  assert.equal(after('while read -r A; do ls; done', 'A'), undefined)
  // AND a variable in front of a program is only that program's
  assert.equal(after('HOME=/other node x', 'HOME'), '/me')
})

test('should give the variable of a loop the value of each round', () => {
  // GIVEN a loop over two values, and a variable made from it
  const text = 'for f in a.ts "b c.ts"; do out=$f.txt; done'
  // WHEN each round is read
  const inRound = (round: number) => variablesOf(text, new Map(), { round })
  // THEN both follow the round
  assert.equal(inRound(0).get('f'), 'a.ts')
  assert.equal(inRound(0).get('out'), 'a.ts.txt')
  assert.equal(inRound(1).get('f'), 'b c.ts')
  // AND a loop that is too long isn't followed
  const long = `for f in ${'x '.repeat(21)}; do ls; done`
  assert.equal(variablesOf(long, new Map()).get('f'), undefined)
})

test('should split a variable without quotes, as a shell does', () => {
  // GIVEN a command and its first words kept in a variable
  // WHEN it is used without quotes, and with them
  // THEN only the first is several words
  assert.deepEqual(words('$CMD origin main', { CMD: 'git push' }), [['git', 'push', 'origin', 'main']])
  assert.deepEqual(words('$CMD "$CMD"', { CMD: 'a b' }), [['a', 'b', 'a b']])
})

test('should work out the usual ways of cutting a value', () => {
  const cut = (way: string) => words(`x ${way}`, { F: 'src/list.test.ts' })[0]?.[1]
  assert.equal(cut('"${F%.ts}.js"'), 'src/list.test.js')
  assert.equal(cut('${F%/*}'), 'src')
  assert.equal(cut('${F%.*}'), 'src/list.test')
  assert.equal(cut('${F##*/}'), 'list.test.ts')
  assert.equal(cut('${F#src/}'), 'list.test.ts')
  assert.equal(cut('${G:-/tmp/x}'), '/tmp/x')
  // AND leave the rest as it is written
  assert.equal(cut('${G%.ts}'), '${G%.ts}')
  assert.equal(cut('${F%%[0-9]*}'), '${F%%[0-9]*}')
})

test('should ask what a command prints, with the ones that ran before it', () => {
  // GIVEN a reader that knows one command, and a part in brackets that doesn't count
  const asked: string[][] = []
  const steps = readCommand('cd a; (cd b); x "$(pwd)/c" $PWD', {
    outputOf: (commands, before) => {
      asked.push([...before, ...commands].map(each => each.words.map(({ text }) => text).join(' ')))
      return '/here'
    },
  })
  // THEN the answer takes its place, also for `$PWD`
  const last = steps?.filter(step => step.type === 'command').at(-1)
  assert.deepEqual(
    last?.words.map(({ text }) => text),
    ['x', '/here/c', '/here'],
  )
  assert.deepEqual(asked, [
    ['cd a', 'pwd'],
    ['cd a', 'pwd'],
  ])
})

test('should skip the comments inside a command', () => {
  assert.deepEqual(words("x=$(\n # don't count (these\n ls a\n)")[0], ['ls', 'a'])
})

test('should read what looks special and is only text or a number', () => {
  // GIVEN a sum, a list, the words of a script, and an escaped line
  const last = (text: string) => commands(text).at(-1)?.words
  assert.equal(last('echo $((1 + 2)) b')?.length, 3)
  assert.equal(last('echo $((1 + 2))')?.[1]?.open, true)
  assert.deepEqual(
    commands('A=(a b "c d"); ls').map(command => command.words.length),
    [0, 1],
  )
  assert.equal(last('echo "$1" $@')?.[1]?.open, true)
  assert.deepEqual(words('echo "a\\\nb" $\'c\\td\''), [['echo', 'ab', 'c\td']])
  assert.deepEqual(words('echo "$(echo "a \\" b")"')[0], ['echo', 'a " b'])
})
