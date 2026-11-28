---
name: release-npm-package
description: >-
  Cut a ROUTINE release of a package that ALREADY publishes to npmjs.com via the
  shared public-github-actions publish.yml OIDC recipe — bump, commit, tag, and
  trigger the publish workflow. The TAG push is what triggers publishing; there
  is no manual npm publish step. Reach for it whenever someone wants to ship a
  new version of an npm package that is already wired for OIDC publishing. Trigger
  on requests like "release the package", "cut a new version", "ship 0.2.0",
  "ship a patch", "bump and tag", "publish the new version to npm", or "push the
  release tag". It owns the whole job — state assessment and classification,
  version decision, the version bump commit, CHANGELOG move, tag creation, CI
  gate, and publish-run hand-off. Do NOT use it for: one-time publish setup where
  publish.yml is absent or not the v*.*.* OIDC recipe (use publish-npm-package
  instead; it owns that setup); releasing a marketplace plugin (use
  release-plugin); publishing to a private or internal registry (Azure Artifacts,
  GitHub Packages, etc.); or non-release work like adding a feature without
  shipping a version.
metadata:
  expects:
    tools:
      - command: git
        reason: Reads remote state, creates the release commit and version tag, and pushes branch and tag to origin
      - command: gh
        reason: Checks CI status on the release commit, fetches the live publish.yml shape from public-github-actions, and lists workflow runs after the tag push
      - command: npm
        reason: Reads published versions, bumps package.json version (npm version --no-git-tag-version), and verifies the release with npm view
    files:
      - path: package.json
        required: false
        reason: The package manifest being released — only this skill needs it, so it is not a universal contract requirement
      - path: .github/workflows/publish.yml
        required: false
        reason: The OIDC publish workflow that fires on the tag push — only this skill needs it, so it is not a universal contract requirement
    config:
      - key: commands.validate
        in: .gvt-agent.json
        required: false
        reason: Full validation suite run before the release commit — only invoked when present; not a universal requirement
---

# Release an npm package (public-github-actions OIDC recipe)

This skill cuts a **routine** release of a package that already publishes to
npmjs.com via the shared `GenvidTechnologies/public-github-actions` GitHub Actions
`publish.yml` recipe. "Routine" means the OIDC wiring is already in place — the
package has a `.github/workflows/publish.yml` triggered on `v*.*.*` tags with
`id-token: write` and no stored npm token.

The **tag push — not the branch push — is the publish trigger.** There is no
manual `npm publish` step; the skill's job is to get the in-repo git work right
(version bump, commit, tag), push the tag, and hand off watching the resulting
workflow run. A branch push alone does nothing to npm.

The steps this skill shares with `release-plugin` are in
`${CLAUDE_PLUGIN_ROOT}/docs/release-steps.md`, numbered; the phases below cite
them as "shared step N".

Work that ships no version, such as adding a feature or fixing a bug, is not a
release. Do the work, and release later when asked.

## Confirm the repo is on the OIDC recipe (hard gate)

Before doing anything else, assert that `.github/workflows/publish.yml` exists
**and** matches the public-github-actions OIDC shape: triggered on `push: tags:
v*.*.*`, has `id-token: write`, and has **no** step that reads an npm token
secret.

Fetch the canonical template to compare shape (trigger + OIDC block only — not
a byte diff):

```bash
gh api repos/GenvidTechnologies/public-github-actions/contents/templates/publish.yml \
  --jq .content | base64 -d
```

If `publish.yml` is absent or does not match this shape → **STOP**. Tell the
user this is a setup task, not a routine release, and redirect to
`publish-npm-package`.

### Verify `uses:` references resolve to canonical paths (post-rename redirect guard)

