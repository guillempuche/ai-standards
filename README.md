# AI Standards

**Open-source AI coding skills for Claude Code, Codex, Gemini CLI, OpenCode, Mastra Code, Cursor, Copilot, and any agent that reads Agent Skills**

Skills for TypeScript, React, React Native, local-first apps, offline sync, and modern web development.

## Quick Install

### Any agent

The [`skills`](https://github.com/vercel-labs/skills) CLI installs into Codex, OpenCode, Gemini CLI, Cursor, Copilot, Claude Code, and 70+ other agents.
It detects which agents you have installed and asks which skills to add.

```bash
# Pick skills interactively
npx skills add guillempuche/ai-standards

# One skill, into specific agents
npx skills add guillempuche/ai-standards --skill powersync -a codex -a opencode
```

### Codex CLI

```bash
codex plugin marketplace add guillempuche/ai-standards

# Full bundle (all skills), or any single skill
codex plugin add ai-standards@ai-standards
codex plugin add powersync@ai-standards
```

Codex lists the skills from [`.agents/plugins/marketplace.json`](./.agents/plugins/marketplace.json).
The agents in `agents/` are Claude Code-only, so Codex doesn't list them.

### Claude Code

```bash
# Full bundle (all skills + agents)
/plugin install ai-standards --marketplace guillempuche/ai-standards

# Or install individually
/plugin install powersync --marketplace guillempuche/ai-skill-powersync
/plugin install effect-lookup --marketplace guillempuche/ai-skill-effect-lookup
/plugin install unikraft --marketplace guillempuche/ai-skill-unikraft
/plugin install tamagui --marketplace guillempuche/ai-skill-tamagui
/plugin install test-bdd --marketplace guillempuche/ai-skill-test-bdd
/plugin install commit --marketplace guillempuche/ai-skill-commit
/plugin install pr --marketplace guillempuche/ai-skill-pr
/plugin install issue --marketplace guillempuche/ai-skill-issue
/plugin install plan-ship --marketplace guillempuche/ai-skill-plan-ship
/plugin install readability-improver --marketplace guillempuche/ai-agent-readability-improver
/plugin install a11y-accessibility-reviewer --marketplace guillempuche/ai-agent-a11y-accessibility-reviewer
```

### Antigravity CLI

Antigravity CLI replaced Gemini CLI for unpaid and Google One users in June 2026.

```bash
agy plugin install https://github.com/guillempuche/ai-skill-powersync
```

Install skills from their own repos rather than the bundle: the bundle also ships `agents/`, whose Claude Code format Antigravity may not load.

### Gemini CLI

```bash
gemini skills install https://github.com/guillempuche/ai-standards.git --path skills/powersync
```

Gemini CLI is still available on paid tiers.

### OpenCode

OpenCode has no marketplace, but it loads skills over HTTP.
List this repository's catalog in a project's `opencode.jsonc`, and OpenCode downloads every skill with the files each one needs:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "skills": ["https://raw.githubusercontent.com/guillempuche/ai-standards/main/skills/"],
}
```

The catalog is [`skills/index.json`](./skills/index.json), generated with the other copied files, so it never names a file that isn't there.
Pin `main` to a commit SHA to freeze what a project gets.
Open a skill by naming it in your prompt (`@commit`, `@pr`).
OpenCode drops catalog skills when the catalog can't be reached, even after caching them ([anomalyco/opencode#62088](https://github.com/anomalyco/opencode/issues/62088)), so use the `skills` CLI above if you work offline.

This repository also has a plugin for OpenCode, [`auto-rules`](./opencode/plugins/auto-rules/README.md): everyday actions run, and you are asked only before the ones that are hard to undo, such as pushing to `main` or deleting a folder.
A repository lists it once, and every contributor gets it.

### Manual

Copy a folder from `skills/` into the directory your agent reads, see [Compatibility](#compatibility).
`.agents/skills/` covers most agents; Claude Code needs `.claude/skills/`.

## Skills Catalog

### powersync

**Build local-first, offline-capable apps with real-time sync**

|            |                                                 |
| ---------- | ----------------------------------------------- |
| Platforms  | Web, React Native, Node.js, Capacitor, Electron |
| Frameworks | React, Vue, Angular                             |
| ORMs       | Kysely, Drizzle, TanStack DB                    |
| Backends   | Postgres, MongoDB, MySQL, SQL Server, Supabase  |

[View skill](./skills/powersync/) | [PowerSync docs](https://docs.powersync.com/)

______________________________________________________________________

### effect-lookup

**Quick lookup for Effect TypeScript library APIs and patterns**

|          |                                                       |
| -------- | ----------------------------------------------------- |
| Coverage | Core Effect, Platform, CLI, RPC, SQL, AI packages     |
| Features | Module reference, common patterns, source code lookup |
| Includes | Optional MCP server integration for indexed docs      |

[View skill](./skills/effect-lookup/) | [Effect docs](https://effect.website/)

______________________________________________________________________

### unikraft

**Kraft CLI for building and deploying Unikraft unikernels**

|          |                                                    |
| -------- | -------------------------------------------------- |
| Commands | Build, deploy, manage instances, volumes, services |
| Platform | Unikraft Cloud (KraftCloud)                        |
| Features | Rolling updates, scale-to-zero, compose support    |

[View skill](./skills/unikraft/) | [Unikraft docs](https://unikraft.org/docs/cli)

______________________________________________________________________

### tamagui

**Universal React + React Native UI with optimizing compiler**

|            |                                                  |
| ---------- | ------------------------------------------------ |
| Platforms  | Web, React Native, iOS, Android                  |
| Frameworks | Next.js, Expo, Vite, Metro                       |
| Features   | Design tokens, themes, 50+ accessible components |
| Compiler   | Build-time style extraction for performance      |

[View skill](./skills/tamagui/) | [Tamagui docs](https://tamagui.dev/)

______________________________________________________________________

### test-bdd

**Generate BDD-style tests that check behavior through inputs and outputs, not implementation**

|         |                                                                                   |
| ------- | --------------------------------------------------------------------------------- |
| Style   | GIVEN / WHEN / THEN / AND comments (flexible combinations)                        |
| Levels  | Unit, integration, browser (real focus and layout), visual (reviewed screenshots) |
| Tooling | The project's own runner; examples in vitest, testing-library, Playwright, pytest |
| Covers  | Components, hooks, utilities, constants, HTTP handlers, databases, jobs, scripts  |
| Focus   | Observable behavior over implementation details                                   |

[View skill](./skills/test-bdd/)

______________________________________________________________________

### commit

**Write and validate commit messages in a Conventional-Commits house style**

|          |                                                                          |
| -------- | ------------------------------------------------------------------------ |
| Format   | `type(scope): subject`, past-tense body bullets, issue-closing trailers  |
| Portable | Scopes, extra types, and the formatter come from the repo, not the skill |
| Focus    | Intent over mechanism; plain language a non-technical reader can follow  |

[View skill](./skills/commit/)

______________________________________________________________________

### pr

**Take a finished branch through verification, self-review, and merge**

|          |                                                                                                    |
| -------- | -------------------------------------------------------------------------------------------------- |
| Covers   | Re-baseline, end-to-end verification, self-review, gates, body, keeping the PR green, merge        |
| Portable | Gates, CI shape, worktrees, and companion skills are read from the repo                            |
| Requires | git; the pull-request steps assume GitHub and the `gh` CLI; uses the `commit` skill when installed |

[View skill](./skills/pr/)

______________________________________________________________________

### issue

**Turn a rough ask into a well-formed GitHub issue**

|          |                                                                         |
| -------- | ----------------------------------------------------------------------- |
| Covers   | Interview, duplicate check, type-aware draft (bug/feature/task), labels |
| Portable | Labels, areas, and attribution are read from the repo, not the skill    |
| Requires | git; assumes GitHub and the `gh` CLI                                    |

[View skill](./skills/issue/)

______________________________________________________________________

### plan-ship

**Take one change from idea to an open PR, with the plan as the review checkpoint**

|          |                                                                                       |
| -------- | ------------------------------------------------------------------------------------- |
| Input    | A description, issue, or spec; options for stop point, audits, review, tests, commits |
| Flow     | Worktree, plan, two audit rounds, approval, implement, tests, verified review, PR     |
| Portable | direnv and Nix detected per repo; every Claude-only tool has a stated fallback        |
| Requires | git and the `pr` skill to open the PR; uses `commit` and `test-bdd` when installed    |

[View skill](./skills/plan-ship/)

______________________________________________________________________

## Agents Catalog

### readability-improver

**Improve code readability through renaming, comments, and whitespace**

|         |                                                             |
| ------- | ----------------------------------------------------------- |
| Focus   | Selective improvements - skips self-documenting code        |
| Actions | Rename variables, add whitespace, document "why" not "what" |
| Safety  | Never changes functionality, updates all imports            |

[View agent](./agents/readability-improver.md)

______________________________________________________________________

### a11y-accessibility-reviewer

**Review and fix accessibility issues (WCAG, VoiceOver, TalkBack)**

|           |                                                         |
| --------- | ------------------------------------------------------- |
| Platforms | React, React Native, Web                                |
| Standards | WCAG 2.1/2.2, WAI-ARIA, iOS/Android a11y APIs           |
| Coverage  | Visual, motor, auditory, cognitive, vestibular, seizure |

[View agent](./agents/a11y-accessibility-reviewer.md)

______________________________________________________________________

## Compatibility

Skills follow the [Agent Skills specification](https://agentskills.io/specification), so the same `SKILL.md` folders work in every agent below.

| Agent                                                             | Project skills                                                                             | User skills                                                                                                 |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| [Claude Code](https://code.claude.com/docs/en/skills)             | `.claude/skills/`                                                                          | `~/.claude/skills/`, or install as a plugin                                                                 |
| [Codex](https://developers.openai.com/codex/skills)               | `.agents/skills/`                                                                          | `~/.agents/skills/`, or install as a plugin                                                                 |
| [Gemini CLI](https://geminicli.com/docs/cli/skills/)              | `.agents/skills/`, `.gemini/skills/`                                                       | `~/.agents/skills/`, `~/.gemini/skills/`                                                                    |
| [OpenCode](https://opencode.ai/docs/skills/)                      | `.agents/skills/`, `.opencode/skills/`, `.claude/skills/`, or the HTTP catalog             | `~/.agents/skills/`, `~/.config/opencode/skills/`, `~/.claude/skills/`                                      |
| [Mastra Code](https://code.mastra.ai/configuration)               | `.mastracode/skills/`, `.claude/skills/`, `.agents/skills/`                                | `~/.mastracode/skills/`, `~/.claude/skills/`, `~/.agents/skills/`                                           |
| [Antigravity](https://antigravity.google/docs/skills)             | `.agents/skills/`                                                                          | `~/.gemini/antigravity-cli/skills/` (CLI), `~/.gemini/config/skills/` (app and IDE), or install as a plugin |
| Cursor, GitHub Copilot, and [others](https://agentskills.io/home) | see the [`skills` CLI agent table](https://github.com/vercel-labs/skills#supported-agents) |                                                                                                             |

`allowed-tools` is experimental in the spec: Claude Code uses it to pre-approve the listed tools for the turn, and support in other agents varies (the [`skills` CLI table](https://github.com/vercel-labs/skills#compatibility) marks Kiro CLI and Zencoder as not supporting it).

Agents in `agents/` use the [Claude Code subagent format](https://code.claude.com/docs/en/sub-agents), and the plugin installs them only in Claude Code.
For Codex, `codex/agents/` holds each one as a [custom agent](https://developers.openai.com/codex/subagents) TOML file, generated from `agents/`: copy it into `.codex/agents/` (project) or `~/.codex/agents/` (personal), since Codex plugins cannot install agents.
For OpenCode, `opencode/agents/` holds each one in its Markdown agent format, also generated from `agents/`: copy it into `.opencode/agents/` (project) or `~/.config/opencode/agents/` (personal).
It names no model, so the agent runs on the session's.
The other tools define subagents their own way, so copy the prompt body if you want one elsewhere.

## Creating Skills

1. Create folder under `skills/` with lowercase hyphenated name
1. Add `SKILL.md` with YAML frontmatter:

```yaml
---
name: your-skill
description: What it does and when to use it (max 1024 chars)
license: MIT
metadata:
  author: your-name
  version: 1.0.0
