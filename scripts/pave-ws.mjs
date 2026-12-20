#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const COMMANDS = {
  setup: './setup.mjs',
  'wt-new': './wt-new.mjs',
  'wt-done': './wt-done.mjs',
  'wt-list': './wt-list.mjs',
  'sync-rules': './sync-rules.mjs',
  adapt: './adapt.mjs',
  'boundary-scan': './boundary-scan.mjs',
  'neutral-check': './neutral-check.mjs',
  'skills-index': './skills-index.mjs'
};

function usage() {
  console.log(`Usage: pave-ws <command> [options]

Commands:
  setup          Initialize/repair PAVE workspace layout, shims, hooks, AGENTS.md, and adapters
  wt-new         Claim a task and create (or resume/handoff) a worktree
  wt-done        Clean up a merged/clean worktree, release its claim, and fast-forward main
  wt-list        List active worktrees across all workspace repos
  sync-rules     Sync shared rules block and tools/pave/ scanner copies (--check for drift)
  adapt          Generate, check, install, or refresh tool adapters
  boundary-scan  Scan clean-side files, commits, pre-push refs, or text against the denylist
  neutral-check  Verify core files contain no tool-specific names or syntax
  skills-index   Lint skill frontmatter, check local name collisions, and update README index`);
}

async function run() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '-h' || cmd === '--help') {
    usage();
    process.exit(0);
  }
  const target = COMMANDS[cmd];
  if (!target) {
    console.error(`pave-ws: unknown command '${cmd}'`);
    usage();
    process.exit(2);
  }
  const mod = await import(target);
  const code = await mod.main(rest);
  process.exit(typeof code === 'number' ? code : 0);
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirect) {
  run().catch((err) => {
    console.error(`pave-ws: ${err.message}`);
    process.exit(1);
  });
}
