// Windows session context — SessionStart entry point.
//
// Wired in hooks.json as the plugin's SessionStart hook. On any platform
// other than win32 it prints nothing and exits 0, so the session gets no
// added context. On Windows it prints a SessionStart JSON payload whose
// additionalContext holds a few one-line rules and the path of the full
// page, docs/claude-code-on-windows.md under the plugin root.
//
// The context is added to every session on Windows, so keep it short.
// The full lessons belong in the page, not here.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PAGE = 'claude-code-on-windows.md';

// The rules that fail quietly come first.
export const RULES = [
  'Never run `python3`: it is the Microsoft Store stub, which exits 0 doing nothing or hangs. Use `py` (check `py --version`), `node`, or the Write and Edit tools.',
  '`set -e` does nothing in the Bash tool, and errexit is ignored on the left of `||` or `&&`. Chain steps with `&&`.',
  'A heredoc, a single-quoted `node -e` and a `--jq` filter lose one level of backslashes. Write a file that holds backslashes with the Write tool.',
  'Write and Edit turn a backslash-u escape into the character it names. Build such characters at run time, for example with `String.fromCharCode`.',
  'Bash command-substitutes every unescaped backtick inside `node -e "..."`, also inside JS quotes. Put the script in a `.mjs` file.',
  "`String.replace` with a string replacement expands `$'`, `$&` and `$1`. Pass a function as the replacement.",
  'A bare tool name can run another binary: `convert` is the disk converter, `bash` started from a native program is WSL, `tar` can be bsdtar. Resolve the full path.',
  'Write files that a tool parses (checksums, configs) with LF line ends, not CRLF.',
  'Headless `claude -p` denies writes under an 8.3 short path (`~1`). Expand temp paths with `realpathSync.native`.',
  'Git Bash rewrites a `rev:.path` argument such as `HEAD:.github/x` into a Windows path list. Prefix the command with `MSYS_NO_PATHCONV=1`.',
  'Do not mix Bash and PowerShell syntax between the Bash tool and the PowerShell tool.',
];

// Returns the context text for the platform, or null when there is none.
export function buildContext({ platform, pluginRoot }) {
  if (platform !== 'win32') return null;
  const page = path.join(pluginRoot, 'docs', PAGE);
  return [
    'gvt-dev: this session runs Claude Code natively on Windows. Many traps here exit 0 with a wrong result, so after a scripted edit, grep the changed text before you trust it.',
    ...RULES.map((r) => `- ${r}`),
    `Read the full page before you script an edit, a git command or a tool call that these rules touch: ${page}`,
  ].join('\n');
}

function defaultPluginRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

// Writes the SessionStart payload on Windows. Never blocks: any failure exits 0.
export function run({
  platform = process.platform,
  pluginRoot = process.env.CLAUDE_PLUGIN_ROOT || defaultPluginRoot(),
  write = (s) => process.stdout.write(s),
} = {}) {
  try {
    const context = buildContext({ platform, pluginRoot });
    if (context === null) return 0;
    write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } }));
  } catch {
    // A context hook must never stop a session.
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = run();
}
