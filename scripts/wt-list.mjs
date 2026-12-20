#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePaveHome, loadWorkspaceManifest, readJson, runGit, runCmd } from './lib/common.mjs';

function usage() {
  console.log(`Usage: pave-ws wt-list [options]
  --pave-home <dir>  Override PAVE_HOME
  --no-gh            Skip GitHub PR state lookup
  --json             Output JSON array`);
}

function readTaskStage(wtPath) {
  const taskFile = path.join(wtPath, '.pave', 'task.md');
  if (!fs.existsSync(taskFile)) return '-';
  const text = fs.readFileSync(taskFile, 'utf8').replace(/\r\n/g, '\n');
  const checked = [...text.matchAll(/^- \[x\] (\S+)$/gm)].map((m) => m[1]);
  if (checked.includes('ready')) return 'ready';
  return checked.length > 0 ? checked[checked.length - 1] : 'init';
}

function loadLocksMap(paveHome) {
  const locksDir = path.join(paveHome, '.locks');
  const byWorktree = new Map();
  const byBranch = new Map();
  if (!fs.existsSync(locksDir)) return { byWorktree, byBranch };
  for (const file of fs.readdirSync(locksDir)) {
    if (!file.endsWith('.lock')) continue;
    try {
      const data = readJson(path.join(locksDir, file));
      if (data.worktree) byWorktree.set(path.resolve(data.worktree).toLowerCase(), data);
      if (data.repo && data.branch) byBranch.set(`${data.repo}:${data.branch}`, data);
    } catch {
      // Ignore malformed lock
    }
  }
  return { byWorktree, byBranch };
}

function fetchOpenPrsByBranch(githubRepo) {
  const map = new Map();
  if (!githubRepo) return map;
  const res = runCmd('gh', [
    'pr', 'list',
    '--repo', githubRepo,
    '--state', 'all',
    '--limit', '50',
    '--json', 'number,headRefName,state,isDraft'
  ]);
  if (!res.ok) return map;
  try {
    for (const pr of JSON.parse(res.stdout)) {
      if (!map.has(pr.headRefName)) {
        const label = pr.state === 'OPEN' && pr.isDraft ? `draft #${pr.number}` : `${pr.state.toLowerCase()} #${pr.number}`;
        map.set(pr.headRefName, label);
      }
    }
  } catch {
    // Ignore parse error
  }
  return map;
}

export async function main(argv = process.argv.slice(2)) {
  let paveHome = resolvePaveHome();
  let noGh = false;
  let asJson = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      usage();
      return 0;
    } else if (arg === '--pave-home') {
      paveHome = path.resolve(argv[++i]);
    } else if (arg === '--no-gh') {
      noGh = true;
    } else if (arg === '--json') {
      asJson = true;
    } else {
      console.error(`wt-list: unknown option: ${arg}`);
      return 2;
    }
  }

  const manifest = loadWorkspaceManifest(paveHome);
  const { byWorktree, byBranch } = loadLocksMap(paveHome);
  const rows = [];

  for (const repo of manifest.repos || []) {
    const wtRoot = path.join(paveHome, repo.folder, 'wt');
    if (!fs.existsSync(wtRoot)) continue;
    const dirs = fs.readdirSync(wtRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
    if (dirs.length === 0) continue;

    const prMap = noGh ? new Map() : fetchOpenPrsByBranch(repo.github);

    for (const d of dirs) {
      const wtPath = path.join(wtRoot, d.name);
      const brRes = runGit(['symbolic-ref', '--short', 'HEAD'], wtPath);
      const branch = brRes.ok ? brRes.stdout.trim() : '(detached)';
      const stRes = runGit(['status', '--porcelain'], wtPath);
      const dirty = stRes.ok ? (stRes.stdout.trim().length > 0 ? 'dirty' : 'clean') : 'unknown';
      const lock = byWorktree.get(path.resolve(wtPath).toLowerCase()) || byBranch.get(`${repo.id}:${branch}`);
      const claim = lock ? lock.claimant : '-';
      const stage = readTaskStage(wtPath);
      const pr = prMap.get(branch) || '-';
      rows.push({ repo: repo.id, name: d.name, branch, dirty, claim, stage, pr, path: wtPath });
    }
  }

  if (asJson) {
    console.log(JSON.stringify(rows, null, 2));
    return 0;
  }

  if (rows.length === 0) {
    console.log('No active worktrees.');
    return 0;
  }

  const headers = ['REPO', 'WORKTREE', 'BRANCH', 'STATE', 'CLAIM', 'STAGE', 'PR'];
  const table = [headers, ...rows.map((r) => [r.repo, r.name, r.branch, r.dirty, r.claim, r.stage, r.pr])];
  const widths = headers.map((_, col) => Math.max(...table.map((row) => row[col].length)));
  for (const row of table) {
    console.log(row.map((val, col) => val.padEnd(widths[col])).join('  ').trimEnd());
  }
  return 0;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirect) {
  main().then((c) => process.exit(c));
}
