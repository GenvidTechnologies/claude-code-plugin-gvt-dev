# Maintainer notes

Notes for people working on the plugin itself, not for its consuming repos.

## Pages

* [Authoring Genvid Plugins](plugin-authoring.md) - Cross-plugin authoring gotchas — shipping MCP servers via plugin.json, npx package-name resolution, version pinning, step renumbering, and example naming.
* [Dogfooding the Plugin](dogfooding-the-plugin.md) - Why skills run here from the installed cache rather than plugin source, when to release before planning, and how to exercise unreleased source headlessly.
* [Audit Author-Time Findings](audit-author-time-findings.md) - Which audit findings fire only on the plugin source, the severity and report section of each, how the gate is enforced, and how to write passing pointers.
* [Testing the Audit](testing-the-audit.md) - Where testable audit logic lives, how red and green map onto skill work, how to prove a scanner ignores a surface, when to build an eval harness, and what a moved default scans.
* [Tests of Running Time](timing-tests.md) - How to write a test that checks that code runs in linear time, so that load on the machine does not turn it red and a quadratic implementation still fails.
* [Release-Cycle Rules](release-cycle-rules.md) - When a chain must branch at the start, how to read the plugin.json version against the newest tag, which bump a behaviour change takes, how a CHANGELOG entry closes, what the fix of an issue rewords, when it reads another issue's state live, how a sentence about changed behaviour is checked, where parallel branches put their entries, how a stacked side branch is merged after a squash merge, and where leak-guard runs.
* [Release Metrics](release-metrics.md) - The six metrics of the plugin: five per release from the tag (weight, prose versus code, change mix, coupling, backlog) and one per retro (usage), how each is computed, and where its history is kept.
* [Leaf-Dependency Posture](leaf-dependency-posture.md) - Which shared leaf libraries gvt-dev pins, where the mechanism/policy boundary sits, how code reaches a leaf, and the discipline for bumping an exact pin.
* [Leaf-Dependency Ledger](leaf-dependency-ledger.md) - Per-version record of each pinned leaf library, what each version changed for gvt-dev, and the checks to run before the next bump.
* [Skill Frontmatter Rules](skill-frontmatter-rules.md) - The two rules a skill or agent description must meet, the 1536-char listing cap and no unquoted colon-space, and why breaking either fails silently.
* [Running the Audit on Windows](running-the-audit-on-windows.md) - Why the audit and commands.validate must run under Bash rather than PowerShell on Windows, and how to recognise the false grep-not-found failure.
