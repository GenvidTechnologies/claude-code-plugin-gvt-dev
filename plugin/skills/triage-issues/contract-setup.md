# Establish the contract

The branches of `triage-issues` that set up the conventions contract. §0 step 1
of `SKILL.md` sends a run here on three of its five outcomes: the 5.x location,
a near-miss with no canonical file, and no contract at all. On the "Both
present" outcome, §0c sends a run to the last section, "Stale duplicate".
Section and step numbers (§0 steps 1, 3 and 5, §0a, §0c, §4, §5) name the
sections of `SKILL.md`. "Step 1", "step 3" and "step 5" alone are the steps of
`SKILL.md` §0.

**Contract at the 5.x location.** Step 1 found no
`paths['docs/issue-triage.md']` override, nothing at the wiki-derived default
(`<wikiDir>/issue-triage.md`), and a file at `docs/issue-triage.md`, where 5.x
versions of this plugin looked for the contract. That file is the contract, not
a near-miss, so none of the near-miss options below applies. Offer two options
via `AskUserQuestion`:
- **Pin it** — the **default**. Insert
  `paths['docs/issue-triage.md'] = "docs/issue-triage.md"` into
  `.gvt-agent.json` as a key insertion that preserves every other key. The file
  stays where it is. Then resolve again: the outcome is "Canonical".
- **Move it to the wiki-derived default.** Do the near-miss rename below, with
  the scaffold target ("No contract at all" below), its occupied-destination
  rule and its write order. Then fall through to step 3.

In `--non-interactive` and under `--force` alike, **pin and report**: insert the
override, leave the file where it is, and carry into the §5 closing summary that
the contract sits at the 5.x location, with the move an interactive run would
offer. Nothing moves into the wiki unattended. Inserting a config key is not a
move (§0 step 5).

**Near-miss found.** Step 1 detected a file (under the resolved contract's
parent directory, under `docs/`, or at the top level of `<wikiDir>/` or
`<wikiDir>/process/`) that looks like the triage contract under
a different name, with no canonical file at the resolved path present.
Report, for every candidate:
- its path,
- its first line,
- its heading list (`##`/`###` lines), and
- whether it carries the marker line — a marker-bearing candidate is far more
  likely to be the dead-orphan case than a coincidental filename match.

**Rank marker-bearing candidates first.** If more than one near-miss exists,
present all of them — never auto-pick one.

