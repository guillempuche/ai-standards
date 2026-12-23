#!/bin/bash
# Generate every file that is a copy of another, so no copy drifts from its source.
#   plugin.json                       <- .claude-plugin/plugin.json      (portable manifest: Codex, Antigravity)
#   .agents/plugins/marketplace.json  <- .claude-plugin/marketplace.json (Codex marketplace)
#   skills/<skill>/references/<file>  <- shared/references/<file>        (see SHARED below)
#   skills/index.json               <- skills/<skill>/**                 (OpenCode HTTP skills catalog)
#   codex/agents/<name>.toml          <- agents/<name>.md                (Codex custom agent, copied in by hand)
#   opencode/agents/<name>.md         <- agents/<name>.md                (OpenCode subagent, copied in by hand)
# Agents (ai-agent-* repos) are left out of the Codex marketplace: Codex plugins cannot ship agents.
# Each skill ships alone as its own repo too, so a reference two skills share is copied into both, never linked across.
# Usage: sync-manifests.sh [--check] [plugin-dir]
#   plugin-dir defaults to the repo root; generate-individual-repos.sh passes each dist repo.
#   --check exits 1 if the files are out of date instead of writing them.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

MODE=write
TARGET_DIR="$ROOT_DIR"
for arg in "$@"; do
  case "$arg" in
    --check) MODE=check ;;
    -*) echo "Unknown option: $arg" >&2; echo "Usage: $0 [--check] [plugin-dir]" >&2; exit 2 ;;
    *) TARGET_DIR="$arg" ;;
  esac
done

if ! command -v python3 > /dev/null; then
  echo "sync-manifests.sh needs python3 (run inside 'nix develop')" >&2
  exit 1
fi

python3 - "$TARGET_DIR" "$MODE" << 'PYEOF'
import hashlib, json, os, sys

root, mode = sys.argv[1], sys.argv[2]

def load(rel):
    with open(os.path.join(root, rel), encoding="utf-8") as f:
        return json.load(f)

claude_plugin = load(".claude-plugin/plugin.json")
claude_market = load(".claude-plugin/marketplace.json")

# Codex prefers this file over .claude-plugin/plugin.json and defaults to 1.0.0 without a version, so copy it.
portable = {
    "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    "name": claude_plugin["name"],
    "version": claude_plugin["version"],
    "description": claude_plugin["description"],
}
for key in ("author", "homepage", "repository", "license", "keywords"):
    if key in claude_plugin:
        portable[key] = claude_plugin[key]

def codex_source(entry):
    """Map a Claude marketplace source to a Codex one; None for agents, which Codex can't load."""
    source = entry["source"]
    if isinstance(source, str):
        return {"source": "local", "path": source}
    kind = source.get("source")
    if kind == "github":
        repo = source["repo"]
        if repo.split("/")[-1].startswith("ai-agent-"):
            return None
        mapped = {"source": "url", "url": f"https://github.com/{repo}.git"}
    elif kind in ("url", "git-subdir", "npm"):
        mapped = dict(source)
    else:
        sys.exit(f"Plugin '{entry['name']}': no Codex mapping for source {json.dumps(source)}; extend codex_source() in scripts/sync-manifests.sh")
    if "ref" in source:
        mapped["ref"] = source["ref"]
    return mapped

policy = {"installation": "AVAILABLE", "authentication": "ON_INSTALL"}
plugins = []
for entry in claude_market["plugins"]:
    mapped = codex_source(entry)
    if mapped is None:
        continue
    plugins.append({
        "name": entry["name"],
        "description": entry["description"],
        "source": mapped,
        "policy": policy,
        "category": "Productivity",
    })
codex_market = {
    "name": claude_market["name"],
    "interface": {"displayName": "AI Standards" if claude_market["name"] == "ai-standards" else claude_market["name"]},
    "plugins": plugins,
}

outputs = {
    "plugin.json": json.dumps(portable, indent=2, ensure_ascii=False) + "\n",
    ".agents/plugins/marketplace.json": json.dumps(codex_market, indent=2, ensure_ascii=False) + "\n",
}

# Shared references: source file -> the skills that ship a copy of it.
# Edit the source under shared/references/, never a copy. Dist repos have no shared/, so this is skipped there.
SHARED = {
    "repo-config.md": ["commit", "issue", "pr", "plan-ship"],
    "tickets.md": ["commit", "pr", "plan-ship"],
    "agent-tools.md": ["pr", "plan-ship"],
    "findings.md": ["pr", "plan-ship"],
    "commits.md": ["commit", "pr", "plan-ship"],
}
shared_dir = os.path.join(root, "shared", "references")
if os.path.isdir(shared_dir):
    for name, skills in SHARED.items():
        with open(os.path.join(shared_dir, name), encoding="utf-8") as f:
            source = f.read()
        for skill in skills:
            outputs[f"skills/{skill}/references/{name}"] = source

