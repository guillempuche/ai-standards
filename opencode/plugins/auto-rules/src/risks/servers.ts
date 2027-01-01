// What runs somewhere else: cloud services, containers, databases and other machines.

import { resolve } from 'node:path'
import type { Command, Word } from '../command.ts'
import {
  type Check,
  type Context,
  innerOf,
  isHelp,
  isTrial,
  named,
  optionsOf,
  type Reason,
  textsOf,
} from './call.ts'
import { changing, changingAll } from './files.ts'

const DATA = 'deletes or changes data in a database'
const LOCAL_HOST =
  /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|::1|\[::1\]|host\.docker\.internal|.+\.localhost|.+\.test)$/i

// ---- Cloud services

const CLOUD = new Set(
  'alchemy amplify ansible ansible-playbook aws az cdk cloudflared doctl eas eb fly flyctl firebase gcloud gsutil hcloud helm heroku kraft kubectl linode-cli neon neonctl netlify oc pscale pulumi railway render scw serverless sls sst stripe supabase terraform tofu turso unikraft vercel wrangler'.split(
    ' ',
  ),
)

// The first of these words decides, so `kubectl delete pod dev` changes something and `kubectl get deploy` doesn't.
const CLOUD_READS =
  /^(?:build|cluster-info|current-context|describe|diff|emulators:start|explain|fmt|gen|generate|get|graph|head|help|history|info|init|inspect|kustomize|lint|list|listen|ls|new|offline|output|plan|port-forward|preview|providers|ps|read|serve|show|status|synth|tail|template|top|validate|version|view|whoami)$|^(?:describe|filter|get|head|list|lookup|show|view)-/
const CLOUD_CHANGES =
  /^(?:abandon|add|apply|attach|cancel|cp|create|delete|deploy|destroy|detach|disable|drain|edit|enable|exec|import|insert|install|invoke|kill|launch|link|mb|modify|move|mv|patch|promote|prune|publish|purge|push|put|rb|register|remove|replace|reset|resize|restart|restore|resume|revoke|rm|rollback|scale|send|set|ssh|start|stop|submit|suspend|sync|taint|terminate|uninstall|unset|up|update|upgrade|upload|write)(?:-|$)/
// These read, or run on this machine, when they come first. In `aws logs delete-log-group` they name a service.
const CLOUD_LOCAL = /^(?:check|dev|docs|events|logs?|types)$/
const CLOUD_SECRETS = /secret|password|credential|token|decrypt|access-key|print-env|kubeconfig/i
const DROPS =
  /\bdrop\s+(?:\w+\s+)*["`\w]|\btruncate\s+(?:table\s+)?["`\w]|\bdelete\s+from\b|\bupdate\s+(?:only\s+)?["`\w.]+(?:\s+(?:as\s+)?\w+)?\s+set\b|\balter\s+\w|\bgrant\s+[\w\s,]+\s(?:on|to)\b|\brevoke\s+[\w\s,]+\s(?:on|from)\b/i

const cloud: Check = ({ name, words }) => {
  if (isHelp(words)) return undefined
  const { rest, has } = optionsOf(
    words,
    '--profile --region --project -n --namespace --context -e --env -c --config --output -o --format --command --file',
  )
  const verbs = textsOf(rest).slice(0, 3)
  if (words.some(({ text }) => CLOUD_SECRETS.test(text)) || (verbs[1] === 'view' && has('--raw')))
    return `may print or change secrets with ${name}`
  // `wrangler d1 execute x --local`
  if (has('--local')) return DROPS.test(textsOf(words).join(' ')) ? DATA : undefined
  if (isTrial(words)) return undefined
  const [main] = verbs
  const decides = verbs.find(verb => CLOUD_READS.test(verb) || CLOUD_CHANGES.test(verb))
  const reads =
    main === undefined
      ? name !== 'vercel' // `vercel` alone deploys
      : // `wrangler pages dev` has no word that decides.
        (name !== 'aws' &&
          (decides === undefined ? verbs.some(each => CLOUD_LOCAL.test(each)) : CLOUD_LOCAL.test(main))) ||
        (name === 'supabase' && /^(?:start|stop)$/.test(main)) ||
        (decides !== undefined && CLOUD_READS.test(decides) && !(name === 'eas' && decides === 'build'))
  return reads ? undefined : `runs ${[name, ...verbs.slice(0, 2)].join(' ')}, which can change a real server`
}

/** Tools for many things, where only a few words publish or deploy: `gradle build`, `gradle publish`. */
const publishing: Check = ({ name, words }) => {
  if (isHelp(words) || isTrial(words)) return undefined
  const verb = textsOf(optionsOf(words).rest)
    .slice(0, 4)
    .find(text => /^(?:apply|delete|destroy|rm|sync|upload)$/.test(text) || named(text) !== undefined)
  return verb && `runs ${name} ${verb}, which can change what others use`
}