`gh api repos/<owner>/<repo>` silently follows repo-rename and org-transfer
redirects — but GitHub Actions `uses:` does **not**. A `uses:` line pointing
at a renamed or moved shared-CI repo's old path passes every `gh api`-based
check yet fails the Actions run instantly (0 seconds, "This run likely failed
because of a workflow file issue", no jobs started).

Extract the repo-slug references — only `<owner>/<repo>/...@<ref>` forms count;
local (`./`) and `docker://` `uses:` values name no repo and are correctly
skipped:

```bash
grep -rhoE 'uses:\s+[^./][^ ]+/[^ ]+/[^ ]+@' .github/workflows/ci.yml .github/workflows/publish.yml
```

For each `<owner>/<repo>` found, assert that the API returns the same path as
written:

```bash
gh api repos/<owner>/<repo> --jq .full_name
```

The returned `full_name` **must equal** the `<owner>/<repo>` written in the
`uses:` line, **compared case-insensitively** (GitHub slugs are
case-insensitive, and so is Actions' lookup — so a casing-only difference is
*not* a stale ref, just non-canonical casing). A genuine mismatch means the
reference points at a redirect alias — the repo was renamed or moved — **STOP**
and update the `uses:` line to the canonical `full_name` before releasing.

A **failed** `gh api` call is a different condition, not a mismatch: a `404`
means the path is wrong or the repo is gone entirely (a rename with no
redirect, or a typo), a `403` means it's private/inaccessible. Resolve the
access/path problem first rather than reading it as a clean rename.

Example: `uses: genvid-holdings/genvid-public-ci/...` returning `full_name`
`GenvidTechnologies/public-github-actions` → stale ref, fix it.

## Invariants this skill protects (the npm release triangle)

A correct release keeps these facts consistent — the **npm release triangle**:

1. The git tag is `vX.Y.Z` and the tag string minus its leading `v` **equals**
   `package.json` `version` at the tagged commit. Assert this BEFORE pushing
   the tag — catching a mismatch here costs nothing; catching it after costs a
   version number.
2. The **three manifest spots** agree: `package.json` `version`, and both
   occurrences in `package-lock.json` (`version` at root and
   `packages[""].version`). All three must carry the same value.
3. The target version is **not already published** and `vX.Y.Z` is not an
   existing tag. npm versions are immutable, so a half-failed prior publish →
   bump to next patch, never retry the same version.
4. Top-level `main`/`types`/`exports` stay top-level (not moved into
   `publishConfig`): npm 11.x does not apply `publishConfig` overrides of
   those fields, so a package that relies on them ships its source entry
   points. Run `npm pack` and inspect the packed manifest only if the
   commit range touched `package.json` `main`/`types`/`exports`/`files`/
   `publishConfig` or `tsconfig` — otherwise skip and say so.
5. If the package has a `CHANGELOG.md`, it must have a dated `[X.Y.Z]` section
   for the version being released before the tag is pushed.

## Phase 1 — Assess state (fetch first)

1. Fetch (shared step 1).
2. Get onto the default branch (shared step 2). In a git worktree, shared step 2
   says whether to release from the worktree or from a fresh clone.
3. Read the shared facts (shared step 3), and these facts of the package:
   - Remote `package.json` version: `git show origin/<default>:package.json | node
     -e "process.stdin.resume();let d='';process.stdin.on('data',c=>d+=c);
     process.stdin.on('end',()=>console.log(JSON.parse(d).version))"`.
   - Latest `v*` tag: `git for-each-ref --sort=-creatordate --count=1
     --format='%(refname:short)' 'refs/tags/v*'`.
   - Published versions: `npm view <name> versions --json`; latest: `npm view
     <name> version`.
   - Whether `CHANGELOG.md` has an `[Unreleased]` section.
4. Classify into exactly one state and echo it to the user. The states
   `local-stale-ff` and `version-already-landed` are defined in shared step 4;
   this table adds the package's test for `version-already-landed`.

| State | How to recognize it | Action |
|---|---|---|
| **needs-bump** | Clean, up to date; remote `package.json` version == latest tag (and published on npm) | Normal path: Phase 2 picks next version, Phase 3 bumps + commits, Phase 5 tags |
| **version-already-landed** | Remote `package.json` version is ahead of the latest `v*` tag AND that version is not yet published on npm | Shared step 4. SKIP Phase 3; confirm 3 manifest spots carry the bumped version; Phase 5 tags the existing commit |
| **local-stale-ff** | Shared step 4 | Shared step 4 |
| **first-release** | No prior `v*` tags AND (name unpublished OR current version unpublished) | Skip prior-tag diffs; default lightweight tag + note it. BUT if the name was **never** published at all → STOP, redirect to `publish-npm-package` |
| **already-published** | Target version already in `npm view <name> versions --json` OR already has a matching `vX.Y.Z` tag | REFUSE. Tell user to pick the next free version. A half-failed prior publish → bump to next patch |

## Phase 2 — Determine version and release type

**Refusal guard:** before accepting any `X.Y.Z`, assert that `vX.Y.Z` is not an
existing tag **and** `X.Y.Z` is not in `npm view <name> versions --json`. State
the chosen version explicitly.

Version decision (in priority order):

1. **Explicit override wins.** If the user named a version, validate it against
   the refusal guard, then use it.
2. **Infer from the commit range:**

   ```bash
   git log --oneline <last-tag>..origin/<default>
   ```

   New feature → **minor**. Fixes or internal changes → **patch**. Breaking
   change → **major**.

3. **0.x advisory.** At 0.x a breaking public-API change (removing or renaming
   an export from the entry point) takes a **minor** bump, not a major — surface
   it, confirm with the user, never auto-decide a 0.x major.

4. **In `version-already-landed`:** read the version from the merged
   `package.json`; do not infer.

## Phase 3 — Prepare the repo (one commit; conditional)

SKIP this entire phase in the `version-already-landed` state.

Steps:

1. **Bump `package.json` version.** On a confirmed single-package repo (no
   `workspaces` field in `package.json`, no `pnpm-workspace.yaml`), run:

   ```bash
   npm version <bump-type-or-explicit-version> --no-git-tag-version
   ```

   `--no-git-tag-version` prevents npm from committing or tagging. Re-read
   `package.json` after to confirm all **three manifest spots** carry the new
   version.

   **Workspace guard:** if `workspaces` is present in `package.json` or
   `pnpm-workspace.yaml` exists, do NOT run `npm version` — fall back to
   manually editing the three spots in the root manifest and ask the user to
   confirm member manifests. Do not auto-traverse workspace members. In a
   workspace repo, `npm version` bumps only the root manifest, which leaves a
   wrong or misleading state.

2. **CHANGELOG.** If the package has a `CHANGELOG.md` with an `[Unreleased]`
   section, move it (shared step 5). With no `CHANGELOG.md`, skip this step.

3. **Validate.** If `commands.validate` is present in `.gvt-agent.json`, run
   it now.

4. **Release commit.** Show the diff; collect a single review confirmation. Read
   the consuming repo's `CLAUDE.md` for commit format; default to
   `chore: Release X.Y.Z`. Stage `package.json`, `package-lock.json`, and
   `CHANGELOG.md` (if modified).

5. **Check the subject before pushing** (shared step 6): `git log -1 --format=%s`
   must print exactly the subject chosen in step 4.

Present ONE "here's the plan, proceed?" gate covering all non-irreversible steps.
The tag push gets its own separate hard confirm.

## Phase 4 — CI gate (graceful)

Run the CI gate of shared step 7 on the release commit.

A **0-second "workflow file issue" failure with no jobs started** — especially
right after a repo move or rename — almost always means a stale `uses:`
reference, not a code problem. Do not bump the version chasing it; run the
canonical-path check from the hard gate above and fix the workflow ref first.

## Phase 5 — Tag-convention detection and release runbook (ordered)

### Detect the tag convention

```bash
git for-each-ref --sort=-creatordate --count=1 \
  --format='%(refname:short)' 'refs/tags/v*'
```

Then check whether the most recent `v*` tag is annotated or lightweight:

```bash
git cat-file -t <tag>   # "tag" → annotated, "commit" → lightweight
```

No prior `v*` tags → default to **lightweight** and note it. Echo the detected
convention to the user. Some repos use annotated tags and some use lightweight
ones, so detect the convention and do not impose one.

### Release runbook (perform in this order)

1. **Land the release commit on the default branch.**
   - Unprotected branch: `git push origin <default>`.
   - Protected branch: push a branch, delegate to the `create-pr` skill, and
     tag the squash-merge commit after the PR lands.
   - Case A of shared step 2 (release from the worktree): the merge of the
     project's final pull request lands it, instead of the two bullets above.

2. **CI gate** (Phase 4, on the landed commit).

3. **Assert tag == version BEFORE tagging.** Confirm the tag string minus `v`
   equals `package.json` `version` at the tip of `origin/<default>`.

4. **Create and push the tag.** This step gets its own hard confirm.

   ```bash
   # Annotated (if that is the detected convention):
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   git push origin vX.Y.Z

   # Lightweight (if that is the detected convention):
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

   Push the branch FIRST (in case A of shared step 2, merge the final pull
   request first), then the tag. The tag push — not the branch push —
   triggers `publish.yml`.

   These commands tag `HEAD`, the landed commit on a checkout of the default
   branch. In case A of shared step 2, put the squash commit of the
   final pull request after the tag name (`git tag -a vX.Y.Z <sha> -m …` or
   `git tag vX.Y.Z <sha>`), with the SHA that shared step 2 reads (its items 5 to 8).

5. **Watch the publish run and verify.**

   ```bash
   gh run list --workflow=publish.yml --limit=5   # find the triggered run
   gh run view <run-id>                            # monitor progress
   npm view <package-name> version                 # confirm after the run
   ```

   Do NOT block-poll the async publish. Report the `gh run` command and the
   `npm view` verification command; the user can run them to track progress.

6. **Optional packaging verification.** Run `npm pack` and inspect the packed
   manifest only if the commit range touched `package.json` `main`/`types`/
   `exports`/`files`/`publishConfig` or `tsconfig`. Otherwise skip and say so.

## Rollback

- **Pre-tag-push:** nothing has been published. No rollback needed — fix and
  continue.
- **Post-publish failure** (workflow run failed after the tag push): bump to the
  next patch version and start from Phase 1. **Never retry the same version** —
  even a failed OIDC publish may have left a partial record.

## Writing style

**Write technical text in the gvt-dev writing style.** Use short, direct sentences. Give each component one name and use it every time. Keep what you observed apart from what you infer and from what you checked. Put one action in each procedural step. Keep every condition, warning and statement of uncertainty. Say what each check can establish. Do not invent a measurement or a diagnosis. Text that ships (a doc, a code comment, a test name, a commit, an issue or PR body) is written in its own voice: it carries no instruction to its writer and no plan task id such as "T3". The style is inspired by ASD-STE100 and is not compliance with it. The full rules are in `${CLAUDE_PLUGIN_ROOT}/docs/writing-style.md`.