# Codex custom agents: agents/<name>.md -> codex/agents/<name>.toml, for users to copy into .codex/agents/.
# OpenCode subagents: agents/<name>.md -> opencode/agents/<name>.md, for users to copy into .opencode/agents/.
# Neither Codex nor OpenCode plugins can ship agents, so these are files to copy, not something an install puts in place.
# Only the description and the prompt carry over: Codex has no `tools` list, `model` names a Claude model, and the OpenCode copy names none so the agent runs on the session's.
# The `tools` allowlist is not mirrored for OpenCode: its `tools` field is deprecated, and written as permission rules an allowlist's `allow` comes last and overrides the session's `ask` rules, such as the one for reading .env files.
agents_dir = os.path.join(root, "agents")
if os.path.isdir(agents_dir):
    for fname in sorted(os.listdir(agents_dir)):
        if not fname.endswith(".md"):
            continue
        with open(os.path.join(agents_dir, fname), encoding="utf-8") as f:
            text = f.read()
        _, front, body = text.split("---\n", 2)
        meta = dict(line.split(": ", 1) for line in front.splitlines() if ": " in line and not line.startswith(" "))
        body = body.strip("\n") + "\n"
        if "'''" in body:
            sys.exit(f"agents/{fname}: body contains ''', which a TOML literal string cannot hold")
        outputs[f"codex/agents/{meta['name']}.toml"] = (
            f"# Generated from agents/{fname} by scripts/sync-manifests.sh; edit the source, not this file.\n"
            f"# Copy into .codex/agents/ (project) or ~/.codex/agents/ (personal).\n"
            f"name = {json.dumps(meta['name'])}\n"
            f"description = {json.dumps(meta['description'], ensure_ascii=False)}\n"
            f"developer_instructions = '''\n{body}'''\n"
        )
        outputs[f"opencode/agents/{meta['name']}.md"] = (
            f"---\ndescription: {json.dumps(meta['description'], ensure_ascii=False)}\nmode: subagent\n---\n\n{body}"
        )

# OpenCode HTTP skills catalog: skills/index.json <- skills/<skill>/**, one entry per skill with every file it ships.
# OpenCode has no marketplace: a repository lists the catalog's URL in its `skills` config, and OpenCode downloads what each entry names.
# `version` is a digest of the files, so it changes whenever one does and OpenCode refreshes its copy.
# Line ends are normalized, so a checkout with another one digests the same; dot files are left out, since they are never shipped.
skills_dir = os.path.join(root, "skills")
catalog = []
if os.path.isdir(skills_dir):
    for name in sorted(os.listdir(skills_dir)):
        folder = os.path.join(skills_dir, name)
        if not os.path.isfile(os.path.join(folder, "SKILL.md")):
            continue
        contents = {}
        for dirpath, dirnames, filenames in os.walk(folder):
            dirnames[:] = [d for d in dirnames if not d.startswith(".")]
            for fname in filenames:
                if fname.startswith("."):
                    continue
                path = os.path.join(dirpath, fname)
                with open(path, "rb") as f:
                    contents[os.path.relpath(path, folder).replace(os.sep, "/")] = f.read()
        # Files this run is about to write (the shared reference copies) count as written, so one run leaves the catalog current.
        prefix = f"skills/{name}/"
        for rel, text in outputs.items():
            if rel.startswith(prefix):
                contents[rel[len(prefix):]] = text.encode("utf-8")
        # Walk order: a folder's files, then its subfolders, each sorted by name.
        files = sorted(contents, key=lambda rel: [(1, part) for part in rel.split("/")[:-1]] + [(0, rel.split("/")[-1])])
        digest = hashlib.sha256()
        for rel in files:
            digest.update(contents[rel].replace(b"\r\n", b"\n"))
        catalog.append({"name": name, "version": digest.hexdigest()[:12], "files": files})
    outputs["skills/index.json"] = json.dumps({"skills": catalog}, indent=2, ensure_ascii=False) + "\n"

stale = []
for rel, text in outputs.items():
    path = os.path.join(root, rel)
    current = None
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            current = f.read()
    if current == text:
        continue
    if mode == "check":
        stale.append(rel)
    else:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"  ✓ wrote {rel}")

if stale:
    print("Out of date, run scripts/sync-manifests.sh: " + ", ".join(stale), file=sys.stderr)
    sys.exit(1)
PYEOF
