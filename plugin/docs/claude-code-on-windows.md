# Claude Code on Windows

This page lists traps of running Claude Code natively on Windows. It covers the Bash tool, which runs Git Bash, and the PowerShell tool. It does not cover WSL.

Many of these traps fail quietly: the command exits 0 and the file or the state is wrong. After a scripted edit, verify that the edit landed. Grep the changed text, or read `git diff`. Do not trust the exit status alone.

On Windows, the `gvt-dev` plugin's `SessionStart` hook, `hooks/windows-session-context.mjs`, adds a short form of this page to each session: about ten one-line rules and the path of this page. On other platforms the hook adds nothing.

## The two shells

Two shells are available. Do not mix their syntax.

- The **Bash tool** runs POSIX bash. Use `$VAR`, `2>/dev/null`, heredocs and POSIX commands.
- The **PowerShell tool** runs PowerShell 7. Use `$env:NAME`, `$null` and `2>$null`, `@'...'@` here-strings, `if (...)` and Verb-Noun cmdlets.

A PowerShell here-string sent to the Bash tool leaks literal `@` lines. A heredoc sent to the PowerShell tool is a parse error.

For multi-line text such as a commit message or a pull request body, write the text to a file with the Write tool. Then pass the file with `-F` or `--body-file`.

## `python3` is the Microsoft Store stub

Windows ships an App Execution Alias named `python3`. It is not Python. It prints `Python was not found; run without arguments to install from the Microsoft Store...` to stdout. It fails in two ways:

- It can exit 0. A `python3 - <<'PY' ... PY` heredoc then does nothing, and the next command in an `&&` chain reports on unchanged state.
- It can hang when input is piped. The call then uses the whole tool timeout and prints nothing.

A `||` fallback does not help. Because the stub exits 0, `python3 ... || node ...` never runs `node`, and the guard gives false confidence.

Never type `python3`. Use `py`, the official Windows launcher, after you check that `py --version` prints a version. Or use `node`, or the Write and Edit tools.

## Resolve external tools explicitly

A bare program name can run a different binary from the one `which` reports. `CreateProcess` searches `System32` before it walks `PATH`. For example, in Python:

```
shutil.which('tar')      -> Git's usr\bin\tar.exe      -> GNU tar
subprocess.run(['tar'])  -> C:\Windows\System32\tar.exe -> bsdtar
```

The two disagree on flags. GNU tar needs `--force-local` to stop reading the `C:` of an absolute path as a remote host. bsdtar rejects that flag and exits 1.

