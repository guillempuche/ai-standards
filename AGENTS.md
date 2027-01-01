# AGENTS.md

Instructions for AI coding agents working on this repository.

## Project Overview

This repository contains AI skills.
Each skill is a self-contained folder with a `SKILL.md` file and optional supporting resources.

### Follow the official Agent Skills guidelines

All skills in this repo MUST follow the official Agent Skills guidelines at <https://agentskills.io/> (full spec: <https://agentskills.io/specification>; writing guidance: <https://agentskills.io/skill-creation/best-practices>).
Treat that site as the source of truth — when it disagrees with this file, the official guidelines win, and this file should be updated to match.

When adding a skill, changing frontmatter, restructuring a skill's files, or growing a `SKILL.md` body, check the official guidelines for the current rules on:

- `SKILL.md` structure and required frontmatter fields
- `name` / `description` / `license` / `compatibility` / `metadata` (which holds `version`) / `allowed-tools`
- Progressive disclosure (when to split into `references/`, `assets/`, `scripts/`)
- File-size and line-count limits

If a PR introduces a skill that doesn't comply with agentskills.io, reject it or fix it before merging.

## Repository Structure

```
ai-standards/
├── README.md               # Human documentation
├── AGENTS.md               # You are here - agent instructions
├── skills/
│   ├── index.json         # OpenCode HTTP skills catalog, generated
│   └── <skill-name>/
│       ├── SKILL.md        # Required: skill definition
│       ├── references/     # Optional: detailed docs
│       └── assets/         # Optional: schemas, examples
├── shared/
│   └── references/         # Source of references several skills ship; copied by sync-manifests.sh
├── agents/
│   └── <agent-name>.md     # Agent with YAML frontmatter
├── codex/agents/           # Codex versions of agents/, generated
├── opencode/agents/        # OpenCode versions of agents/, generated
├── opencode/plugins/       # OpenCode plugins, written by hand, each with its README.md and tests
├── plugin.json             # Portable manifest (Codex, Antigravity), generated
├── .claude-plugin/          # Claude Code plugin and marketplace manifests
├── .agents/plugins/         # Codex marketplace, generated
├── scripts/
│   ├── sync-manifests.sh             # Generate plugin.json, the Codex marketplace, shared reference copies, the Codex and OpenCode agents and the OpenCode skills catalog
│   ├── generate-individual-repos.sh  # Generate dist-repos/
│   └── deploy-individual-repos.sh    # Push to GitHub
├── .claude/skills/          # Local skills (/commit, /release)
└── dist-repos/              # Generated individual repos (gitignored)
```

## Adding a New Skill

1. Create a folder under `skills/` with a lowercase, hyphenated name
1. Create `SKILL.md` with required YAML frontmatter:

```yaml
---
name: skill-name
description: Description of what this skill does and when to use it (max 1024 chars)
license: Apache-2.0
metadata:
  version: 1.0.0
  author: author-name
---
```

1. Add markdown instructions below the frontmatter
1. Optionally add `references/`, `scripts/`, or `assets/` directories
1. Update `README.md` to add skill to the Skills Catalog
1. Update `.claude-plugin/marketplace.json` to add the skill entry
1. Run `./scripts/sync-manifests.sh` to regenerate the Codex marketplace (`.agents/plugins/marketplace.json`) and the portable `plugin.json` from the Claude manifests, and the OpenCode skills catalog (`skills/index.json`) from the skills' files; never edit those by hand

The spec allows exactly six frontmatter keys: `name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`.
Anything else — including a top-level `version:` — is a hard error when the skill is uploaded to claude.ai, sent through the Skills API, or packaged with `package_skill.py`, so the version belongs under `metadata`.
Always write a three-part semver there: `metadata` values must be strings, and `mdformat` strips the quotes, so a two-part `1.0` would parse as a YAML float.

## SKILL.md Requirements

### Frontmatter (Required Fields)

| Field         | Constraints                                                             |
| ------------- | ----------------------------------------------------------------------- |
| `name`        | Max 64 chars, lowercase letters/numbers/hyphens, must match folder name |
| `description` | Max 1024 chars, describes what skill does AND when to use it            |

Keep descriptions far below the 1024-char limit — aim for one or two sentences, around 250 characters.
Agents may truncate descriptions when many skills are installed, and a long or broad description makes the skill fire where it doesn't help.
Say *what* the skill does and the narrowest *when* that still covers its real uses, keeping the trigger words people actually type: "Use when the project depends on Tamagui", not "Use when building cross-platform UI".
Workflow steps belong in the body, not the description.