---

# Your Skill

Instructions here...
```

1. Add `references/` folder for detailed docs (keeps SKILL.md under 500 lines)

See [AGENTS.md](./AGENTS.md) for full guidelines.

## Naming Conventions

Plugin names and GitHub repo slugs follow different conventions on purpose:

| Surface                                                       | Convention                  | Example                                                                         |
| ------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------- |
| Marketplace plugin name (`/plugin` UI, `/plugin install`)     | topic only, kebab-case      | `powersync`, `test-bdd`, `readability-improver`                                 |
| GitHub repo slug (`--marketplace guillempuche/…`)             | `ai-{skill\|agent}-{topic}` | `guillempuche/ai-skill-powersync`, `guillempuche/ai-agent-readability-improver` |
| Mixed-type escape hatch (repo bundles both skills and agents) | `ai-plugin-{topic}`         | `guillempuche/ai-plugin-toolbox`                                                |

**Why the split:** repo slugs are user-typed after `--marketplace` (and `guillempuche/powersync` would look like a library fork). Plugin names live inside the `/plugin` UI where users already know they're browsing Claude plugins, so a prefix would be noise.

**Install command shape** combines both:

```bash
/plugin install powersync --marketplace guillempuche/ai-skill-powersync
#               └plugin─┘               └───────── repo slug ─────────┘
```

## Repository Structure

```
ai-standards/
├── .claude-plugin/
│   └── plugin.json          # Claude Code plugin manifest
├── skills/
│   └── <skill-name>/
│       ├── SKILL.md         # Main skill file
│       └── references/      # Detailed documentation
├── agents/
│   └── <agent-name>.md      # Agent with YAML frontmatter
├── templates/
│   ├── skills/              # Extra files for skill repos (REQUIREMENTS.md)
│   └── agents/              # Extra files for agent repos
├── scripts/
│   ├── generate-individual-repos.sh  # Generate dist-repos/
│   └── create-github-repos.sh        # Push to GitHub
├── AGENTS.md                # AI agent instructions
└── README.md
```

## Individual Repos

Skills and agents are also published as individual repos for standalone installation:

```bash
# Plugin name is topic-only; the marketplace is the repo slug
/plugin install powersync --marketplace guillempuche/ai-skill-powersync
/plugin install readability-improver --marketplace guillempuche/ai-agent-readability-improver
```

Generate individual repos with:

```bash
./scripts/generate-individual-repos.sh  # Creates dist-repos/
./scripts/create-github-repos.sh        # Pushes to GitHub
```

## Standards

- [Agent Skills](https://agentskills.io/) - Portable skill format for AI coding agents
- [AGENTS.md](https://agents.md/) - Instructions for AI agents working on repositories

## Contributing

1. Fork this repository
1. Create your skill under `skills/` following the structure above
1. Validate: folder name matches `name` field, description under 1024 chars
1. Submit PR with title: `[skill-name] Brief description`

## License

MIT
