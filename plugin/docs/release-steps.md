# Release steps

The skills `release-plugin` and `release-npm-package` run one release procedure. This file holds the steps that they share. Each skill reads a step here at the point where the skill cites it, by its number. Each skill keeps the steps and the invariants that only it has: the marketplace `source.ref` for a plugin, and the registry checks for an npm package.

In this file:

- `<default>` is the default branch of `origin`.
- `<manifest>` is the file that carries the version: `<plugin_root>/.claude-plugin/plugin.json` for a plugin, `package.json` for an npm package.
- `<changelog>` is the `CHANGELOG.md` of the release: `<plugin_root>/CHANGELOG.md` for a plugin, the package's `CHANGELOG.md` for an npm package.

## 1. Fetch before you classify

**Never reason about release state from a local checkout you haven't synced.** The most common false alarm is a local branch that is behind `origin`. It looks like a broken release, but it is only stale. Start every run with:

```bash
git fetch origin --tags --prune
```

## 2. Get onto the default branch, or into a fresh clone

**You were probably invoked from the just-merged feature branch.** Releasing right after a pull request merges is the common case, so the working checkout is often the feature branch. A squash merge may already have deleted that branch on the remote (`git status` shows `[gone]`). Get onto an up-to-date default branch before you classify:

```bash
git checkout <default>
git merge --ff-only origin/<default>
```

Otherwise the skill prepares the release commit on the wrong ref.

**In a git worktree, release from a fresh clone instead.** A session isolated in a worktree cannot check out the default branch there when another worktree, usually the main checkout, already has it checked out. Do not switch or reset the worktree to get around this. Clone the repository over HTTPS into the session's scratch directory (`git clone https://github.com/<org>/<repo>.git <scratch>/<name>`), and run every phase of the skill in that clone. Its default branch is current, and nothing else uses it. Leave the worktree as it is; its branch is the merged feature branch.

## 3. Read the shared facts

Read the remote side, not only the local one:

- The default branch tip: `git rev-parse origin/<default>`.
- The local tip: `git rev-parse HEAD`.
- The working tree: `git status -sb`.
- Whether the newest tag's commit is on the default branch: `git merge-base --is-ancestor <tag> origin/<default>`.

Each skill adds its own facts: the `<manifest>` version at `origin/<default>`, how it finds the newest tag, and the state of its registry or catalog.

> **Windows note.** Under Git Bash (the Bash tool on Windows), a `git show <ref>:<path>` command can get mangled: the `:` becomes `;` and `/` becomes `\`. For example, `git show origin/main:plugin/.claude-plugin/plugin.json` fails with an "ambiguous argument" error. Prefix the command with `MSYS_NO_PATHCONV=1`, or read the file after you check out the branch. PowerShell is not affected.

## 4. The shared states

Each skill classifies the release into exactly one state from its Phase 1 table. These two states mean the same thing in both skills, and both skills use these names:

| State | How to recognize it | Action |
|---|---|---|
| **local-stale-ff** | The working tree is clean, and local is *behind* `origin/<default>` with no divergent commits: `git rev-list --count HEAD..origin/<default>` is more than 0, and `git rev-list --count origin/<default>..HEAD` is 0. | This is **not** a broken release. Offer `git merge --ff-only origin/<default>`, then run Phase 1 again. Never reconcile a fast-forward. |
| **version-already-landed** | The `<manifest>` version at `origin/<default>` is *ahead* of the newest `v*` tag, and that version is not released yet. Each skill's table gives its own test for this state. | This is **not** a broken release: the version bump of this cycle has already landed. Carry that version into Phase 2 as the version being released. Do not bump it again, and never "align" it down to the tag. |

## 5. Move the CHANGELOG section

In `<changelog>`, move the content of `## [Unreleased]` into a new dated section `## [X.Y.Z] - <today>` (Keep a Changelog format). Leave an empty `## [Unreleased]` above it. Use the session's current date. Each skill says what to do when there is no `<changelog>`.

## 6. Check the release commit's subject

After the release commit and before any push, check that this command prints exactly the subject that the skill chose:

```bash
git log -1 --format=%s
```

A stale or reused message file commits with no error. Once a mislabelled release commit is on an unprotected default branch, only a later commit can correct it; it can never be amended.

## 7. CI gate (graceful)

A red default branch is a stop sign; absence of CI is not.

- If `.github/workflows/` has no workflow files, report "no CI configured, skipping the CI gate" and continue.
- If a pull request carried the release commit (the protected-branch path), `gh pr checks <pr>` must be green or neutral before you tag.
- Otherwise, check the release commit directly:

  ```bash
  gh api repos/<org>/<repo>/commits/<sha>/check-runs \
    --jq '.check_runs[] | {name, status, conclusion}'
  ```

  Require every concluded run to be `success`, `neutral` or `skipped`. Treat "no checks reported" as a pass with a warning, not as a failure.

**Tag only after the release commit's checks are green.**