### Frontmatter (Optional Fields)

| Field           | Purpose                                  |
| --------------- | ---------------------------------------- |
| `license`       | License name or reference                |
| `compatibility` | Environment requirements (max 500 chars) |
| `metadata`      | String key-value pairs; holds `version`  |
| `allowed-tools` | Space-delimited pre-approved tools       |

### Body Content Guidelines

- Keep main `SKILL.md` under 500 lines and about 5,000 tokens: the whole body loads every time the skill fires
- Include step-by-step instructions
- Provide examples of inputs/outputs
- Document common edge cases
- Move detailed reference material to `references/` folder
- Link every reference file from `SKILL.md`, one level deep, and say *when* to read it ("read `references/x.md` when …"); a file reachable only through another reference may never load
- Write what the agent would get wrong without the skill, and cut what it already knows
- Give one default and mention alternatives briefly, rather than a menu of equal options

### Portability across agents

Skills ship to Claude Code, Codex, Gemini CLI, OpenCode, Mastra Code, and any other agent that reads Agent Skills, so a skill must work without Claude-only features.

- When a skill body names a Claude Code tool (`AskUserQuestion`, `Agent`, `Skill`, `TodoWrite`), give the generic action in the same sentence: "ask the user (`AskUserQuestion` in Claude Code, or a plain message)".
- Refer to other skills by name ("use the `commit` skill"), not by a Claude-only invocation.
- Reference bundled files by relative path from the skill root, never `${CLAUDE_PLUGIN_ROOT}` or another agent's install path.
- Don't make a skill depend on Claude-only frontmatter or features such as `context: fork` or hooks.
- Keep `allowed-tools` with Claude Code tool names: it is an experimental spec field that Claude Code uses to pre-approve tools, and other agents' support varies, so never rely on it to restrict or grant a tool.

A reference that two or more skills need lives once under `shared/references/` and is copied into each skill by `./scripts/sync-manifests.sh`, because every skill also ships alone as its own repo and cannot link into another skill.
Edit the source in `shared/references/`, never a copy, and list new shared files and the skills that get them in `SHARED` in that script.
Skills read repo config from `.agents/git-workflow.md`, falling back to `.claude/git-workflow.md`; never add a lookup that only one agent's folder satisfies.

Agents in `agents/` are Claude Code subagents; the README says so, and that note must stay accurate.
`./scripts/sync-manifests.sh` also writes each one to `codex/agents/<name>.toml` as a Codex custom agent, keeping only `name`, `description`, and the prompt, and to `opencode/agents/<name>.md` as an OpenCode subagent that names no model, so it runs on the session's.
Edit the file in `agents/`, never the copies.
The README **Compatibility** table lists each agent's skill directories; re-check those agents' official docs before changing it.
OpenCode has no marketplace: a repository can list this one's skills over HTTP through `skills/index.json`, which `./scripts/sync-manifests.sh` generates from each skill's files.
The README's OpenCode section says how.

## Adding a New Agent

Agents live at `agents/<agent-name>.md` and are picked up by auto-discovery.
`.claude-plugin/plugin.json` deliberately omits the `agents` field: setting it *replaces* the default `agents/` scan, so a newly added agent would silently never load.
After adding or editing an agent, run `./scripts/sync-manifests.sh` to regenerate its Codex TOML and its OpenCode Markdown; the `manifests` CI check fails on a stale one.

