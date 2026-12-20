# Codex adapter

Wires Codex discovery and project configuration from the PAVE core without restating any rules.

## Locations written

| Path | Shared? | Source | Notes |
| --- | --- | --- | --- |
| `<repo>/.agents/skills/<name>/` & `PAVE_HOME/.agents/skills/<name>/` | **Shared** (Codex + Antigravity) | Core alone (`pave-ws adapt` core writer from `pave-skills/skills/` + `<repo>/agent-skills/`) | Never touched by `own/`; `agents/openai.yaml` (`allow_implicit_invocation: false`) generated strictly from `metadata.invocation: user` |
| `<repo>/.codex/config.toml` & `PAVE_HOME/.codex/config.toml` | No (Codex-only) | `own/project-config.toml` | Project-scoped Codex settings (loaded in trusted repos) |

`AGENTS.md` is read natively by Codex from the git root down to CWD (and in `PAVE_HOME` when started there). No instruction wrapper file is needed.

## Install and refresh (non-interactive)

```powershell
pave-ws adapt codex --install
pave-ws adapt codex --refresh
```

Both verify the local `codex.exe` binary and refresh `PAVE_HOME/.agents/skills/` and `PAVE_HOME/.codex/config.toml` idempotently.

## Headless worker command

Run with UTF-8 prompt piped on stdin (add `--skip-git-repo-check` when running in `PAVE_HOME` outside a git repo):

```powershell
$OutputEncoding = [System.Text.Encoding]::UTF8
"Do the task in .pave/task.md." | & $codex exec --cd "<worktree>" --sandbox workspace-write --ephemeral -
```

On Windows, `--sandbox workspace-write` allows editing the worktree and reading `PAVE_HOME` while blocking outbound sockets. Codex workers commit locally; the orchestrator then runs `land` on that worktree.

## Discovery listing

- **Rules + implicit skills (zero LLM tokens):** `codex debug prompt-input` (or `codex debug prompt-input --disable omit_skill_descriptions` to include descriptions)
- **Plugins:** `codex plugin list --json`

## Lane (`own/`)

Edit files under `adapters/codex/own/` freely for Codex-specific improvements:

- `project-config.toml` — synced to `.codex/config.toml` (Codex-only).
- `worker.json` — headless `codex exec` worker defaults (`sandbox`, `ephemeral`, optional extra flags).