- Resolve a tool with `shutil.which`, or use an absolute path. Pass that path, not the bare name.
- When you are not sure a flag is supported, probe it once: run the tool with the flag and `--version`, and keep the flag only on exit 0.
- Pass POSIX paths (forward slashes) to MSYS tools such as GNU tar. A backslash path can report `Cannot open: No such file or directory` for a file that exists.
- `npm` is `npm.cmd`. `CreateProcess` does not apply `PATHEXT`, so a bare `['npm', ...]` raises `FileNotFoundError`. Resolve it first.
- `convert` resolves to `C:\Windows\System32\convert.exe`, the FAT-to-NTFS disk converter. It is not an image tool. Never call a bare `convert` for images. Use the image tool you resolved by its full path, such as `ffmpeg`.
- From Git Bash, `bash` is Git Bash. A native Windows program that starts `bash` (`cmd /c`, node's `spawnSync('bash', ...)`, a CLI wrapper such as `op run -- bash`) finds `C:\Windows\System32\bash.exe` first, which is WSL. WSL cannot see `C:/...` paths, so it reports that the script does not exist. Give the full path to Git's bash, such as `"C:/Program Files/Git/bin/bash.exe"`.
- In the PowerShell tool, which `bash` runs depends on that tool's `PATH`. It can be WSL. Under WSL, git cannot follow a worktree's `.git` file, and a repository script can then report a clean result with exit 0. Run repository scripts from the Bash tool.

## Force LF in generated files

Python's `Path.write_text` turns `\n` into `\r\n` on Windows. In a checksum file this is fatal: `sha256sum -c` reads the carriage return as part of the file name and cannot verify the file. Write any file that a tool parses with an explicit `newline="\n"`.

Reading has the reverse trap. With `core.autocrlf=true`, the default of Git for Windows, git checks text files out with CRLF line ends. Code that reads a source file and splits it on `'\n'` keeps a `\r` at the end of each line, and a regex that expects `\n` between two lines does not match. A test that parses source text then fails on Windows and passes on Linux CI. Normalize after the read: `readFileSync(f, 'utf8').replace(/\r\n/g, '\n')`, or split on `/\r?\n/`.

## Shell layers eat one level of backslashes

A heredoc sent through the Bash tool loses one level of backslash escaping. Quoting the delimiter does not prevent it: `<<'EOF'` behaves like `<<EOF`. This is not POSIX behavior.

| Written in the heredoc | Lands in the file |
|---|---|
| `\n` | `\n` |
| `\\n` | `\n` |
| `\\\\n` | `\\n` |

It fails quietly. A generated JS file written with `'[\\s\\S]'` gets `'[\s\S]'`, which JavaScript reads as the valid regex `[sS]`. Nothing reports an error, and the regex stops matching what you meant.

The same loss happens in two more places:

- A single-quoted `node -e '...'` argument. A `p.replace(/\\/g, "/")` reaches node as `p.replace(/\/g, "/")`.
- A single-quoted `gh ... --jq '...'` filter. `scan("- \\[ \\] ")` reaches jq as `scan("- \[ \] ")`. jq rejects an unknown escape such as `\[`, so that case fails loudly. A `\\n` or `\\b` would become a valid escape and fail quietly. That last case is inferred from jq's escape rules, not measured.

Remedies, in order of preference:

1. Use the Write tool for a file that holds backslashes. It keeps them byte for byte, except for Unicode escapes (next section).
2. Avoid backslash escapes in generated code: `[^]` in place of `[\\s\\S]`, `String.fromCharCode(92)` for a backslash, `p.split(path.sep).join("/")` for a path, `split("- [ ] ")` in a jq filter.
3. As a last resort, double every escape in the heredoc. It works, but the next edit can silently break it.

Knowing this rule does not stop it. The usual trigger is a script whose job is to write code that holds escapes: two escape layers deep. Write that script with the Write tool, or make the edit with the Edit tool and skip the script.

## Write and Edit decode Unicode escapes

The Write and Edit tools keep most backslash sequences as typed. They turn a Unicode escape (a backslash, the letter `u`, and four hex digits) into the character it names. This section spells those escapes out in words, because the tool would decode them.

| Typed in the tool call | Lands in the file |
|---|---|
| `\n` | `\n`, as typed |
| `\x41` | `\x41`, as typed |
| backslash-u escape of U+FEFF | the bytes `EF BB BF`: a literal, invisible BOM |
| backslash-u escape of U+00E9 | the bytes `C3 A9`: a literal `é` |
| two backslashes, then `uFEFF` | both backslashes and `uFEFF`, as typed |
| backslash-u with four non-hex characters | as typed |

It fails quietly. A literal BOM inside a JS string is equal at run time, so no test notices, and it is invisible in review. A backslash-u escape of zero puts a NUL byte in the source.

- Build the character at run time: `String.fromCharCode(0xFEFF)`, or `text.charCodeAt(0) === 0xfeff`.
- Or write the file, then patch the escape in with a script that uses `String.fromCharCode(92)` for the backslash.
- Check the bytes afterwards. `LC_ALL=C grep -c -P '\xEF\xBB\xBF' <file>` counts lines with a BOM. Plain `cat` shows nothing wrong.

An Edit of a line that already holds escape text fails too. Edit decodes the escapes in `old_string`, finds no match, and reports `String to replace not found`. Anchor `old_string` on the lines around that line and leave the line out of both strings.

## Backticks inside `node -e "..."`

Bash reads a double-quoted `node -e "..."` first. It command-substitutes every unescaped backtick in it, also one inside a JS single-quoted string or template literal. The script still runs, prints its own success line and exits 0:

```
bash: someSymbol\: No such file or directory   <- stderr, easy to miss
script says: OK
exit 0
f.txt contains: "item:  done"                   <- the symbol is gone
```

A lone escaped backtick inside double quotes works. The break needs a literal backtick inside the string, which is what Markdown and code-bearing prose need. If the backticked text is a command, bash runs it.

Remedy: never put the content inline. Write the fragment with the Write tool. Then run a `.mjs` script file that reads the target and the fragment and splices them. A script file removes the argv layer, and the Write tool removes the heredoc layer.

## `String.replace` expands `$` patterns

When the replacement passed to `String.prototype.replace` is a string, JavaScript substitutes `$'` (the text after the match), `` $` `` (the text before it), `$&` (the match) and `$1`. A grep pattern such as `'^rc=0$'` contains `$'`, so splicing shell text into a document with `doc.replace(marker, blocks)` inserts the rest of the document. There is no error.

Pass a function, `doc.replace(marker, () => blocks)`, or use `doc.split(marker).join(blocks)`. Then compare the spliced text with its source byte for byte.

## `set -e` does nothing in the Bash tool

The Bash tool's shell ignores errexit. Its flags are `hBc`, with no `e`. Each line below should stop at `false`:

| Construct | Stops at `false`? |
|---|---|
| `( set -e; false; echo ran )` | no: prints `ran`, exit 0 |
| `( set -e; false; echo ran ) && echo chained` | no: prints both |
| `bash -c 'set -e; false; echo ran'` | yes: exit 1 |

Even in `bash -c` or a script file, errexit works only at the top level. Bash ignores `set -e` inside a command whose status is tested: the left side of `||` or `&&`, an `if` or `while` condition, or a `!` pipeline.

| Construct, under `bash -c` | Stops at `false`? |
|---|---|
| `set -e; false; echo ran` | yes: exit 1 |
| `( set -e; false; echo ran ) \|\| echo caught` | no: prints `ran` |
| `f(){ set -e; false; echo ran; }; f \|\| echo caught` | no: prints `ran` |

So a per-item wrapper such as `( set -e; ... ) || echo FAILED` continues after a failed step, and can stamp an item as done when it is not.

- When a sequence must stop on the first failure, chain every step with `&&`. Inside a per-item function, chain the steps with `&&` and let the caller test the function: `do_item || echo FAILED`.
- Do not send a batch of tracker writes to `/dev/null`. Keep stderr visible.
- After a batch of writes, read the state back from the tracker and compare it with what you intended. The loop's own success line is not evidence.

## Git Bash cannot send SIGINT to `node.exe`

`timeout -s INT 30 node script.mjs` does not interrupt a native Node process from the Bash tool. The script runs to the end, and `timeout` reports exit 124. A Ctrl-C cleanup handler never runs, but the run looks like a cleanup test.

To test cleanup on a failure path, inject a failure at the point you care about. For example, `npm_config_offline=true` with an empty `npm_config_cache` makes `npm ci` fail. Report the signal path as untested.

## Headless `claude -p` and 8.3 short paths

`os.tmpdir()` and `$TMP` can return the 8.3 short form of the user folder, such as `C:\Users\LONGNA~1\AppData\Local\Temp`. Claude Code's permission layer asks for approval before a write under a `~1` short path. A headless `claude -p` session cannot show the prompt, so it denies the write. The model then stops and explains in its result text. Nothing fails loudly, so a harness that grades the resulting tree sees only "no file written".

Build throwaway folders for headless runs under `realpathSync.native(os.tmpdir())`, which expands the short form. Read the result text of a failed run before you blame the thing under test.

## TypeScript probes in a scratch folder

- **Name the probe `.mts`.** A scratch folder has no `package.json`, so `tsx` treats a `.ts` file as CommonJS and rejects top-level `await`. The `.mts` extension forces ESM.
- **Run the local binary, not `npx`.** `./node_modules/.bin/tsx probe.mts` took 1.5 s where `npx tsx probe.mts` took 40 s on one machine. A cold `npx` once used the whole 2-minute tool timeout and printed nothing, which looks like a broken probe.
- **Import by `file:///` URL.** Node's ESM loader reads a drive letter as a URL scheme, so `import ... from "C:/x/src/f.ts"` fails with `ERR_UNSUPPORTED_ESM_URL_SCHEME`. Write `"file:///C:/x/src/f.ts"`.
- **Take a script's own path from `fileURLToPath`.** `new URL(import.meta.url).pathname` keeps the URL encoding, so the `~` of a short path comes back as `%7E` and the file is not found. Use `path.dirname(fileURLToPath(import.meta.url))` from `node:url`.

## `node --test <dir>` loads the folder as a module

`node --test test/` does not find the tests in the folder. Node loads the folder as one entry file and reports one anonymous failure, `test at test:1:1`, which looks like a broken suite. Name the files, pass a quoted glob such as `'test/*.test.mjs'`, or run a bare `node --test`.

## Git Bash rewrites a `rev:.path` argument

MSYS converts an argument that looks like a POSIX path list. A `git show` blob spec whose path starts with a dot has that shape:

```
git show origin/main:.github/workflows/ci.yml
fatal: ambiguous argument 'origin\main;.github\workflows\ci.yml': unknown revision ...
```

The tell is a `;` that you did not type. A path without a leading dot passes unchanged, so the failure looks intermittent. Prefix the command with `MSYS_NO_PATHCONV=1`. When this conversion feeds a pipe into a hash or a count, it fails quietly: the hash is the hash of empty input.

## `git rev-parse --short` takes one revision

`git rev-parse --short=8 origin/main HEAD` fails with `fatal: Needed a single revision`, because `--short` implies `--verify`. The message reads like a missing ref. Run one `rev-parse --short` for each revision.

## Junctions: make them in PowerShell, remove them before the worktree

A throwaway worktree has no `node_modules`. A directory junction to the main checkout's `node_modules` fixes that.

Git Bash mangles `mklink`: `cmd //c mklink /J "<link>" "<target>"` prints `Invalid switch` and creates nothing. Make the junction in the PowerShell tool:

```powershell
New-Item -ItemType Junction -Path "<worktree>\node_modules" -Target "<main checkout>\node_modules"
```

Remove the junction before you remove the worktree. `git worktree remove --force` deletes untracked files recursively, and a recursive delete that follows a junction can empty its target. This is a hazard, not a measured result. Remove the link itself in the PowerShell tool:

```powershell
$link = "<worktree>\node_modules"
if ((Get-Item $link -Force).LinkType -eq "Junction") { [System.IO.Directory]::Delete($link, $false) }
Test-Path "<main checkout>\node_modules\<some-package>\package.json"   # must be True
Test-Path $link                                                        # must be False
```

The `LinkType` check never deletes a real folder, and the non-recursive `Delete` removes only the link. Then run `git worktree remove --force <worktree>`.

## Worktree-isolated sessions: one plain git command per Bash call

A session isolated in a worktree runs a guard that refuses a Bash command it cannot prove stays inside the worktree. The refusal says that the command `names git in a form too complex to verify`, or runs `inside a construct too complex to verify`. Nothing runs, and each refusal costs a retry.

Forms that were refused:

- a git command chained with other commands: `git add ... && git commit ...`, or a `git status` at the end of a non-git chain;
- a `$VAR` in a git argument: `git commit -F "$CLAUDE_JOB_DIR/..."`;
- a redirect plus a chained command: `git commit -F <file> > log 2>&1; echo rc=$?`;
- any `git -c <key>=<value>`, read as injected configuration;
- `cd <folder> && git ...`, also in a scratch clone outside the worktree;
- git that targets the main checkout, even a read such as `git -C <main checkout> rev-parse HEAD`;
- a `for` loop around `gh api`, or around `node -e` with a loop variable in the script;
- text that holds the word git or a `.github` path, together with `$?` or a chain: a `git/` path in a `gh api` URL, a `grep -E` pattern, or a quoted argument;
- a `$VAR` set earlier in the same call, as an operand of any command;
- jq string interpolation, `\(...)`, or a filter with pipes, inside a chain;
- a heredoc followed by other commands in one call;
- a full path to an interpreter, read as a command name computed at run time.

Forms that passed:

- one git command per call, and each read-back in its own call;
- literal absolute paths in place of `$VAR`;
- `git -C <scratch clone> <command>`, one command per call;
- `git clone <url> <literal absolute path>`;
- a `.sh` script written with the Write tool and run as `bash <literal path>`;
- a `.mjs` script written with the Write tool for loops and `gh` calls;
- the same commands in the PowerShell tool, with `"rc=$LASTEXITCODE"` for the exit status;
- the Grep tool, to search a saved output file;
- a `git push` with `run_in_background`;
- parallel independent calls in one message.

These forms were observed on particular Claude Code versions, and later versions have changed some of them. Recheck the list after a Claude Code upgrade.

Write scratch files (commit message files, check scripts, probes) outside the worktree, for example under the job's temporary folder. A file inside the worktree is untracked, so a later `git add` or `git status` picks it up.

## Git: options before `--`, and the executable bit

Everything after `--` is a pathspec, so an option written after it becomes a file name:

```bash
git commit -- src/a.ts src/b.ts -F msg.txt     # wrong
error: pathspec '-F' did not match any file(s) known to git

git commit -F msg.txt -- src/a.ts src/b.ts     # right
```

The tell is that the unmatched pathspec is a flag. Nothing is committed.

A path-scoped commit drops the executable bit. `git add --chmod=+x <file>` stages the file as `100755`. With `core.filemode false`, the Windows default, `git commit -- <file>` takes the mode from the working tree, which has no executable bit. The commit records `100644`, exits 0, and leaves the `+x` change staged. After a scoped commit of a file that must be executable, run `git ls-tree HEAD <file>`. If it reads `100644`, commit the mode change with no pathspec, once `git status --porcelain` shows it as the only staged change.

## PowerShell: no backslash-escaped quotes in a `--jq` filter

PowerShell 7 passes inner double quotes to a native program as they are. So `--jq '.state + \" \" + .mergedAt'` reaches jq with the backslashes, and jq fails with `unexpected token "\\"`. Inside a single-quoted PowerShell string, write plain double quotes: `--jq '.state + " " + .mergedAt'`.

## `gh` and the repository

- `gh issue` and `gh pr` find the repository from the current folder's git remote. Outside a repository, `gh issue view 106` fails with `not a git repository`. When it follows a `gh issue edit ... --repo X` that succeeded, the write has landed and only the read-back failed. Pass `--repo <owner>/<name>` to every call, or run `gh` from the repository.
- `gh issue view --comments` prints the comments and leaves out the issue body. For a moved issue, the first comment is the move note, which reads like a body. Read the body with `gh issue view <n> --repo <owner>/<name> --json title,body`.

## A failed SSH push: push over HTTPS

When a `git push` over SSH fails for a reason outside the session, such as an SSH agent that needs approval, push to the repository's HTTPS URL:

```bash
git push https://github.com/<owner>/<repo>.git <branch>
```

It authenticates through `gh`'s credential helper. Follow your project's rules first: some projects allow only SSH.

- Leave the `origin` URL as it is.
- Push under the local branch name, not `HEAD:refs/heads/<other>`. Tools that look for the branch by name then find it.
- A push to a URL does not move the local `origin/<branch>` ref. Verify the push with `gh api repos/<owner>/<repo>/branches/<branch> --jq .commit.sha`, and compare it with `git rev-parse HEAD`. Do not compare with `origin/<branch>`.
