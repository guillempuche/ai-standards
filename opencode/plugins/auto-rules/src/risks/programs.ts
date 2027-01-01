// Which check each program has. A program that isn't here is everyday, unless its name says otherwise.

import { type Word, word } from '../command.ts'
import { type Call, type Check, first, innerOf, isHelp, isTrial, named, optionsOf, textsOf } from './call.ts'
import { changing, changingAll, changingOutside, deleting, FOUND, listing } from './files.ts'
import { git, host } from './git.ts'
import { installer, javascript, nix, python, runner, toolchain } from './packages.ts'
import { migrations, SERVER_PROGRAMS } from './servers.ts'

const all = (names: string, check: Check) => Object.fromEntries(names.split(' ').map(name => [name, check]))

// ---- This machine

const SETTINGS = "changes this machine's settings or services"
const settings =
  (reads: RegExp): Check =>
  ({ words }) =>
    words.length === 0 || reads.test(textsOf(words).join(' ')) ? undefined : SETTINGS

const ENVIRONMENT = 'prints the whole environment, secrets included'
const SENSITIVE_NAME =
  /(?:^|_)(?:token|secret|password|passwd|pgpassword|key|credentials?|auth)(?:_|$)|(?:^|_)(?:database|db|mongo\w*|mysql|pg|postgres\w*|redis)_(?:url|uri|dsn)$/i

// Variables that say how the machine is set up, and hold no secrets.
const SETUP =
  /^(?:CI|GIT_\w*|HOME|LANG|LC_\w*|NIX\w*|NODE|NODE_(?:ENV|OPTIONS|VERSION)|PATH|PWD|SHELL|TERM\w*|TMPDIR|VITEST\w*)$/

// `env | cut -d= -f1` shows only the names, and `env | grep '^NODE'` only the ones it looks for.
const showsLittle = ({ next }: Call) => {
  const [program, ...words] = next?.words ?? []
  const texts = textsOf(words).join(' ')
  if (program?.text === 'cut') return /-d ?=.*-f ?1$/.test(texts)
  if (program?.text === 'sed') return /^s\/=\.\*\/\//.test(texts)
  const { rest, has } = optionsOf(words)
  // `^(NODE|PATH)`: each name, from the start of the line.
  const names = /^\^(?:\((\w+(?:\|\w+)*)\)|(\w+))=?$/.exec(rest[0]?.text ?? '')
  return (
    /^e?grep$/.test(program?.text ?? '') &&
    !has('-v', '--invert-match') &&
    names !== null &&
    (names[1] ?? names[2]!).split('|').every(name => SETUP.test(name))
  )
}
const environment = (call: Call) => (showsLittle(call) ? undefined : ENVIRONMENT)

const declaring: Check = call =>
  call.words.length === 0 || (call.words.length === 1 && /^-[px]$/.test(call.words[0]!.text))
    ? environment(call)
    : undefined

