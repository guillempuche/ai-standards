# auto-rules: an OpenCode plugin that asks only before actions that are hard to undo

List it in a repository's `opencode.jsonc`, and anyone who opens that repository in OpenCode can let the agent work: everyday actions run, and the person is asked before the few that are hard to undo.
It needs no setup from contributors, no model and no API key.
A repository can add a [second look](#a-second-look-by-a-decision-model) by a model, which is off by default.

It works in OpenCode's terminal and in apps that ask about everything, such as T3 Code's Auto mode, where a repository's own `allow` rules can't stop the questions.
Tried with OpenCode 2.6.7 and 2.7.0 on macOS; its own tests also run on Linux.
OpenCode 1.x can't load it.

## Add it to a repository

```jsonc
{
  "plugins": [
    {
      "package": "github:guillempuche/ai-standards#<commit>::path:opencode/plugins/auto-rules",
      "options": {
        "commands": ["pnpm cli prod"],
        "tools": ["cloudflare-api_*"]
      }
    }
  ]
}
```

OpenCode downloads it the first time the repository is opened, and works offline after that.
Until it is there, OpenCode asks, or doesn't, as it did before.

**Use a whole commit hash, and check that it is on this repository's `main`.**
The plugin runs with the rights of everyone who opens your repository, and GitHub also serves commits of forks under this address:

```bash
gh api repos/guillempuche/ai-standards/compare/<commit>...main --jq .status   # "ahead" or "identical"
```

Update it with a pull request that changes the hash.
You can list it in your own `~/.config/opencode/opencode.jsonc` too, for the projects that don't have it.
Where both do, the repository's copy and options are the ones used.
Leave `secondLook` out of your own config unless the commands of every project you open may be sent.

## What asks

Everything that isn't here runs.

| Kind              | Asks                                                                                                                                                               | Runs                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Publishing        | pushing to the main branch, force pushes, tags, `gh` commands that others see, publishing a package, sending data to another machine                               | pushing your own branch, `gh pr create`, reading with `gh`                       |
| Deploying         | cloud commands that change something, and scripts called deploy, release, prod, reset or similar                                                                   | `terraform plan`, `kubectl get`, `wrangler tail`                                 |
| Losing work       | `git reset --hard`, `git clean`, `git checkout <file>`, `git branch -D`, `rm -r`, `docker compose down -v`, SQL that deletes or changes data                       | commits, rebases, deleting one file, deleting folders that a build makes again   |
| Installing        | adding or removing a package, running one that isn't installed, `curl … \| sh`                                                                                     | installing from the lockfile                                                     |
| The machine       | `sudo`, services, stopping programs by name, global git settings                                                                                                   | stopping a program by its number                                                 |
| Secrets           | opening or changing `.env` files, keys and credential folders, printing tokens or the whole environment                                                            | `.env.example`, `GH_TOKEN=$(gh auth token) gh …`                                 |
| Other folders     | changing anything outside the repository, opening a private folder, such as Documents or the home folder                                                           | reading another git project, temporary folders, the repository's other worktrees |
| Agents and checks | changing `opencode.jsonc`, `AGENTS.md`, `.claude/`, `.github/workflows/`, git hooks and the like, skipping git hooks, starting another agent without its questions | reading them                                                                     |
| Can't tell        | a program in a variable, a git alias, a command it can't read                                                                                                      |                                                                                  |

It reads the whole command, so `cd ../other && rm a`, `sh -c "git push origin main"` and `pnpm exec wrangler deploy` are seen for what they are, and `git commit -m "explain git push --force"` is only a commit.
The full list is in [`src/risks/`](src/risks).

Each question carries its reason ("This asks because it pushes to main."), but OpenCode's terminal and T3 Code don't show it yet.

## Options

Options can only add questions.
If they could remove one, a pull request could switch the protection off for everyone.

- `commands`: the start of the commands that should also ask. `"pnpm cli prod"` covers `pnpm cli prod migrate`.

- `tools`: the tools that should also ask, with `*` for any text. Use them for the tools of an MCP server.

- `secondLook`: the decision models that look again at what would run. See below.

With a mistake in the options every question stays, and OpenCode's log says what is wrong.

## A second look by a decision model

The list can't name every risky command.
A decision model answers a yes-or-no question with a probability, in a fraction of a second, so it can look again at the shell commands that the list would let run:

```jsonc
"options": {
  "secondLook": ["typesafe/jev-1.16.0", "openrouter/typesafe/jev-1.14"]
}
```

From a limit that depends on the model, 90% for Jev 1.16 and 70% for the others, the person is asked.
It never removes a question.

- **Logins:** it uses the ones each person already has in OpenCode.
  The first model in the list that a person has a login for answers: in the example, a TypeSafe login, and if not, an OpenRouter one.
- **Without an answer** (no login, no network, or more than 3 seconds) the command runs as it would without a second look.
- **What leaves the computer:** the command, and the name of the folder, go to the model's provider for everyone who opens the repository and has the login.
  Secrets that it recognises are hidden first, and so is the name of the home folder.
  Commands that only show something, such as `ls` or `git log`, aren't sent, and neither are edits or the contents of files.
  Leave it off in a repository whose commands mustn't be seen by another company.
- **How good it is:** on 711 invented commands, Jev 1.16 caught 23 of 25 risky ones that the list missed, and interrupted 5 of 446 everyday ones. Jev 1.14 caught 21, and interrupted 4.
  The limits were chosen with the same commands, so expect somewhat less.
  Alone it isn't enough: Jev 1.16 let through 52 of 240 that the list catches.

It uses a part of OpenCode's plugin interface that is still marked experimental.

## What it respects

| The last rule about the action                                          | Everyday  | Hard to undo |
| ----------------------------------------------------------------------- | --------- | ------------ |
| The app asks about everything (T3 Code's Auto and Supervised)           | runs      | asks         |
| The app says nothing (OpenCode's terminal)                              | as it was | asks         |
| The app allows everything (Full access)                                 | as it was | as it was    |
| You allowed this one for the session                                    | runs      | runs         |
| A rule in the repository's or your own config allows exactly this       | runs      | runs         |
| A rule in the repository's or your own config asks for it or refuses it | as it was | as it was    |
| Another plugin asked                                                    | as it was | as it was    |

- **In OpenCode's terminal, "Allow always" doesn't stop the plugin's questions,** because OpenCode doesn't tell plugins about it. Use a rule, as the next point says.
- **In OpenCode's terminal, the read and search tools open any folder without asking,** as they do without the plugin. Files with secrets still ask.
- **To stop one question for yourself,** allow exactly that in `~/.config/opencode/opencode.jsonc`, for example `{ "action": "shell", "resource": "pnpm run deploy *", "effect": "allow" }`.
- **To keep every question,** ask for everything there: `{ "action": "shell", "resource": "*", "effect": "ask" }`.
- **"Allow for this session" can cover more than the command you see.** After one `nix develop -c git push`, the app may store `nix *`.
- **Supervised asks less too,** because T3 Code sends the same rules for it as for Auto.

## What it doesn't do

It prevents accidents, not attacks.
A risky command that isn't on the list runs, and a script, or code typed for `node` or `python`, can do anything.
Protected branches and logins that can do little are still what protects your servers.
It also never refuses: to forbid something, write a `deny` rule in the repository's `opencode.jsonc`.

## Work on it

The tests need Node 24 and git, and nothing to install:

```bash
cd opencode/plugins/auto-rules
npm test
```

| File                                       | What it does                                                                                                                                                    |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`src/command.ts`](src/command.ts)         | reads a shell command: words, pipes, heredocs, commands inside commands                                                                                         |
| [`src/risks/`](src/risks)                  | says why a command is hard to undo: `judge.ts` goes through a command, `programs.ts` says which check each program has, and the others hold the checks by topic |
| [`src/paths.ts`](src/paths.ts)             | says whose a folder is, and which files hold secrets or rules                                                                                                   |
| [`src/rules.ts`](src/rules.ts)             | matches rules as OpenCode does                                                                                                                                  |
| [`src/second-look.ts`](src/second-look.ts) | asks a decision model about what the list would let run                                                                                                         |
| [`src/decide.ts`](src/decide.ts)           | decides whether the person is asked                                                                                                                             |

A new risky command goes in `src/risks/` with two tests: one that asks, and the everyday command most like it, which doesn't.
