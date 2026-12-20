#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolvePaveHome,
  loadWorkspaceManifest,
  findRepoEntry,
  readJson,
  runGit,
  runCmd
} from './lib/common.mjs';

function usage() {
  console.log(`Usage: pave-ws wt-done <repo> <name> [options]
  <repo>             Repo id, folder, or name (e.g. core, lens, skills)
  <name>             Worktree directory name under <repo>\\wt\\ (e.g. 12-font-embed or my-slug)
  --pave-home <dir>  Override PAVE_HOME
  --no-gh            Skip GitHub PR merge check (use local git checks only)`);
}

function isInsidePath(child, parent) {
  const normChild = path.resolve(child).toLowerCase();
  const normParent = path.resolve(parent).toLowerCase();
  return normChild === normParent || normChild.startsWith(normParent + path.sep);
}

function findMatchingLocks(locksDir, repoId, wtName, wtPath, branch) {
  if (!fs.existsSync(locksDir)) return [];
  const matches = [];
  const normWt = path.resolve(wtPath).toLowerCase();
  const issuePrefix = wtName.match(/^(\d+)-/)?.[1];

  for (const file of fs.readdirSync(locksDir)) {
    if (!file.endsWith('.lock')) continue;
    const full = path.join(locksDir, file);
    if (file === `${repoId}-${wtName}.lock` || (issuePrefix && file === `${repoId}-${issuePrefix}.lock`)) {
      matches.push(full);
      continue;
    }
    try {
      const data = readJson(full);
      if (
        (data.worktree && path.resolve(data.worktree).toLowerCase() === normWt) ||
        (branch && data.repo === repoId && data.branch === branch)
      ) {
        matches.push(full);
      }
    } catch {
      // Ignore malformed lock file
    }
  }
  return [...new Set(matches)];
}

function hasUnpushedWork(wtPath, mainDir, branch, repo, noGh) {
  const headRes = runGit(['rev-parse', 'HEAD'], wtPath);
  if (!headRes.ok) return false;
  const localHead = headRes.stdout.trim();

  // Check if remote origin exists
  const hasOrigin = runGit(['remote', 'get-url', 'origin'], mainDir).ok;
  if (hasOrigin) {
    runGit(['fetch', '--prune', 'origin'], mainDir);
  }

  // Condition 1: HEAD is already reachable from origin/main (or local main when no origin)
  const baseRef = hasOrigin && runGit(['rev-parse', '--verify', 'origin/main'], mainDir).ok ? 'origin/main' : 'main';
  const aheadBase = runGit(['rev-list', '--count', `${baseRef}..${localHead}`], mainDir);
  if (aheadBase.ok && Number.parseInt(aheadBase.stdout.trim(), 10) === 0) {
    return false;
  }

  // Condition 2: Remote branch origin/<branch> exists and contains HEAD
  if (hasOrigin && branch) {
    const remoteRef = `refs/remotes/origin/${branch}`;
    if (runGit(['show-ref', '--verify', remoteRef], mainDir).ok) {
      const aheadRemote = runGit(['rev-list', '--count', `${remoteRef}..${localHead}`], mainDir);
      if (aheadRemote.ok && Number.parseInt(aheadRemote.stdout.trim(), 10) === 0) {
        return false;
      }
    }
  }

  // Condition 3: Squash-merged PR on GitHub matching this branch's HEAD SHA
  if (!noGh && branch && repo.github) {
    const prRes = runCmd('gh', [
      'pr', 'list',
      '--repo', repo.github,
      '--head', branch,
      '--state', 'merged',
      '--json', 'number,headRefOid'
    ]);
    if (prRes.ok) {
      try {
        const prs = JSON.parse(prRes.stdout);
        if (prs.some((p) => p.headRefOid === localHead)) {
          return false;
        }
      } catch {
        // Fall through
      }
    }
  }

  // Condition 4: Patch-identical to baseRef (e.g. local squash merge in offline tests)
  const diffRes = runGit(['diff', '--quiet', baseRef, localHead], mainDir);
  if (diffRes.ok) {
    return false;
  }

  return true;
}