Frontmatter follows the [Claude Code subagent reference](https://code.claude.com/docs/en/sub-agents), not the Agent Skills spec:

```yaml
---
name: agent-name
version: 1.0.0
description: When Claude should delegate to this agent. Include "use proactively" to encourage automatic delegation.
tools: Read, Grep, Glob
model: opus
color: yellow
---
```

`version` is not part of the subagent reference either, but Claude Code ignores unknown agent keys and `/release` reads it.
Unlike skills, agents never pass through the claude.ai packaging validator, so it causes no hard error here.
`permissionMode`, `mcpServers`, and `hooks` are ignored for plugin subagents — use `tools` and `disallowedTools` to constrain what an agent can reach.

### Tools a subagent cannot have

Claude Code removes these from every subagent, even when the `tools` field lists them: `AskUserQuestion`, `EnterPlanMode`, `EndConversation`, `ScheduleWakeup`, `TaskOutput`, `WaitForMcpServers`, and `Workflow`.

Never write an agent prompt that asks the user a question mid-task.
Have the agent collect what it could not resolve and return it in its final report, which the main session can then put to the user.

Background subagents lose more still.
They keep only `Read`, `Grep`, `Glob`, `Bash`, `PowerShell`, `Edit`, `Write`, `NotebookEdit`, `WebFetch`, `WebSearch`, `TodoWrite`, `Skill`, `ToolSearch`, `EnterWorktree`, `ExitWorktree`, `Monitor`, `TaskStop`, `SendMessage`, and `Artifact`.

## OpenCode Plugins

`opencode/plugins/<name>/` is a package that OpenCode installs straight from this repository, pinned to a commit, and runs with the rights of whoever opens a repository that lists it.

- No dependencies and no build step: Node 24 runs the TypeScript of its tests, and OpenCode runs the plugin's.
- `npm test` in the plugin's folder runs its tests; the `plugins` CI check runs them on Linux and macOS.
- `auto-rules`: options may only add questions, never remove one.
  A failure asks, or leaves the question that was there.
  The second look by a model is the exception: without its answer the command runs, because it is extra.
  A new risky command comes with two tests: one that asks, and the everyday command most like it.
- Its README describes what asks and what doesn't; change both together.
- This repository uses `auto-rules` itself, through `opencode.jsonc`, pinned to a commit: move the hash in its own pull request once a change has merged.

## Validation

Running `mdformat` and `claude plugin validate . --strict` is safe: fix failures they report and rerun without asking for approval at each step.

Before committing, verify:

- Folder name matches `name` field in frontmatter
- Name uses only lowercase, numbers, hyphens (no consecutive hyphens, no leading/trailing hyphens)
- Description is non-empty and under 1024 characters
- Frontmatter uses only the six spec keys (no top-level `version`)
- All file references use relative paths from skill root
- Every file under `references/`, `assets/`, or `scripts/` is linked from `SKILL.md`, not only from another reference
- `uvx --from skills-ref agentskills validate skills/<skill-name>` passes for each changed skill (the spec's reference validator)
- `claude plugin validate . --strict` passes
- `./scripts/sync-manifests.sh --check` passes (manifests, shared reference copies and the generated agents)

## Code Style

- Use 2-space indentation in YAML
- Use standard markdown formatting
- Break prose lines at sentence boundaries, one sentence per line — never mid-sentence, and never wrapped at a column width (`mdformat` runs with the default `--wrap keep`, so it preserves these breaks)
- Use fenced code blocks with language identifiers

## Testing Changes

To test locally with Claude Code:

```bash
# Load entire plugin
claude --plugin-dir .

# Or install from marketplace
/plugin install powersync --marketplace guillempuche/ai-skill-powersync
```

## Templates

Add extra files for individual repos in `templates/`:

- `templates/skills/<skill-name>-REQUIREMENTS.md` → copied to skill repo as `REQUIREMENTS.md`
- `templates/agents/<agent-name>-REQUIREMENTS.md` → copied to agent repo as `REQUIREMENTS.md`

These files are NOT part of the main plugin, only the individual repos.

## Generating Individual Repos

Skills and agents are published both in the bundle and as individual repos:

```bash
./scripts/generate-individual-repos.sh    # Creates dist-repos/
./scripts/deploy-individual-repos.sh      # Pushes to GitHub
```

Or use the `/release` skill which automates the full workflow: detect changes, bump versions, regenerate, and deploy.

Use `/commit` to format and commit changes to the main repo.

## PR Guidelines

- Title format: `[skill-name] Brief description`
- Include what the skill does in the PR description
- Ensure all validation checks pass
- One skill per PR when adding new skills

<!-- opensrc:start -->

## Source Code Reference

Source code for dependencies is available in `opensrc/` for deeper understanding of implementation details.

See `opensrc/sources.json` for the list of available packages and their versions.

Use this source code when you need to understand how a package works internally, not just its types/interface.

### Fetching Additional Source Code

To fetch source code for a package or repository you need to understand, run:

```bash
npx opensrc <package>           # npm package (e.g., npx opensrc zod)
npx opensrc pypi:<package>      # Python package (e.g., npx opensrc pypi:requests)
npx opensrc crates:<package>    # Rust crate (e.g., npx opensrc crates:serde)
npx opensrc <owner>/<repo>      # GitHub repo (e.g., npx opensrc vercel/ai)
```

<!-- opensrc:end -->
