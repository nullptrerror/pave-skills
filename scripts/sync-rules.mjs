#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  skillsRepoRoot,
  normalizeLf,
  sha12,
  syncFilesMap
} from './lib/common.mjs';

const MAX_AGENTS_MD_BYTES = 20 * 1024;
const BEGIN_RE = /^<!-- BEGIN shared rules: .* -->$/m;
const END_MARKER = '<!-- END shared rules -->';

function usage() {
  console.log(`Usage: pave-ws sync-rules [options]
  --repo <dir>         Target repository directory (default: .)
  --skills-root <dir>  Override pave-skills source directory
  --side <clean|lab>   Override repository side (default: auto-detect)
  --check              Exit non-zero if AGENTS.md or tools/pave/ has drifted`);
}

function detectSide(repoDir) {
  if (fs.existsSync(path.join(repoDir, 'workspace', 'fragment.json'))) {
    try {
      const frag = JSON.parse(fs.readFileSync(path.join(repoDir, 'workspace', 'fragment.json'), 'utf8'));
      const first = (frag.repos || [])[0];
      if (first && first.side) return first.side;
    } catch {
      // Fall through
    }
  }
  return 'clean';
}

function buildSharedBlock(sharedMdRaw) {
  const body = normalizeLf(sharedMdRaw).trim() + '\n';
  const hash = sha12(body);
  return `<!-- BEGIN shared rules: pave-skills@${hash} -->\n\n${body}\n${END_MARKER}`;
}

function spliceSharedBlock(existingAgents, sharedBlock) {
  const norm = normalizeLf(existingAgents);
  const beginMatch = norm.match(BEGIN_RE);
  const endIdx = norm.indexOf(END_MARKER);
  if (beginMatch && endIdx !== -1) {
    const startIdx = norm.indexOf(beginMatch[0]);
    const afterEnd = endIdx + END_MARKER.length;
    const before = norm.slice(0, startIdx);
    const after = norm.slice(afterEnd);
    return `${before}${sharedBlock}${after}`;
  }
  return `${sharedBlock}\n\n${norm.replace(/^\n+/, '')}`;
}

export async function main(argv = process.argv.slice(2)) {
  let repoDir = '.';
  let skillsRoot = null;
  let sideOverride = null;
  let check = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      usage();
      return 0;
    } else if (arg === '--repo') {
      repoDir = argv[++i];
    } else if (arg === '--skills-root') {
      skillsRoot = path.resolve(argv[++i]);
    } else if (arg === '--side') {
      sideOverride = argv[++i];
    } else if (arg === '--check') {
      check = true;
    } else if (!arg.startsWith('-')) {
      repoDir = arg;
    } else {
      console.error(`sync-rules: unknown option: ${arg}`);
      return 2;
    }
  }

  const absRepo = path.resolve(repoDir);
  // If syncing inside a pave-skills worktree itself, prefer its own rules/shared.md!
  const effectiveSkillsRoot =
    skillsRoot ||
    (fs.existsSync(path.join(absRepo, 'rules', 'shared.md')) ? absRepo : skillsRepoRoot());

  const sharedPath = path.join(effectiveSkillsRoot, 'rules', 'shared.md');
  if (!fs.existsSync(sharedPath)) {
    console.error(`sync-rules: missing ${sharedPath}`);
    return 1;
  }

  const agentsPath = path.join(absRepo, 'AGENTS.md');
  if (!fs.existsSync(agentsPath)) {
    console.error(`sync-rules: missing ${agentsPath}`);
    return 1;
  }

  const sharedBlock = buildSharedBlock(fs.readFileSync(sharedPath, 'utf8'));
  const nextAgents = spliceSharedBlock(fs.readFileSync(agentsPath, 'utf8'), sharedBlock);
  const byteLen = Buffer.byteLength(nextAgents, 'utf8');
  if (byteLen > MAX_AGENTS_MD_BYTES) {
    console.error(`sync-rules: ${agentsPath} would be ${byteLen} bytes (cap: ${MAX_AGENTS_MD_BYTES} bytes)`);
    return 1;
  }

  const expected = new Map();
  expected.set('AGENTS.md', nextAgents);

  const side = sideOverride || detectSide(absRepo);
  const managedSubdirs = [];
  if (side === 'clean') {
    managedSubdirs.push('tools/pave');
    const copies = [
      ['tools/pave/boundary-scan.mjs', path.join(effectiveSkillsRoot, 'scripts', 'boundary-scan.mjs')],
      ['tools/pave/neutral-check.mjs', path.join(effectiveSkillsRoot, 'scripts', 'neutral-check.mjs')],
      ['tools/pave/tool-terms.txt', path.join(effectiveSkillsRoot, 'lint', 'tool-terms.txt')]
    ];
    for (const [rel, src] of copies) {
      if (!fs.existsSync(src)) {
        console.error(`sync-rules: missing scanner source ${src}`);
        return 1;
      }
      expected.set(rel, fs.readFileSync(src, 'utf8'));
    }
  }

  const diffs = syncFilesMap(absRepo, expected, { check, managedSubdirs });
  if (check) {
    if (diffs.length > 0) {
      for (const d of diffs) console.error(`sync-rules: ${d}`);
      return 1;
    }
    return 0;
  }

  for (const d of diffs) console.log(`sync-rules: ${d}`);
  return 0;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirect) {
  main().then((c) => process.exit(c));
}
