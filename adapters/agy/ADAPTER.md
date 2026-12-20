# Antigravity (`agy`) adapter

Wires Antigravity discovery, scoped headless worker permissions, and Antigravity-only lane outputs from the PAVE core without writing anything into `~/.gemini/config/`.

## Locations written

| Path | Shared? | Source | Notes |
| --- | --- | --- | --- |
| `<repo>/.agents/skills/<name>/` & `PAVE_HOME/.agents/skills/<name>/` | **Shared** (Antigravity + Codex) | Core alone (`pave-ws adapt` core writer from `pave-skills/skills/` + `<repo>/agent-skills/`) | Never touched by `own/`; Antigravity ignores `agents/openai.yaml` |
| `<repo>/.agents/rules/*.md` | No (Antigravity-only) | `own/rules/*.md` (optional, empty by default) | Never restates core rules; strictly navigation/tooling hints when used |
| `pave-skills/adapters/agy/own/worker-settings.json` | No (Antigravity-only) | Maintained in lane | Passed via `--settings` to headless workers; never uses `--dangerously-skip-permissions` |

`AGENTS.md` is read natively by `agy` from CWD up to the git root (and in `PAVE_HOME` when started there). No instruction wrapper is needed.

## Install and refresh (non-interactive)

```powershell
pave-ws adapt agy --install
pave-ws adapt agy --refresh
```

Both verify the local `agy.exe` binary and keep `~/.gemini/config/` untouched so PAVE never leaks into non-PAVE projects.

## Headless worker command

Run with working directory set to the worktree and UTF-8 prompt piped on stdin (omit `-p`, which ignores stdin):

```powershell
$OutputEncoding = [System.Text.Encoding]::UTF8
"Do the task in .pave/task.md." | & $agy `
  --settings "$env:PAVE_HOME\skills\main\adapters\agy\own\worker-settings.json" `
  --add-dir "$env:PAVE_HOME"
```

Windows shells require full-line `command(regex:...)` rules in `worker-settings.json`.

## Discovery listing

- **Skills (zero LLM tokens):** `agy -p "/skills"` (prints TSV `name<TAB>description` for every loaded skill)
- **Plugins:** `agy plugin list --json`
- **Workspace rules check:** pipe a no-tool prompt to `agy --model gemini-4-hydrogen-low --output-format json` asking for loaded workspace rule headers/markers

## Lane (`own/`)

Edit files under `adapters/agy/own/` freely for Antigravity-specific improvements:

- `worker-settings.json` — scoped permissions and mode for headless `agy` workers.
- `rules/*.md` — optional Antigravity-only navigation hints synced to `.agents/rules/` (must include valid YAML frontmatter with `trigger:`).