// ---- Databases

// How many words come before the SQL itself. The other programs take it only from an option.
const BEFORE_SQL: Readonly<Record<string, number>> = { sqlite3: 1, duckdb: 1, 'redis-cli': 0 }
const DUMPS = /^(?:pg_dump|pg_dumpall|mysqldump|mongodump)$/

const isOther = (address: string, { container }: Context) =>
  !address.startsWith('/') &&
  !address.includes('$') &&
  !LOCAL_HOST.test(address) &&
  // In a container, `db` is the one beside it.
  !(container && !address.includes('.'))
/** The machine that a database address names: `postgres://user@machine/name` or `host=machine`. */
const machineIn = (text: string) =>
  (/^[\w+]+:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/?]+)/.exec(text) ?? /(?:^|\s)host=(\S+)/.exec(text))?.[1]
/** The ones in the variables in front of a command: `PGHOST=machine`, `DATABASE_URL=postgres://machine/name`. */
const machinesBefore = ({ assigns }: Command) =>
  assigns.flatMap(([at, { text }]) =>
    /^(?:PGHOST|MYSQL_HOST)$/.test(at) ? [text] : /_(?:URL|URI|DSN)$/.test(at) ? [machineIn(text)] : [],
  )

const database: Check = call => {
  const { name, words, command, context } = call
  if (name === 'dropdb' || name === 'dropuser') return 'deletes a database'
  const inFile = name === 'sqlite3' || name === 'duckdb'
  // `sqlite3 -header x.db`: one dash, and a whole word.
  const { rest, value, has } = inFile
    ? optionsOf(words.filter(({ text }) => !/^-\w{2,}$/.test(text)))
    : optionsOf(
        words,
        '-h --host -c --command --eval -f --file -U --username -d --dbname -p --port -e --execute -u -n -t',
      )
  const remote = inFile
    ? undefined
    : [value('-h', '--host')?.text, ...machinesBefore(command), ...textsOf(words).map(machineIn)].find(
        address => address !== undefined && isOther(address, context),
      )
  if (remote) return `uses a database on another machine: ${remote}`
  if (DUMPS.test(name)) return undefined
  const text = [...textsOf(words), command.input ?? ''].join('\n')
  if (
    name === 'redis-cli'
      ? /\b(?:flushall|flushdb|del|unlink)\b/i.test(text)
      : DROPS.test(text) ||
        /\.(?:drop\w*|deleteMany|remove|deleteOne|updateMany)\s*\(/.test(text) ||
        (name === 'mysqladmin' && rest[0]?.text === 'drop')
  )
    return DATA
  const file = value('-f', '--file')
  if (
    (name === 'pg_restore' && !has('-l', '--list')) ||
    (file && file.text !== '-') ||
    command.redirects.some(({ op }) => op === '<') ||
    /\$\((?:cat\b|<)|(?:^|\n)\s*(?:\\i|\.read)\s/.test(text)
  )
    return "runs a file on a database, and it can't tell what is in it"
  const given =
    value('-c', '--command', '-e', '--execute', '--eval') !== undefined ||
    rest.length > (BEFORE_SQL[name] ?? Number.POSITIVE_INFINITY)
  return command.piped && command.input === undefined && !given
    ? "runs commands on a database that it can't see: they come from another program"
    : undefined
}

const MIGRATES_BACK =
  /(?:^|[:._-])(?:clean|deploy|down|downgrade|drop|flush|fresh|prune|redo|reset|revert|rollback|truncate|undo|wipe)(?:$|[:._-])/i
// What follows one of these is a name that somebody made up: `migrate dev --name add-password-reset`.
const MIGRATES_NEW = /(?:^|:)(?:add|create|g|generate|make|new|revision|test)$/i

/** The tools that change the shape of a database, and can go back. */
export const migrations: Check = ({ words, command, context }) => {
  if (isHelp(words)) return undefined
  const remote = machinesBefore(command).find(address => address !== undefined && isOther(address, context))
  if (remote) return `uses a database on another machine: ${remote}`
  const { rest, has } = optionsOf(
    words,
    '--name -n -m --message --schema --config --url --database-url -s -t -x',
  )
  const texts = textsOf(rest)
  const end = texts.findIndex(text => MIGRATES_NEW.test(text))
  return (end === -1 ? texts : texts.slice(0, end)).some(text => MIGRATES_BACK.test(text)) ||
    has('--accept-data-loss', '--force-reset', '--force')
    ? DATA
    : undefined
}

// ---- Containers

const DELETES_CONTAINERS = 'deletes containers'
const DELETES_VOLUMES = 'deletes the data of the containers'
const DOCKER =
  '-f --file -p --project-name --profile --env-file --project-directory -H --host -c --context --progress'
const DOCKER_RUN =
  '-a --add-host --cpus -e --entrypoint --env --env-file --expose --gpus -h --hostname --ip -l --label -m --memory --mount --name --network --platform -p --publish --pull --restart --shm-size --tmpfs -u --user --ulimit -v --volume --volumes-from -w --workdir'

// A container has its own files, names and git.
const inContainer = (context: Context): Context => ({
  ...context,
  container: true,
  git: async () => undefined,
  paths: {
    follow: (_, path) => resolve('/', path),
    groupOf: async () => 'own',
    isTemporaryRoot: () => false,
    isTemporary: path => path.startsWith('/tmp/'),
    isRule: async () => false,
    isSecret: context.paths.isSecret,
    exists: () => true,
    namesIn: () => ['any'],
    show: path => path,
  },
})

const docker: Check = call => {
  const { command } = call
  if (isHelp(call.words)) return undefined
  const options = optionsOf(call.words, DOCKER)
  const machine =
    options.value('-H', '--host')?.text ??
    command.assigns.find(([name]) => name === 'DOCKER_HOST')?.[1].text ??
    'unix:'
  if (!machine.startsWith('unix:')) return `uses docker on another machine: ${machine}`
  let after = innerOf(call.words, DOCKER)
  const compose = call.name === 'docker-compose' || after[0]?.text === 'compose'
  const group = after[0]?.text ?? ''
  if (group === 'compose' || /^(?:container|image|buildx|builder)$/.test(group))
    after = innerOf(after.slice(1), DOCKER)
  const [sub, ...rest] = after
  const { rest: names, has } = optionsOf(rest)
  const what = names[0]?.text ?? ''
  // The command that runs inside, after the container's name.
  const inside = (valued: string) =>
    call.run(innerOf(rest, valued).slice(1), { folder: '/', context: inContainer(call.context) })
  if (group === 'image' || group === 'builder') return sub?.text === 'push' ? 'publishes an image' : undefined
  switch (sub?.text) {
    case 'push':
      return 'publishes an image'
    case 'build':
    case 'bake':
      return has('--push') ? 'publishes an image' : undefined
    case 'login':
    case 'logout':
      return 'changes or prints a login'
    case 'down':
      return has('-v', '--volumes') ? DELETES_VOLUMES : undefined
    case 'rm':
      return has('-v', '--volumes', '-f', '--force') || names.some(({ open }) => open)
        ? DELETES_CONTAINERS
        : undefined
    case 'prune':
      return DELETES_CONTAINERS
    case 'volume':
    case 'system':
      return ['rm', 'remove', 'prune'].includes(what) ? DELETES_VOLUMES : undefined
    case 'config':
    case 'convert':
      return compose && !has('-q', '--quiet', '--services', '--images', '--profiles', '--volumes')
        ? 'prints the settings with their secrets'
        : undefined
    case 'stack':
    case 'service':
    case 'swarm':
    case 'node':
      return /^(?:|inspect|logs|ls|ps|services)$/.test(what)
        ? undefined
        : `runs docker ${sub.text} ${what}, which can change a real server`
    case 'exec':
      return inside('-e --env --env-file -u --user -w --workdir --index')
    case 'run':
      return inside(DOCKER_RUN)
    default:
      return undefined
  }
}

// ---- Other machines

const elsewhere = (words: ReadonlyArray<Word>): string | undefined => {
  for (const { text } of words) {
    const address = /^(?:\w+:\/\/)?(?:[^@/\s]*@)?(\[[^\]]+\]|[\w.-]+)(?::\d+)?(?:[/?]|$)/.exec(text)?.[1]
    if (
      address !== undefined &&
      (/^\w+:\/\//.test(text) || /^[\w-]+(?:\.[\w-]+)+(?:[:/?]|$)/.test(text)) &&
      !LOCAL_HOST.test(address)
    )
      return address
  }
  return undefined
}

const sending = (targets: ReadonlyArray<Word>): Reason => {
  const address = elsewhere(targets)
  if (address) return `sends data to ${address}`
  return targets.some(({ text, open }) => open && !/^(?:\w+:\/\/)?(?:localhost|127\.)/.test(text))
    ? "sends data somewhere it can't tell"
    : undefined
}

const SENDS =
  '-d --data --data-raw --data-binary --data-urlencode --data-ascii --json -F --form --form-string -T --upload-file --post-data --post-file --body-data --body-file'
const CURL =
  '-X --request -o --output --output-dir -H --header -u --user -b --cookie -c --cookie-jar -A --user-agent -e --referer -m --max-time --connect-timeout -w --write-out --retry --retry-delay -x --proxy --url -K --config --cacert --cert --key -r --range --resolve'
const WGET =
  '-O --output-document -o --output-file -P --directory-prefix --post-data --post-file --method --body-data --body-file --header -U -T -t'

const web: Check = async ({ name, words, folder, context }) => {
  const { rest, has, value } = optionsOf(words, name === 'wget' ? WGET : `${SENDS} ${CURL}`)
  const output = value(
    ...'-o --output --output-dir -O --output-document -P --directory-prefix -c --cookie-jar'.split(' '),
  )
  if (output && !(name === 'wget' && output.text === '-')) {
    const reason = await changing(output, folder, context)
    if (reason) return reason
  }
  const method = value('-X', '--request', '--method')?.text.toUpperCase()
  const sends =
    has(...SENDS.split(' ').filter(each => name !== 'wget' || each !== '-T')) && !has('-G', '--get')
  if (!sends && /^(?:GET|HEAD|OPTIONS)$/.test(method ?? 'GET')) return undefined
  const url = value('--url')
  return sending(url ? [url, ...rest] : rest)
}

// `http POST example.com a=1`, from HTTPie and xh.
const httpie: Check = ({ words }) => {
  const { rest } = optionsOf(words, '-a --auth -o --output -s --style -p --print')
  return rest.some(({ text }) => /^(?:POST|PUT|PATCH|DELETE)$/i.test(text) || /^[\w-]+:?=/.test(text))
    ? sending(rest.filter(({ text }) => !/^[\w-]+:?=/.test(text)).slice(0, 2))
    : undefined
}

const COPIES = 'copies files to or from another machine'
const copy: Check = async call => {
  const { name, words } = call
  const { rest, has } = optionsOf(
    words,
    '-e --rsh -i -P -o -F -S --exclude --include --filter --files-from --exclude-from --log-file',
  )
  if (rest.some(({ text }) => /^(?:[^/\s]+:|\w+:\/\/)/.test(text))) return COPIES
  if (name !== 'rsync' || rest.length < 2 || has('-n') || isTrial(words)) return undefined
  return (
    (await changingAll(rest.slice(-1), call)) ??
    (has('--delete', '--delete-after', '--delete-before', '--delete-excluded', '--del')
      ? 'deletes files that are not in the other folder'
      : undefined)
  )
}

const ssh: Check = ({ words }) => {
  const { rest } = optionsOf(words, '-i -p -o -l -F -L -R -D -J')
  // `ssh -T git@github.com` only says who you are.
  return isHelp(words) || rest.length === 0 || (rest.length === 1 && rest[0]!.text.startsWith('git@'))
    ? undefined
    : 'runs something on another machine'
}

const connection: Check = ({ words }) => {
  const { rest, has } = optionsOf(words, '-w -p -s')
  return has('-z') || rest.length === 0 || LOCAL_HOST.test(rest[0]!.text)
    ? undefined
    : 'opens a connection to another machine'
}

const all = (names: string, check: Check) => Object.fromEntries(names.split(' ').map(name => [name, check]))

export const SERVER_PROGRAMS: Readonly<Record<string, Check>> = {
  ...Object.fromEntries([...CLOUD].map(name => [name, cloud])),
  ...all(
    'argocd bq cap convex eksctl expo fastlane goreleaser gradle gradlew helmfile kamal lerna mvn mvnw ovsx sam terragrunt twine vsce',
    publishing,
  ),
  'gh-pages': call => (isHelp(call.words) ? undefined : 'publishes a site'),
  surge: call => (isHelp(call.words) ? undefined : 'publishes a site'),
  ...all('docker podman docker-compose', docker),
  ...all(
    'psql pg_restore pg_dump pg_dumpall dropdb dropuser mysql mariadb mysqladmin mysqldump sqlite3 duckdb redis-cli mongosh mongo mongodump',
    database,
  ),
  ...all(
    'prisma drizzle-kit sequelize sequelize-cli knex typeorm alembic flyway rails mix sqlx dbmate diesel goose',
    migrations,
  ),
  curl: web,
  wget: web,
  ...all('http https xh xhs', httpie),
  ...all('scp rsync rclone', copy),
  sftp: () => COPIES,
  ssh,
  ...all('nc ncat telnet', connection),
}

const isMigration = (name: string) => SERVER_PROGRAMS[name] === migrations
/** Whether this is a program that can change a server or a database, and not only a script called like it. */
export const isServerProgram = (name: string) => CLOUD.has(name) || isMigration(name)
