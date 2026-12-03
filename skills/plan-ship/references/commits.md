# How many commits a change lands as

The `pr` and `plan-ship` skills follow this rule, and the `commit` skill writes messages to fit it.
It covers how many commits a branch holds, not how each message reads: the `commit` skill's rules cover that.

## The default: one commit per task

A task, issue, or ticket lands as **one commit**.
A refactor the feature needs, the feature, its tests, its data, and the docs or AI config files about it all go in that one commit.
Reviewers read the PR as one change, and `git log`, `git revert`, and `git bisect` should see it as one too.

Write one message for the whole change: the subject says what the task does, and the body has one bullet per topic, in past tense, following the `commit` skill's rules.
Without the `commit` skill, match the subject style of the repo's last 20 commits and still write one past-tense bullet per topic.
A topic that would have been its own commit becomes a bullet, not a second commit.

## When it is more than one

| Mode  | When                                                                                                  | What lands                                                               |
| ----- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `one` | The default                                                                                           | One commit                                                               |
| `few` | The user asks for it, or the plan holds independent pieces that are each worth reverting on their own | A few commits, each a piece that builds and could be reverted on its own |

Splitting by layer (refactor, then feature, then data) is not a reason for `few`: none of those pieces is worth reverting without the others.
Under either mode, tests ride in the same commit as the logic they cover; a standalone `test:` commit is fine only when no logic changed.

**A separate concern is not a second commit.**
When the work turns up something that is not part of this task — an unrelated refactor, a bug found in passing, an update nobody asked for — leave it out of this branch.
Name it to the user and propose it as its own task or PR.
`plan-ship` records it in the plan under **Risks and open questions** as a separate concern.

## Setting the mode

Read it in this order; the first one found wins:

1. The user's request (`--commits one|few` in `plan-ship`, or in words).
1. `plan-ship.commits` in the repo config, for `plan-ship` runs and the `pr` run it hands off to.
1. The top-level `commits:` key in the repo config (see `repo-config.md`).
1. `one`.

`plan-ship` passes the mode it settled on to `pr`, and `pr` passes it to the `commit` skill.

## Commits that already exist

The mode decides how *new* work lands; it never squashes or reorders commits that were on the branch before this run.
When `pr` runs on a branch that already holds several commits, leave them as they are, and raise squashing only at merge time, as the `pr` skill's **Merge** step does.

## Fixes after the commit exists

When the branch holds exactly one commit for the task, pushed or not, a fix that belongs to the same task **amends** it.
Show the commit preview first, with the message as it will read after the amend; the user's OK is the approval, as for any commit.
Then:

```bash
git commit --amend --no-edit     # or update the message when the fix changes what it says
git push --force-with-lease      # only when the branch is already pushed
```

When the branch holds several commits, or another open PR is stacked on this branch, add a new commit instead: amending would rewrite history that the stacked PR is built on.
A fix that is unrelated to the task, or an update that is its own topic, lands as a **new commit** instead, or, if it is a separate concern, as its own task.

After a force-push to an open PR, the comment that says what changed gives the undo as the previous SHA, since `git revert` cannot undo an amend:

```markdown
Amended to `d4e5f6a` (was `a1b2c3d`): fixes the failing `lint` check (unused import in `src/api.ts`).
Undo: `git push --force-with-lease origin a1b2c3d:<branch>`
```

With `few`, a fix amends the commit it belongs to: `git commit --fixup <sha>`, then `git rebase --autosquash <base>`, which needs no interactive editor on git 2.44 or later.