export async function main(argv = process.argv.slice(2)) {
  let paveHome = resolvePaveHome();
  let noGh = false;
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      usage();
      return 0;
    } else if (arg === '--pave-home') {
      paveHome = path.resolve(argv[++i]);
    } else if (arg === '--no-gh') {
      noGh = true;
    } else if (arg.startsWith('-')) {
      console.error(`wt-done: unknown option: ${arg}`);
      return 2;
    } else {
      positional.push(arg);
    }
  }

  if (positional.length < 2) {
    usage();
    return 2;
  }

  const [repoArg, wtName] = positional;
  const manifest = loadWorkspaceManifest(paveHome);
  const repo = findRepoEntry(manifest, repoArg);
  if (!repo) {
    console.error(`wt-done: unknown repo '${repoArg}'`);
    return 1;
  }

  const mainDir = path.join(paveHome, repo.folder, 'main');
  const wtPath = path.join(paveHome, repo.folder, 'wt', wtName);
  const locksDir = path.join(paveHome, '.locks');

  // Refuse if current directory is inside the target worktree
  if (isInsidePath(process.cwd(), wtPath)) {
    console.error(`wt-done: refusing to remove worktree while current working directory is inside ${wtPath}; run from PAVE_HOME`);
    return 1;
  }

  const wtExists = fs.existsSync(wtPath);
  let branch = null;

  if (wtExists && fs.existsSync(path.join(wtPath, '.git'))) {
    // Check uncommitted changes
    const statusRes = runGit(['status', '--porcelain'], wtPath);
    if (!statusRes.ok) {
      console.error(`wt-done: git status failed in ${wtPath}: ${statusRes.stderr.trim()}`);
      return 1;
    }
    if (statusRes.stdout.trim().length > 0) {
      console.error(`wt-done: refusing to remove ${wtPath}: uncommitted changes present`);
      return 1;
    }

    const brRes = runGit(['symbolic-ref', '--short', 'HEAD'], wtPath);
    if (brRes.ok) branch = brRes.stdout.trim();

    // Check unpushed commits
    if (hasUnpushedWork(wtPath, mainDir, branch, repo, noGh)) {
      console.error(`wt-done: refusing to remove ${wtPath}: branch '${branch || 'HEAD'}' has unpushed/unmerged commits`);
      return 1;
    }
  }

  const matchingLocks = findMatchingLocks(locksDir, repo.id, wtName, wtPath, branch);

  // If no branch read from worktree, check lock for branch name
  if (!branch) {
    for (const lf of matchingLocks) {
      try {
        const d = readJson(lf);
        if (d.branch) {
          branch = d.branch;
          break;
        }
      } catch {
        // Ignore
      }
    }
  }

  // Idempotent no-op when already gone
  const branchExists = branch ? runGit(['show-ref', '--verify', `refs/heads/${branch}`], mainDir).ok : false;
  if (!wtExists && matchingLocks.length === 0 && !branchExists) {
    console.log(`wt-done: ${repo.id}/${wtName} already cleaned up`);
    return 0;
  }

  // Remove worktree
  if (wtExists) {
    // Remove gitignored .pave/ first so git worktree remove works cleanly
    fs.rmSync(path.join(wtPath, '.pave'), { recursive: true, force: true });
    const rmRes = runGit(['worktree', 'remove', '--force', wtPath], mainDir);
    if (!rmRes.ok && fs.existsSync(wtPath)) {
      // Fallback cleanup when worktree metadata was already pruned
      fs.rmSync(wtPath, { recursive: true, force: true });
    }
  }

  // Prune worktrees
  runGit(['worktree', 'prune'], mainDir);

  // Delete local branch (never delete main)
  if (branch && branch !== 'main' && runGit(['show-ref', '--verify', `refs/heads/${branch}`], mainDir).ok) {
    runGit(['branch', '-D', branch], mainDir);
  }

  // Release locks
  for (const lf of matchingLocks) {
    fs.rmSync(lf, { force: true });
  }

  // Fast-forward main\ if remote origin exists and main\ is clean on main
  if (runGit(['remote', 'get-url', 'origin'], mainDir).ok) {
    const mainStatus = runGit(['status', '--porcelain'], mainDir);
    const mainBranch = runGit(['symbolic-ref', '--short', 'HEAD'], mainDir);
    if (mainStatus.ok && mainStatus.stdout.trim() === '' && mainBranch.ok && mainBranch.stdout.trim() === 'main') {
      const pullRes = runGit(['pull', '--ff-only'], mainDir);
      if (!pullRes.ok) {
        console.error(`wt-done: warning: git pull --ff-only in ${mainDir} failed: ${pullRes.stderr.trim()}`);
      }
    }
  }

  console.log(`wt-done: cleaned up ${repo.id}/${wtName}`);
  return 0;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirect) {
  main().then((c) => process.exit(c));
}
