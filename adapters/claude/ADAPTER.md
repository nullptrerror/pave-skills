# Claude Code adapter

Generates Claude Code configuration and skill copies from the PAVE core without restating any rules.

## Locations written

| Path | Shared? | Source | Notes |
| --- | --- | --- | --- |
| `<repo>/CLAUDE.md` & `PAVE_HOME/CLAUDE.md` | No (Claude-only) | `@AGENTS.md` + optional `own/claude-md-append.md` | Imports `AGENTS.md` (never a symlink) |
| `<repo>/.claude/settings.json` & `PAVE_HOME/.claude/settings.json` | No (Claude-only) | Marketplace `pave-skills` (`nullptrerror/pave-skills`) + `enabledPlugins` + `own/settings-extra.json` | Enables `pave@pave-skills` |
| `<repo>/.claude/skills/<name>/` | No (Claude-only) | `<repo>/agent-skills/` + `own/skill-overrides.json` | Committed copy; maps `metadata.invocation: user` to `disable-model-invocation: true` |
| `pave-skills/adapters/claude/plugin/` | No (Claude-only) | `pave-skills/skills/` + `own/skill-overrides.json` | Plugin `pave` (`version` omitted so updates track commits); skills invoke as `/pave:<skill>` |
| `pave-skills/.claude-plugin/marketplace.json` | Conservative shared (Claude primary; legacy desktop fallback in Codex, ignored by Codex CLI) | Core manifest metadata only (zero lane content) | Fixed-place marketplace catalog at `pave-skills` root |

Shared core rules live only in `AGENTS.md` (synced from `rules/shared.md`). No lane file lands in any shared location.

## Install and refresh (non-interactive)

```powershell
pave-ws adapt claude --install
pave-ws adapt claude --refresh
```

Under the hood (with `CLAUDE_CODE_PLUGIN_PREFER_HTTPS=1` so git uses `gh auth setup-git` credentials):

- **Install:** registers marketplace `nullptrerror/pave-skills` (`claude plugin marketplace add`) if absent, then runs `claude plugin install pave@pave-skills --scope project` in `PAVE_HOME` and each cloned repo's `main\`.
- **Refresh:** runs `claude plugin marketplace update pave-skills` and `claude plugin update pave@pave-skills --scope project` in `PAVE_HOME` and each cloned repo's `main\`.

## Headless worker command

Run with working directory set to the worktree and UTF-8 prompt piped on stdin:

```powershell
$OutputEncoding = [System.Text.Encoding]::UTF8
"Do the task in .pave/task.md." | & $claude -p `
  --permission-mode acceptEdits `
  --allowedTools "Bash(git *)" "PowerShell(git *)" "Bash(gh *)" "PowerShell(gh *)" "Bash(pave-ws *)" "PowerShell(pave-ws *)" "Bash(node *)" "PowerShell(node *)" "Bash(npm *)" "PowerShell(npm *)" "Bash(cargo *)" "PowerShell(cargo *)" `
  --add-dir "$env:PAVE_HOME"
```

## Discovery listing

- **Rules + auto-invocable skills:** `claude -p "/context" --no-session-persistence`
- **All skills (including `disable-model-invocation: true`) + plugins:** `claude -p "ok" --output-format stream-json --verbose --no-session-persistence --tools "Read" --effort low` (read the first `system/init` JSON line)

## Lane (`own/`)

Edit files under `adapters/claude/own/` freely for Claude-specific improvements:

- `claude-md-append.md` — appended to `CLAUDE.md` (for example, an `## Agent skills` block pointing to user-level `~/.claude/skills` when desired).
- `settings-extra.json` — merged into `.claude/settings.json` (hooks, permission rules).
- `skill-overrides.json` — per-skill frontmatter additions for Claude copies (e.g., `when_to_use`, `argument-hint`, `allowed-tools`).
