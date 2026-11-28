# Release recovery

The two paths of `release-plugin` that run only after something went wrong. Phase 1 sends a `genuine-inconsistency` here, and Phase 5 sends a failed push here.

## Reconcile path (genuine-inconsistency only)

Print the full triangle and **which specific facts disagree** before touching
anything. Treat the **remote default branch's `plugin.json` version** as the
source of truth for "what is released". Offer one fix at a time, each behind an
explicit yes/no, and re-print state after each:

| Disagreement | Offered reconcile |
|--------------|-------------------|
| Marketplace `ref` ≠ released tag | Set `ref` to the tag that *is* on the default branch with a CHANGELOG entry (the true last good release) |
| Tag commit not on default branch (orphaned) | Report it; only with explicit confirmation, delete + recreate the tag on the correct commit. **Never silently move a tag** |
| Tag ↔ `plugin.json` mismatch | Align the lagging side to the released version on the default branch. **First rule out the `version-already-landed` state (Phase 1)** — when `plugin.json` is ahead by a pending version, "aligning" it *down* to the tag destroys the cycle's bump. That is a release to cut, not a defect to fix |
| Missing CHANGELOG section | Add the dated section for the already-tagged version from the commit range since the prior tag |

If the only problem is a stale local checkout, you are in **local-stale-ff**,
not here — do not "reconcile" a fast-forward.

## Rollback

The ordering of Phase 5 (tag before marketplace `ref`) makes the failure windows safe:

- **Release commit pushed, tag not yet pushed.** Nothing references the new
  version. Continue from tagging; if the wrong commit got the work, add a
  corrective commit — never force-push the default branch.
- **Tag pushed, marketplace push failed.** The tag exists but the catalog still
  points at the previous good `ref` — **consumers are unaffected** (they resolve
  the old version). Recovery is just re-pushing the marketplace edit. This is
  exactly why tag precedes marketplace.
- **Wrong version tagged and marketplace already updated.** Repoint the
  marketplace `ref` back to the last good tag first (consumer-facing fix), then
  delete + recreate the bad tag with confirmation.
