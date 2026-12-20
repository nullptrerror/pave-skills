# pave-skills

Shared core rules, Agent Skills, workspace scripts (`pave-ws`), templates, and per-tool adapters for PAVE.

## Clean-side skills

<!-- BEGIN skills index -->

| Skill | Scope | Invocation | Description |
| --- | --- | --- | --- |
| [`boundary-check`](skills/boundary-check/SKILL.md) | shared | model | Use before pushing to any clean-side repo or sending any text to GitHub (issues, comments, PR titles, PR bodies) to verify zero denylisted terms cross the wall. |
| [`land`](skills/land/SKILL.md) | shared | model | Use when a worktree change is ready to commit, boundary-check, push, open or update a PR, wait for green CI, and squash-merge. |
| [`orchestrate`](skills/orchestrate/SKILL.md) | shared | user | Only when the user asks for it by name: Run the PAVE orchestrator loop from PAVE_HOME to claim issues, launch worktree workers, watch PRs, clean up merged worktrees, and refresh adapters. |
| [`sync-rules`](skills/sync-rules/SKILL.md) | shared | user | Only when the user asks for it by name: Regenerate shared rules blocks, tools/pave/ scanner copies, and adapter outputs across every PAVE repo via one PR per repo. |
| [`workspace-setup`](skills/workspace-setup/SKILL.md) | shared | user | Only when the user asks for it by name: Initialize or repair a PAVE workspace on this machine (clones, env vars, shims, hooks, workspace AGENTS.md, and adapters). |
| [`worktree`](skills/worktree/SKILL.md) | shared | model | Use at the start of any task that modifies files to create, inspect, hand off, or clean up PAVE git worktrees via pave-ws. |

<!-- END skills index -->

## Quick links

- Shared rules source: [rules/shared.md](rules/shared.md)
- Writing guide: [docs/writing.md](docs/writing.md)
- Tool discovery matrix: [docs/agent-matrix.md](docs/agent-matrix.md)
- Workspace CLI entrypoint: [scripts/pave-ws.mjs](scripts/pave-ws.mjs)

## Licence

Copyright 2026 Matias Miranda Noriega (NullPtrError). Licensed under the [MIT License](LICENSE).
