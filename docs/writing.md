# Writing documents for agents

Apply these rules to every `AGENTS.md`, shared rule, skill, template, and tracker document in PAVE.

## Rules

- **Front-load every trigger.** Put the trigger in the first clause of every pointer and skill `description`. Use one trigger per case. For user-only skills, start `description` with `Only when the user asks for it by name:` and set `metadata.invocation: user`.
- **End every step on a checkable done-when.** State the command, file state, or exit status that proves the step finished.
- **Keep a single source of truth.** Put a rule once in `rules/shared.md` or a repo's `AGENTS.md`, and regenerate every cache (`AGENTS.md` shared blocks, `tools/pave/`, adapter copies, `README.md`). Never restate a rule in an adapter or skill.
- **Repeat leading words as words, not definitions.** Use *core*, *adapter*, *lane*, *wall*, *hold list*, and *handoff* consistently without re-defining them in every document.
- **State the behaviour you want.** Write direct, imperative rules and commands (`pave-ws ...`, `git ...`, `gh ...`) instead of warnings about what not to think.
- **Leave out what the environment already says.** Omit directory trees that `ls` shows, obvious git basics, and defaults every agent already follows.
- **Stay tool-neutral in the core.** Never name an agent tool, vendor, or tool-specific syntax inside `rules/`, `skills/`, `workspace/`, `templates/`, any repo's `AGENTS.md`, or `agent-skills/`. Verify with `pave-ws neutral-check`.
- **Give the reason for a priority as who it helps.** Name the problem, the people or documents it affects, and how that was measured. Rank work by whether it makes PAVE quicker, more correct, more consistent across systems, or easier to maintain together, and leave the project's popularity out of plans, issues, PRs, and handoffs.
- **Stay within size caps.** Keep every `AGENTS.md` under 20 KB (`20,480` bytes) and every `SKILL.md` concise (offload bulky tables to `references/`).

- **Use UTF-8 without BOM and LF line endings.** Byte-order marks break JSON and YAML frontmatter parsers across platforms.

## Done when

- `pave-ws neutral-check`, `pave-ws skills-index --check`, and `pave-ws boundary-scan --tree` all exit `0`.