const printing: Check = ({ words, context }) =>
  words.some(
    ({ text, open }) =>
      open &&
      // `${TOKEN:+set}` says only whether there is one.
      [...text.matchAll(/\$\{?(\w+)(?!:?\+)\b(?!:?\+)/g)].some(
        ([, name]) => (name !== 'key' && SENSITIVE_NAME.test(name!)) || context.state?.tokens.has(name!),
      ),
  )
    ? 'prints a secret'
    : undefined

const STOPS = 'stops programs by name, whoever started them'
const STOPS_FOUND = 'stops programs it finds, whoever started them'
const kill: Check = ({ words, context }) =>
  words.some(
    ({ text, open }) =>
      open &&
      (/[$`].*\b(?:pgrep|pidof|lsof|ps)\b/.test(text) ||
        [...text.matchAll(/\$\{?(\w+)/g)].some(([, name]) => context.state?.finds.has(name!))),
  )
    ? STOPS_FOUND
    : undefined

const FULL_RIGHTS = "runs with the machine's full rights"
const OFF = 'turns the machine off'

// Programs that keep secrets. `infisical run -- pnpm dev` only gives them to another program.
const vault: Check = call => {
  const { name, words } = call
  const at = words.findIndex(({ text }) => text === '--')
  if (at !== -1 && /^(?:run|exec)$/.test(words[0]?.text ?? '')) return call.run(words.slice(at + 1))
  return isHelp(words) || words.length === 0 ? undefined : `may print or change secrets with ${name}`
}

// Other agents, which could do what this one would have asked about.
const UNASKED =
  /--dangerously|--yolo|--approval-mode[= ]yolo|--full-auto|--auto(?:\s|$)|--allow-all-tools|--yes-always|bypassPermissions|danger-full-access|(?:-a|--ask-for-approval)[= ]never/
const agent: Check = ({ name, words }) => {
  if (isHelp(words)) return undefined
  const text = textsOf(words).join(' ')
  const { has } = optionsOf(words)
  const short = (name === 'gemini' && has('-y')) || (name === 'cursor-agent' && has('-f', '--force'))
  if (short || UNASKED.test(text)) return `starts ${name} without its questions`
  if (name === 'opencode' && /^api (?!get\b)/i.test(text))
    return "changes something through OpenCode's own server"
  return /^(?:login|logout)\b|^(?:auth|plugins?|mcp) (?!list|ls|get|check|status)\w/.test(text)
    ? `changes how ${name} is set up`
    : undefined
}

const uninstalling: Check = ({ name, words }) =>
  words[0]?.text === 'uninstall' ? `switches off the checks of ${name}` : undefined

// ---- Changing files

/** Every word that isn't an option is a file it changes. */
const writes =
  (valued = ''): Check =>
  call =>
    changingAll(optionsOf(call.words, valued).rest, call)
/** Only the last word is. */
const writesLast =
  (valued = ''): Check =>
  call =>
    changingAll(optionsOf(call.words, valued).rest.slice(-1), call)

const MODE = /^(?:\d{3,4}|[ugoa]*[-+=][rwxXstugoa,+=-]*)$/
// The mode can look like an option: `chmod -x .husky/pre-commit`.
const chmod: Check = call => {
  const mode = call.words.findIndex(({ text }) => MODE.test(text))
  return changingAll(
    call.words.filter(({ text }, i) => i !== mode && !/^-[RfvhHLP]+$|^--/.test(text)),
    call,
  )
}

const sed: Check = call => {
  const { rest, has } = optionsOf(call.words, '-e --expression -f --file')
  if (!call.words.some(({ text }) => /^(?:-[a-zE]*i|--in-place)/.test(text))) return undefined
  // macOS writes `sed -i ''`, and that empty text isn't the script.
  const words = rest.filter(({ text }) => text !== '')
  return changingAll(words.slice(has('-e', '--expression', '-f', '--file') ? 0 : 1), call)
}

const perl: Check = call => {
  if (!call.words.some(({ text }) => /^-[a-z0-9]*i/.test(text))) return interpreter(call)
  const code = call.words.findIndex(({ text }) => /^-[a-z0-9]*e$/.test(text))
  return changingAll(
    call.words.slice(code === -1 ? 0 : code + 2).filter(({ text }) => !text.startsWith('-')),
    call,
  )
}

// What a file says stays the same, so only whose file it is matters.
const formatter: Check = ({ name, words, folder, context }) => {
  const { rest, has } = optionsOf(words, '-c --config --ext --parser')
  // `biome check --write src`
  const targets = name === 'biome' ? rest.slice(1) : rest
  return has('--write', '--fix', '-w')
    ? first(targets, target => changingOutside(target, folder, context))
    : undefined
}

// ---- Commands that start others

const shell: Check = call => {
  const { words, command } = call
  const own = innerOf(words, '-o -O --rcfile --init-file')
  const options = words.slice(0, words.length - own.length)
  if (options.some(({ text }) => /^-[a-z]*c[a-z]*$/.test(text))) {
    const script = own[0]
    return script === undefined || script.open ? "runs a command it can't tell" : call.read(script.text)
  }
  // `curl … | bash -s -- --yes`: the words are for what it reads.
  const file = options.some(({ text }) => /^-[a-z]*s$/.test(text)) ? undefined : own[0]
  if (file !== undefined)
    return file.open ? "runs a script it can't tell" : call.run(own, { namesSeen: true })
  if (isHelp(words)) return undefined
  return command.input === undefined
    ? "runs commands it can't see: they come from another program"
    : call.read(command.input)
}

const interpreter: Check = call => {
  const { name, words, command } = call
  if (words.length === 0 || (words.length === 1 && words[0]!.text === '-'))
    return command.piped && command.input === undefined
      ? "runs code it can't see: it comes from another program"
      : undefined
  const { rest, has, value } = optionsOf(
    words,
    '-e --eval -p --print -c -m -r --require --import --loader -W -X --env-file --config',
  )
  // `python -m pip install x`
  const module = name.startsWith('python') ? value('-m') : undefined
  if (module !== undefined)
    return (
      named(module.text.split('.').at(-1)) ??
      call.run(words.slice(words.indexOf(module)), { namesSeen: true })
    )
  if (has('-e', '--eval', '-p', '--print', '-c', '--test')) return undefined
  const script = (name === 'bun' || name === 'deno') && rest[0]?.text === 'run' ? rest[1] : rest[0]
  // The commands of Laravel and Django.
  if (/(?:^|\/)(?:artisan|manage\.py)$/.test(script?.text ?? ''))
    return migrations({ ...call, words: words.slice(words.indexOf(script!) + 1) })
  return named(script?.text)
}

const bun: Check = call => {
  const sub = optionsOf(call.words, '--filter --cwd -F').rest[0]?.text
  return sub === undefined || /[./]/.test(sub) ? interpreter(call) : javascript(call)
}

const deno: Check = call => {
  const [sub, what] = textsOf(optionsOf(call.words).rest)
  if (sub === 'task') return named(what)
  return /^(?:add|install|remove|publish)$/.test(sub ?? '') ? toolchain(call) : interpreter(call)
}

// A word with `{}` in it, which stands for a file that the command finds.
const filled = (each: Word, mark: string, found: string): Word => {
  if (!each.text.includes(mark)) return each
  const text = each.text.replaceAll(mark, each.text === mark ? found : FOUND)
  // A script given to `sh -c` is read as a script.
  return { text, open: !/\s/.test(text), glob: each.glob }
}

const find: Check = async call => {
  const { words } = call
  const texts = textsOf(words)
  const start = texts.findIndex(text => /^[-(!]/.test(text))
  const roots = words.slice(0, start === -1 ? words.length : start)
  const from = roots.length > 0 ? roots : [word('.')]
  if (texts.includes('-delete')) {
    const reason = await deleting(from, true, call)
    if (reason) return reason
  }
  for (const [i, text] of texts.entries()) {
    if (!/^-(?:exec|execdir|ok|okdir)$/.test(text)) continue
    const end = texts.findIndex((other, at) => at > i && (other === ';' || other === '+'))
    for (const root of from) {
      const found = root.open ? FOUND : `${root.text.replace(/\/$/, '')}/${FOUND}`
      const inner = words.slice(i + 1, end === -1 ? words.length : end).map(each => filled(each, '{}', found))
      const reason = await call.run(inner)
      if (reason) return reason
    }
  }
  return undefined
}

const fd: Check = call => {
  const at = call.words.findIndex(({ text }) => /^(?:-x|-X|--exec|--exec-batch)$/.test(text))
  if (at === -1) return undefined
  const roots = optionsOf(call.words.slice(0, at), '-e -t -E -d').rest.slice(1)
  const found = roots[0]?.open ? FOUND : `${roots[0]?.text ?? '.'}/${FOUND}`
  return call.run([...call.words.slice(at + 1), { text: found, open: true, glob: false }])
}

const xargs: Check = call => {
  const inner = innerOf(call.words, '-I -n -P -L -d -s -E -a --arg-file --max-args --max-procs')
  if (/^(?:kill|killall|pkill)$/.test(inner[0]?.text ?? '')) return STOPS_FOUND
  if (inner.length === 0) return undefined
  const found = listing(call.pipe) ?? FOUND
  const mark = optionsOf(call.words.slice(0, call.words.length - inner.length), '-I').value('-I')?.text
  return call.run(
    mark === undefined
      ? [...inner, { text: found, open: true, glob: false }]
      : inner.map(each => filled(each, mark, found)),
  )
}

const ASSIGNMENT = /^[A-Za-z_]\w*=/
/** What is left after `A=1 B=2` at the start. */
const afterAssignments = (words: ReadonlyArray<Word>) => {
  const at = words.findIndex(({ text }) => !ASSIGNMENT.test(text))
  return at === -1 ? [] : words.slice(at)
}

/** A program that only starts another, after its own options and `skip` more words. */
const wraps =
  (valued = '', skip = 0): Check =>
  call =>
    call.run(afterAssignments(innerOf(innerOf(call.words, valued).slice(skip), valued)))

// `tmux send-keys -t dev 'pnpm dev' Enter`, `tmux new-session -d 'pnpm dev'`
const tmux: Check = call => {
  const sub = call.words[0]?.text ?? ''
  if (sub === 'kill-server') return STOPS
  if (/^(?:send-keys|send)$/.test(sub)) {
    const { rest } = optionsOf(call.words.slice(1), '-t -N')
    return call.read(
      textsOf(rest)
        .filter(text => !/^(?:Enter|Escape|Space|Tab|C-\w)$/.test(text))
        .join(' '),
    )
  }
  if (!/^(?:new|new-session|neww|new-window|splitw|split-window|respawn-pane)$/.test(sub)) return undefined
  const inner = innerOf(call.words.slice(1), '-s -t -n -c -x -y -e -F -l -p')
  return inner.length === 1 ? call.read(inner[0]!.text) : call.run(inner)
}

// `screen -dmS name command`
const screen: Check = call => {
  const at = call.words.findIndex(({ text }) => /^-\w*S$/.test(text))
  return call.run(at === -1 ? innerOf(call.words) : call.words.slice(at + 2))
}

// What sets up a shell for a tool, and is known to only do that.
const SETS_UP =
  /^\$\((?:brew shellenv|direnv hook|fnm env|jenv init|mise (?:activate|env)|nodenv init|pyenv init|rbenv init|ssh-agent|starship init|zoxide init)\b[^;&|]*\)$/
const evaluating: Check = ({ words, read }) => {
  if (words.length === 1 && SETS_UP.test(words[0]!.text)) return undefined
  return words.some(({ open }) => open) ? "runs a command it can't tell" : read(textsOf(words).join(' '))
}

const sourcing: Check = ({ words }) =>
  words[0]?.open ? "runs a script it can't tell" : named(words[0]?.text)

// ---- Names of targets

/** `make deploy`: what it does is in the name. `MODE=production` is a value and not a target. */
const targets =
  (valued: string, most = Number.POSITIVE_INFINITY): Check =>
  ({ words }) => {
    const { rest, has } = optionsOf(words, valued)
    if (has('-n', '--dry-run', '--dry')) return undefined
    const names = textsOf(rest).filter(text => !text.includes('='))
    return first(names.slice(0, most), text => named(text))
  }

const nx: Check = ({ words }) => {
  const { rest, value } = optionsOf(
    words,
    '-c --configuration -p --projects --base --head --target -t --targets',
  )
  const names = [
    ...textsOf(rest).map(text => text.split(':').at(1) ?? text),
    value('--target', '-t', '--targets')?.text,
  ]
  return first(names, named)
}

const mise: Check = call => {
  const sub = call.words[0]?.text ?? ''
  const at = call.words.findIndex(({ text }) => text === '--')
  if (/^(?:exec|x)$/.test(sub)) return at === -1 ? undefined : call.run(call.words.slice(at + 1))
  if (/^(?:run|r)$/.test(sub)) return named(optionsOf(call.words.slice(1)).rest[0]?.text)
  const named_ = optionsOf(call.words).rest.length > 1
  return sub === 'use' || sub === 'trust' || sub === 'upgrade' || (sub === 'install' && named_)
    ? 'installs or changes a package'
    : undefined
}

const PUBLISHES_RELEASE = 'publishes a release'

export const PROGRAMS: Readonly<Record<string, Check>> = {
  ...SERVER_PROGRAMS,
  git,
  ...all('gh glab hub', host),
  // Packages
  ...all('npm pnpm yarn', javascript),
  corepack: wraps(),
  bun,
  deno,
  ...all('npx bunx pnpx uvx', call => runner(call.words, call)),
  pipx: call => (call.words[0]?.text === 'run' ? runner(call.words.slice(1), call) : installer(call)),
  ...all('pip pip3 uv', python),
  ...all(
    'poetry pipenv pdm rye hatch conda mamba cargo go gem bundle composer dotnet flutter nvm volta rustup',
    toolchain,
  ),
  ...all('brew apt apt-get dnf yum pacman port snap mas', installer),
  ...all('nix nix-env nix-shell nix-collect-garbage nix-channel', nix),
  // This machine
  ...all('sudo doas su', () => FULL_RIGHTS),
  launchctl: settings(/^(?:list|print|blame|dumpstate)\b/),
  systemctl: settings(/^(?:--user )?(?:status|list|show|is-|cat)/),
  service: settings(/status/),
  crontab: settings(/^-l/),
  defaults: settings(/^(?:read|find|domains|help)/),
  diskutil: settings(/^(?:list|info|activity)/),
  networksetup: settings(/^-(?:get|list|is)/),
  scutil: settings(/^--(?:get|dns|proxy|nwi)/),
  colima: settings(/^(?:start|stop|status|list|ssh|version)/),
  xcrun: settings(/^(?!simctl (?:erase|delete))/),
  chsh: () => SETTINGS,
  passwd: () => 'changes a password',
  osascript: () => 'controls other apps',
  ...all('shutdown reboot halt', () => OFF),
  ...all('killall pkill', () => STOPS),
  kill,
  fuser: call => (optionsOf(call.words).has('-k') ? STOPS_FOUND : undefined),
  pm2: call => (/^(?:delete|kill|stop) ?(?:all)?$/.test(textsOf(call.words).join(' ')) ? STOPS : undefined),
  ...all('security op bw pass vault infisical doppler sops aws-vault', vault),
  ...all('opencode claude codex gemini copilot cursor-agent aider', agent),
  ...all('lefthook pre-commit husky', uninstalling),
  // Files
  rm: call => {
    const { rest, has } = optionsOf(call.words)
    return deleting(rest, has('-r', '-R', '--recursive'), call)
  },
  shred: call => deleting(optionsOf(call.words, '-n --iterations -s --size').rest, false, call),
  trash: call => deleting(call.words, true, call),
  find,
  ...all('fd fdfind', fd),
  ...all('rmdir unlink tee', writes()),
  mkdir: writes('-m --mode'),
  touch: writes('-d -r -t'),
  truncate: writes('-s --size -r --reference'),
  chmod,
  ...all('chown chgrp', call => changingAll(optionsOf(call.words).rest.slice(1), call)),
  cp: call => {
    const { rest, value } = optionsOf(call.words, '-t --target-directory -S --suffix')
    const target = value('-t', '--target-directory') ?? (rest.length > 1 ? rest.at(-1) : undefined)
    return target && changingAll([target], call)
  },
  mv: call => {
    const { rest, value } = optionsOf(call.words, '-t --target-directory -S --suffix')
    const target = value('-t', '--target-directory')
    return changingAll(target ? [...rest, target] : rest, call)
  },
  ln: writesLast('-t --target-directory'),
  install: writesLast('-m --mode -o -g -t'),
  ditto: writesLast(),
  ...all('sed gsed', sed),
  perl,
  yq: call =>
    optionsOf(call.words).has('-i', '--inplace')
      ? changingAll(optionsOf(call.words).rest.slice(1), call)
      : undefined,
  ...all('prettier eslint biome', formatter),
  patch: call => changing(word('.'), call.folder, call.context),
  dd: call =>
    changingAll(
      call.words
        .filter(({ text }) => text.startsWith('of='))
        .map(each => ({ ...each, text: each.text.slice(3) })),
      call,
    ),
  tar: call => {
    const { has, value } = optionsOf(call.words, '-f --file -C --directory')
    const old = /^[a-z]*x[a-z]*$/.test(call.words[0]?.text ?? '')
    if (!old && !has('-x', '--extract')) return undefined
    return changing(value('-C', '--directory') ?? word('.'), call.folder, call.context)
  },
  unzip: call => {
    const { has, value } = optionsOf(call.words, '-d')
    return has('-l', '-t', '-p') ? undefined : changing(value('-d') ?? word('.'), call.folder, call.context)
  },
  // Secrets in the environment
  env: call => {
    const inner = afterAssignments(innerOf(call.words, '-u --unset -C --chdir -S'))
    return inner.length > 0 ? call.run(inner) : isHelp(call.words) ? undefined : environment(call)
  },
  printenv: call => {
    const names = textsOf(call.words).filter(text => !text.startsWith('-'))
    if (names.length === 0) return environment(call)
    return names.some(name => SENSITIVE_NAME.test(name))
      ? 'prints the environment, secrets included'
      : undefined
  },
  ...all('export declare typeset', declaring),
  set: call => (call.words.length === 0 ? ENVIRONMENT : undefined),
  ...all('echo printf', printing),
  ps: call =>
    call.words.some(({ text }) => /^(?:e\w*ww?|\w+e\w*ww?|-E)$/.test(text))
      ? 'prints the environment of other programs'
      : undefined,
  // Scripts and code
  ...all('source .', sourcing),
  ...all('sh bash zsh dash fish ksh', shell),
  ...all('node tsx python python3 ruby php', interpreter),
  ...all('make gmake', targets('-C -f -j -I -o')),
  just: targets('-f --justfile -d --working-directory --set', 2),
  task: targets('-d -t --taskfile', 2),
  rake: call => migrations(call) ?? first(textsOf(call.words), named),
  turbo: targets('--filter -F --concurrency --cache-dir --env-mode --log-order'),
  nx,
  ...all('release-it semantic-release', call => (isTrial(call.words) ? undefined : PUBLISHES_RELEASE)),
  changeset: call => (call.words[0]?.text === 'publish' ? PUBLISHES_RELEASE : undefined),
  // Commands that only start another
  command: call => (/^-[vV]$/.test(call.words[0]?.text ?? '') ? undefined : call.run(innerOf(call.words))),
  ...all('builtin nohup setsid unbuffer arch', wraps()),
  caffeinate: wraps('-t -w'),
  exec: wraps('-a'),
  ionice: wraps('-c -n -p'),
  nice: wraps('-n'),
  stdbuf: wraps('-i -o -e'),
  time: wraps('-f -o'),
  ...all('timeout gtimeout', wraps('-s --signal -k --kill-after', 1)),
  watch: wraps('-n --interval'),
  script: wraps('', 1),
  ...all('cross-env cross-env-shell with-env', wraps()),
  ...all('dotenv dotenv-cli', wraps('-e -f -c')),
  dotenvx: call => {
    const at = call.words.findIndex(({ text }) => text === '--')
    return call.words[0]?.text === 'run' && at !== -1 ? call.run(call.words.slice(at + 1)) : undefined
  },
  direnv: call => {
    const sub = call.words[0]?.text ?? ''
    if (sub === 'exec') return call.run(call.words.slice(2))
    return ['allow', 'permit', 'grant', 'edit'].includes(sub)
      ? 'lets a file run commands in every new shell'
      : undefined
  },
  mise,
  ...all('xargs parallel', xargs),
  tmux,
  screen,
  eval: evaluating,
  trap: call =>
    call.words.length < 2 || call.words[0]!.text === '-' ? undefined : call.read(call.words[0]!.text),
}

/** Programs that start the command in their words, which is then looked at as one of its own. */
export const STARTS_OTHERS =
  /^(?:sh|bash|zsh|dash|fish|ksh|eval|trap|env|command|builtin|exec|nohup|time|nice|caffeinate|g?timeout|watch|script|setsid|stdbuf|ionice|unbuffer|arch|direnv|mise|dotenv|dotenv-cli|dotenvx|cross-env|cross-env-shell|with-env|xargs|parallel|tmux|screen|nix|npx|bunx|pnpx|uvx|npm|pnpm|yarn|bun|corepack|uv|poetry|pipenv|pdm|bundle|infisical|doppler|op|aws-vault)$/