Offer three options via `AskUserQuestion`:
- **Rename it to the contract path** — the **default**. `git mv` the file
  when it is tracked, a plain filesystem move otherwise; this preserves every
  hand-authored word. Then fall through to step 3 as if the contract had
  always lived at the resolved path. With a `paths['docs/issue-triage.md']`
  override, the rename target is the override path. With none, the rename
  target is the scaffold target ("No contract at all" below):
  `<wikiDir>/process/issue-triage.md` when `<wikiDir>/process/` exists, else
  `<wikiDir>/issue-triage.md`, so a wiki-resident candidate is never moved out
  of the bundle. Show that destination in the offer.
  - **Occupied destination.** No file is ever moved or copied onto an existing
    file unattended, whether it is this rename's move or the scaffold's copy
    below. A destination counts as occupied when anything other than the
    candidate itself exists at that path (a file the derived-page veto of §0 step 1
    excluded can sit there). Interactively it is a conflict: never write onto
    it. Report both files, and offer to keep both, to merge (preview, then
    apply, per `development-principles.md` principle #6), or to pick a
    different destination. Under `--force` and `--non-interactive` it defers:
    write nothing, and report the occupied path in §5 as outstanding (with the
    candidate's path too, for a rename).
  - **Write order.** The rename moves the file first and then, when the target
    is `<wikiDir>/process/issue-triage.md`, writes the `paths` override (the
    wiki-derived default needs none). A stop in between leaves the file at
    `<wikiDir>/process/issue-triage.md` with no override; the next run's scan
    finds it at its own target, where only the override is written, so it
    heals. (The scaffold
    branch below writes the override first instead, and heals because the
    scaffold re-offers on Absent.)
  - If the candidate already sits at that target path, there is nothing to
    move: write only the override. §0c then registers it under the wiki
    regime.
- **Replace it with a fresh scaffold** — destructive. Enumerate exactly what
  gets discarded (the file's path, size, and heading list) and, per
  `development-principles.md` principle #6, **preview the plan in one turn and
  apply it in the next**, only after the user has seen it, before writing
  anything.
- **Keep both** — the skill still reads only the resolved path, so state
  plainly that choosing to keep both files leaves the near-miss dead and
  unread, and carry it into the §5 closing summary as an outstanding item.

On the **rename** option specifically, do not carry over the scaffold
branch's variant-matching nudge — an adopted, hand-authored doc has no chosen
variant to match. §0c's evidence-based label-keys check, and its
required-headings check, run instead once the contract is adopted. (**Replace**
produces a fresh scaffold, so the nudge still applies there; **keep both**
leaves no resolved contract, so §0c does not run at all.)

In `--non-interactive`, **defer**: report the near-miss and the three options
above, write nothing — no rename, no scaffold — and stop the run, recording
the deferral as an outstanding item. This deliberately departs from issue
#178's own acceptance criterion, which asked for unattended auto-rename:
renaming a hand-authored consumer file unattended is a write the §4 safety
table had no row for, and deferring still prevents the double-scaffold
outcome without an unattended mutation of the user's file. **Inside the wiki,
nothing moves unattended:** a candidate whose source lies inside `<wikiDir>/`,
or whose rename destination does (the wiki default or an override path), defers
under `--force` and under `--non-interactive` alike. Report it in §5 as
outstanding, with the destination an interactive run would offer. The
`--force` rename (the documented default) applies only when the source and
the destination are both outside the wiki, exactly one marker-bearing
candidate exists, and the destination is not occupied (the occupied-destination
rule above); then
§0c's required-headings check runs report-only and its registration sub-block
runs automatically. In the mixed case, one marker-bearing candidate plus
glob-only candidates, rename the marker-bearing one; the glob-only candidates
stay deferred. A glob-only candidate (matched by filename alone) is carried into §5 as outstanding, and so are all
candidates when two or more are marker-bearing (never auto-pick).

**No contract at all.** If the resolved path is absent, offer to scaffold it
there — do not guess conventions. **Scaffold target.** With a
`paths['docs/issue-triage.md']` override, the target is the override path.
With none, the target is `<wikiDir>/process/issue-triage.md` when
`<wikiDir>/process/` exists, else `<wikiDir>/issue-triage.md`. This choice
covers the scaffold only: no contract exists at either location when the
target is chosen. (A rename checks its resolved destination, and an occupied
one is a conflict; see above.) The scaffold target is checked against the
occupied-destination rule (above) before anything is written, so a deferred or
declined scaffold leaves `.gvt-agent.json` untouched. For the
`<wikiDir>/process/issue-triage.md` target, the skill writes the override
before the file on acceptance: it inserts `paths['docs/issue-triage.md']`
into `.gvt-agent.json` as a key insertion that preserves every other key, then
copies the template. If a run stops between the two writes, the next run
resolves the override, finds it Absent and re-offers the scaffold, so it heals
itself; the reverse order would leave an unread file. The
`<wikiDir>/issue-triage.md` target is the wiki-derived default and needs no
override, so the skill only copies the template. Step 1's near-miss scan also covers the
top level of `<wikiDir>/` and `<wikiDir>/process/`, so a
`wiki/bug-triage.md` is not missed and double-scaffolded. Two bundled templates exist; pick the one
that matches the repo's label scheme:
- `${CLAUDE_PLUGIN_ROOT}/skills/triage-issues/issue-triage.template.md` — the
  **structured** variant (`type:*` / `priority/*` / `area:*` taxonomy).
- `${CLAUDE_PLUGIN_ROOT}/skills/triage-issues/issue-triage.flat.template.md` — the
  **flat** variant for repos using a simple category-label set (e.g. GitHub's
  defaults: `bug`, `enhancement`, `documentation`, `duplicate`, `question`,
  `wontfix`) with no `type:`/`priority/`/`area:` scheme.

**Detect the default:** probe the repo's labels (`gh label list --json name -L 200`,
or the tracker equivalent). If any label name is prefixed `type:` or `priority/`,
default to **structured**; otherwise default to **flat**. Confirm the choice with
the user (`AskUserQuestion`, detected default first) before copying — the probe is
a heuristic, not a verdict. Once scaffolded, remind the user to set the
`bugTracker` block's `needsInfoLabel`/`triagedLabel` to match the chosen variant
(the flat variant reuses `question` for needs-info). In `--non-interactive`, copy
the detected default without asking.

**Wiki-bundle target.** When the resolved path lies inside `wiki.wikiDir`
(read from `.gvt-agent.json`, default `wiki`), the scaffolded file opens with
a minimal OKF frontmatter block — `---`, `type: convention`, a `title`, a
`description`, `---` — before the template body: the wiki schema (`wiki/schema.md`,
OKF §4.1/§11.2) requires a non-empty `type` on every page,
and the `title` and `description` give the index entry text to quote.

Once scaffolded, §0c's "Registration follows the contract's location"
sub-block registers the new contract in the index its location calls for.

**If the user declines scaffolding, or a quick scan of the open backlog shows no
bugs** (a tiny enhancement/chore backlog where the full taxonomy is overkill),
offer a **light-touch groom** instead (→ §0a, which skips the rest of §0).
Otherwise proceed with the full workflow only once the contract exists.

**Stale duplicate.** Only on step 1's **both present** outcome, where a
near-miss sits alongside a canonical file at the resolved path. The canonical
file is the contract and the run proceeds normally; the near-miss is dead
weight that may contradict it — and, having never been read, may be the older
and more carefully written of the two. Report it by path, with its first line
and heading list so the user can judge, then offer either **removing** it or
**merging** its content into the canonical file. Removal is destructive and a
merge rewrites the live contract, so both take per-option approval and the
preview-then-apply discipline of `development-principles.md` principle #6.
In `--non-interactive`, defer and write nothing; `--force` defers it too and never removes it unattended. Either way, carry the outcome into the §5 closing summary.
