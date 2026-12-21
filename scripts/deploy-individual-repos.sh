#!/bin/bash
# Deploy individual plugin repos to GitHub
# Usage: deploy-individual-repos.sh <repo-name> [repo-name...]
# Example: deploy-individual-repos.sh ai-agent-readability-improver ai-skill-tamagui

set -e

if [ $# -eq 0 ]; then
  echo "Usage: $0 <repo-name> [repo-name...]"
  echo "Example: $0 ai-agent-readability-improver ai-skill-tamagui"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
DIST_DIR="${ROOT_DIR}/dist-repos"
TEMP_DIR="${ROOT_DIR}/.repo-cache"

AUTHOR="guillempuche"

# Topics for each repo type
SKILL_TOPICS="ai-skills claude-code cursor copilot ai-agents"
AGENT_TOPICS="ai-agents claude-code cursor copilot ai-skills"

# GitHub rejects an over-long repo description but documents no limit, so this
# is a conservative cap, not a published figure. Only the GitHub "About" blurb
# is trimmed, and only on a word boundary; plugin.json keeps the full text.
GH_DESC_MAX=350

mkdir -p "$TEMP_DIR"

echo "Deploying repos from $DIST_DIR"
echo ""

for repo_name in "$@"; do
  repo_dir="$DIST_DIR/$repo_name"

  if [ ! -d "$repo_dir" ]; then
    echo "ERROR: $repo_dir not found. Run generate-individual-repos.sh $repo_name first."
    exit 1
  fi
  cache_dir="$TEMP_DIR/$repo_name"

  echo "=== $repo_name ==="

  # Determine topics based on repo type
  if [[ "$repo_name" == ai-skill-* ]]; then
    skill_name="${repo_name#ai-skill-}"
    topics="$SKILL_TOPICS $skill_name"
  else
    agent_name="${repo_name#ai-agent-}"
    topics="$AGENT_TOPICS $agent_name"
  fi

  # Check if repo exists on GitHub
  if gh repo view "$AUTHOR/$repo_name" &>/dev/null; then
    echo "  Repo exists, cloning..."

    # Clone or pull existing repo to cache
    if [ -d "$cache_dir/.git" ]; then
      cd "$cache_dir"
      git pull origin main --rebase 2>/dev/null || true
      cd "$ROOT_DIR"
    else
      rm -rf "$cache_dir"
      gh repo clone "$AUTHOR/$repo_name" "$cache_dir"
    fi

    # Copy new files (excluding .git)
    rsync -a --exclude='.git' --delete "$repo_dir/" "$cache_dir/"

    cd "$cache_dir"

    # Check if there are changes
    if git diff --quiet && git diff --staged --quiet && [ -z "$(git status --porcelain)" ]; then
      echo "  No changes"
    else
      git add -A
      git commit -m "Update from ai-standards

Co-Authored-By: Claude <noreply@anthropic.com>"
      git push origin main
      echo "  ✓ Updated"
    fi
  else
    echo "  Creating new repo..."

    description=$(sed -n 's/^  "description": "\(.*\)",$/\1/p' "$repo_dir/.claude-plugin/plugin.json" | head -1)
    # Undo the JSON escaping the generator applied (quotes before backslashes)
    description=${description//\\\"/\"}
    description=${description//\\\\/\\}
    if [ ${#description} -gt "$GH_DESC_MAX" ]; then
      description="${description:0:$((GH_DESC_MAX - 1))}"
      description="${description% *}…"
    fi

    gh repo create "$AUTHOR/$repo_name" --public --description "$description"

    # Initialize and push
    rm -rf "$cache_dir"
    cp -r "$repo_dir" "$cache_dir"
    cd "$cache_dir"
    git init
    git add -A
    git commit -m "Initial commit

Co-Authored-By: Claude <noreply@anthropic.com>"
    git remote add origin "https://github.com/$AUTHOR/$repo_name.git"
    git branch -M main
    git push -u origin main
    echo "  ✓ Created"
  fi

  # Add/update topics (for both new and existing repos)
  for topic in $topics; do
    gh repo edit "$AUTHOR/$repo_name" --add-topic "$topic" 2>/dev/null || true
  done

  echo "  https://github.com/$AUTHOR/$repo_name"
  echo ""

  cd "$ROOT_DIR"
done

echo "Done!"
echo ""
echo "Install commands:"
for repo_name in "$@"; do
  plugin_name=${repo_name#ai-skill-}
  plugin_name=${plugin_name#ai-agent-}
  echo "  /plugin install $plugin_name --marketplace $AUTHOR/$repo_name"
done
