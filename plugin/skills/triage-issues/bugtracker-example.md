# Example `bugTracker` block

Add this to `.gvt-agent.json` (GitHub / `gh` example — adjust queries, labels,
and the CLI for your tracker):

```json
"bugTracker": {
  "kind": "github",
  "actionQuery": "gh issue list --state open -L 200 --json number,title,labels,body,assignees,author,createdAt,milestone",
  "comparisonQuery": "gh issue list --state all -L 500 --json number,title,labels,state",
  "readOne": "gh issue view {id} --json number,title,body,labels,comments",
  "commentsQuery": "gh issue list --state open -L 200 --json number,comments",
  "structureQuery": "gh issue list --state open -L 200 --json number,parent,subIssuesSummary",
  "refStateQuery": "gh api repos/{repo}/issues/{id} --jq '{number,state,state_reason,closed_at,pull_request:(.pull_request != null),sub_issues_summary}'",
  "triagedLabel": "triaged",
  "needsInfoLabel": "needs-info"
}
```

Keep `actionQuery` scoped to the **whole open backlog** — do **not** narrow it to a
single label (e.g. `--label bug`). The triage-need detection subtracts only
`triagedLabel`, so a label-scoped `actionQuery` silently hides untriaged issues
that don't match the label (enhancements, docs, tech-debt), making the backlog look
groomed when it isn't.

`commentsQuery`, `structureQuery` and `refStateQuery` feed the analyst's `[refs]`
cross-reference check, and all three are optional. `commentsQuery` and
`structureQuery` are bulk fetches: give them the **same `-L` as `actionQuery`**
(200 in the example above), so truncation (a
returned count equal to `-L`) is detected consistently across them. JSON has no
comments, so the constraint lives here. `refStateQuery` is a per-reference lookup
and takes `{repo}` and `{id}`; it has no `-L`.
