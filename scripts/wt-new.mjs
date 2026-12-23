#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolvePaveHome,
  skillsRepoRoot,
  loadWorkspaceManifest,
  findRepoEntry,
  ensureDir,
  readJson,
  runGit,
  runCmd,
  installPrePushHook
} from './lib/common.mjs';
import { main as adaptMain } from './adapt.mjs';

const VALID_TYPES = new Set(['feat', 'fix', 'docs', 'chore', 'refactor', 'test', 'ci', 'build', 'perf', 'style']);
const STAGES = ['worktree_created', 'config_copied', 'deps_installed', 'hook_installed', 'adapters_run', 'issue_notified', 'ready'];

function usage() {
  console.log(`Usage: pave-ws wt-new <repo> <issue|-> <slug> [type] [options]
  <repo>             Repo id, folder, or name (e.g. core, lens, skills)
  <issue|->          Issue number or '-' for tasks without an issue
  <slug>             Kebab-case slug (<= 30 characters)
  [type]             Conventional Commits type (default: feat)
  --handoff          Transfer an existing claim to the current claimant
  --claimant <id>    Claimant identifier (default: PAVE_CLAIMANT or user@host).
                     The issue comment names it, unless it is user@host
  --pave-home <dir>  Override PAVE_HOME
  --no-gh            Skip GitHub issue lookup, labeling, and commenting
  --no-fetch         Skip git fetch origin (use local origin/main or main)`);
}

function localIdentity() {
  return `${os.userInfo().username}@${os.hostname()}`;
}

function defaultClaimant() {
  if (process.env.PAVE_CLAIMANT && process.env.PAVE_CLAIMANT.trim()) {
    return process.env.PAVE_CLAIMANT.trim();
  }
  return localIdentity();
}

// Issue comments can be public: the account and computer name stay in the local lock file.
export function claimComment(claimant, branch) {
  const by = claimant === localIdentity() ? '' : ` by \`${claimant}\``;
  return `Claimed${by} on branch \`${branch}\`.`;
}

function renderTaskMd(state) {
  const stageLines = STAGES.map((s) => `- [${state.stages[s] ? 'x' : ' '}] ${s}`).join('\n');
  const issueLine = state.issue
    ? `- **Issue:** #${state.issue}${state.issueTitle ? ` — ${state.issueTitle}` : ''}`
    : '- **Issue:** none';
  const progressBody = state.prUrl
    ? `PR: ${state.prUrl}`
    : state.progress || 'Not started. Open a draft PR on the first commit and replace this section with the PR URL.';

  return [
    '# Task',
    '',
    issueLine,
    `- **Repo:** \`${state.repoName}\` (\`${state.repoFolder}\`)`,
    `- **Branch:** \`${state.branch}\``,
    `- **Worktree:** \`${state.worktree}\``,
    `- **Done when:** ${state.doneWhen || 'See issue or caller instructions.'}`,
    `- **Claim:** \`${state.claimant}\` (${state.claimedAt})`,
    '',
    '## Setup stages',
    '',
    stageLines,
    '',
    '## Progress',
    '',
    progressBody,
    ''
  ].join('\n');
}

function parseExistingTaskStages(taskPath) {
  const stages = {};
  for (const s of STAGES) stages[s] = false;
  let prUrl = null;
  let progress = null;
  let issueTitle = null;
  let doneWhen = null;

  if (!fs.existsSync(taskPath)) return { stages, prUrl, progress, issueTitle, doneWhen };
  const text = fs.readFileSync(taskPath, 'utf8').replace(/\r\n/g, '\n');

  for (const s of STAGES) {
    if (new RegExp(`^- \\[x\\] ${s}$`, 'm').test(text)) {
      stages[s] = true;
    }
  }
  const titleMatch = text.match(/^- \*\*Issue:\*\* #\d+ — (.+)$/m);
  if (titleMatch) issueTitle = titleMatch[1].trim();
  const dwMatch = text.match(/^- \*\*Done when:\*\* (.+)$/m);
  if (dwMatch) doneWhen = dwMatch[1].trim();
  const progIdx = text.indexOf('\n## Progress\n');
  if (progIdx !== -1) {
    const pText = text.slice(progIdx + '\n## Progress\n'.length).trim();
    const prMatch = pText.match(/^PR:\s*(\S+)/);
    if (prMatch) prUrl = prMatch[1];
    else if (pText) progress = pText;
  }
  return { stages, prUrl, progress, issueTitle, doneWhen };
}

function extractDoneWhen(body) {
  if (!body) return null;
  const m = body.match(/done[\s-]*when\s*:?\s*(.+)/i);
  return m ? m[1].trim() : null;
}

function writeTaskFile(wtPath, state) {
  const paveDir = path.join(wtPath, '.pave');
  ensureDir(paveDir);
  fs.writeFileSync(path.join(paveDir, 'task.md'), renderTaskMd(state), 'utf8');
}

function boundaryCheckText(text, skillsRoot) {
  const scanner = path.join(skillsRoot, 'scripts', 'boundary-scan.mjs');
  const res = runCmd(process.execPath, [scanner, '--text'], { input: text });
  return res.ok;
}

export async function main(argv = process.argv.slice(2)) {
  let paveHome = resolvePaveHome();
  let handoff = false;
  let claimant = defaultClaimant();
  let noGh = false;
  let noFetch = false;
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      usage();
      return 0;
    } else if (arg === '--handoff') {
      handoff = true;
    } else if (arg === '--claimant') {
      claimant = argv[++i];
    } else if (arg === '--pave-home') {
      paveHome = path.resolve(argv[++i]);
    } else if (arg === '--no-gh') {
      noGh = true;
    } else if (arg === '--no-fetch') {
      noFetch = true;
    } else if (arg.startsWith('-')) {
      if (arg === '-') {
        positional.push('-');
      } else {
        console.error(`wt-new: unknown option: ${arg}`);
        return 2;
      }
    } else {
      positional.push(arg);
    }
  }

  if (positional.length < 3) {
    usage();
    return 2;
  }

  const [repoArg, issueArg, slug, typeArg = 'feat'] = positional;
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 30) {
    console.error(`wt-new: slug '${slug}' must be kebab-case and <= 30 characters`);
    return 2;
  }
  if (!VALID_TYPES.has(typeArg)) {
    console.error(`wt-new: unsupported type '${typeArg}' (use one of: ${[...VALID_TYPES].join(', ')})`);
    return 2;
  }
  const hasIssue = issueArg !== '-';
  if (hasIssue && !/^\d+$/.test(issueArg)) {
    console.error(`wt-new: issue must be a positive integer or '-' (got '${issueArg}')`);
    return 2;
  }

  const manifest = loadWorkspaceManifest(paveHome);
  const repo = findRepoEntry(manifest, repoArg);
  if (!repo) {
    console.error(`wt-new: unknown repo '${repoArg}'`);
    return 1;
  }

  const mainDir = path.join(paveHome, repo.folder, 'main');
  const wtRoot = path.join(paveHome, repo.folder, 'wt');
  const wtName = hasIssue ? `${issueArg}-${slug}` : slug;
  const wtPath = path.join(wtRoot, wtName);
  const branch = hasIssue ? `${typeArg}/${issueArg}-${slug}` : `${typeArg}/${slug}`;

  if (!fs.existsSync(path.join(mainDir, '.git'))) {
    console.error(`wt-new: main checkout missing at ${mainDir}`);
    return 1;
  }

  // 1. Atomic claim lock
  const locksDir = path.join(paveHome, '.locks');
  ensureDir(locksDir);
  const lockKey = `${repo.id}-${hasIssue ? issueArg : slug}`;
  const lockPath = path.join(locksDir, `${lockKey}.lock`);
  const now = new Date().toISOString();
  const lockPayload = {
    repo: repo.id,
    issue: hasIssue ? Number(issueArg) : null,
    slug,
    branch,
    worktree: wtPath,
    claimant,
    claimedAt: now,
    updatedAt: now
  };

  let lockAcquired = false;
  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeFileSync(fd, JSON.stringify(lockPayload, null, 2) + '\n', 'utf8');
    fs.closeSync(fd);
    lockAcquired = true;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    const existing = readJson(lockPath);
    if (existing.branch !== branch && !handoff) {
      console.error(`wt-new: ${lockKey} is already claimed by '${existing.claimant}' on branch '${existing.branch}'`);
      return 1;
    }
    if (existing.claimant !== claimant) {
      if (!handoff) {
        console.error(`wt-new: ${lockKey} is already claimed by '${existing.claimant}' (pass --handoff to take over)`);
        return 1;
      }
      const updated = {
        ...existing,
        claimant,
        previousClaimant: existing.claimant,
        updatedAt: now,
        handoffAt: now
      };
      fs.writeFileSync(lockPath, JSON.stringify(updated, null, 2) + '\n', 'utf8');
      lockAcquired = true;
    } else {
      // Same claimant resuming idempotently
      lockPayload.claimedAt = existing.claimedAt || now;
      lockAcquired = true;
    }
  }

  if (!lockAcquired) return 1;

  // Read any existing task.md stages so we resume cleanly
  const taskPath = path.join(wtPath, '.pave', 'task.md');
  const existingTask = parseExistingTaskStages(taskPath);
  const state = {
    issue: hasIssue ? Number(issueArg) : null,
    issueTitle: existingTask.issueTitle,
    doneWhen: existingTask.doneWhen,
    repoName: repo.name,
    repoFolder: repo.folder,
    branch,
    worktree: wtPath,
    claimant,
    claimedAt: lockPayload.claimedAt,
    stages: existingTask.stages,
    prUrl: existingTask.prUrl,
    progress: existingTask.progress
  };

  // Optional GitHub issue fetch
  if (hasIssue && !noGh && !state.issueTitle) {
    const view = runCmd('gh', ['issue', 'view', String(state.issue), '--repo', repo.github, '--json', 'title,body']);
    if (view.ok) {
      try {
        const parsed = JSON.parse(view.stdout);
        state.issueTitle = parsed.title || null;
        state.doneWhen = extractDoneWhen(parsed.body) || state.doneWhen;
      } catch {
        // Ignore parse failure
      }
    }
  }

  // Stage 1: worktree_created
  ensureDir(wtRoot);
  if (!fs.existsSync(wtPath) || !fs.existsSync(path.join(wtPath, '.git'))) {
    if (!noFetch) {
      runGit(['fetch', 'origin'], mainDir);
    }
    // Determine start point (origin/main if available, else HEAD)
    const hasOriginMain = runGit(['rev-parse', '--verify', 'origin/main'], mainDir).ok;
    const baseRef = hasOriginMain ? 'origin/main' : 'HEAD';

    // Check if local branch already exists
    const branchExists = runGit(['show-ref', '--verify', `refs/heads/${branch}`], mainDir).ok;
    const addArgs = branchExists
      ? ['worktree', 'add', wtPath, branch]
      : ['worktree', 'add', wtPath, '-b', branch, baseRef];

    const addRes = runGit(addArgs, mainDir);
    if (!addRes.ok) {
      console.error(`wt-new: git worktree add failed: ${addRes.stderr.trim()}`);
      return 1;
    }
  }
  state.stages.worktree_created = true;
  writeTaskFile(wtPath, state);

  // Stage 2: config_copied (copy optional .env.local or .worktreeinclude entries if present in mainDir)
  if (!state.stages.config_copied) {
    const includeFile = path.join(mainDir, '.worktreeinclude');
    if (fs.existsSync(includeFile)) {
      for (const rawLine of fs.readFileSync(includeFile, 'utf8').split(/\r?\n/)) {
        const rel = rawLine.trim();
        if (!rel || rel.startsWith('#')) continue;
        const src = path.join(mainDir, rel);
        const dst = path.join(wtPath, rel);
        if (fs.existsSync(src) && !fs.existsSync(dst)) {
          ensureDir(path.dirname(dst));
          fs.copyFileSync(src, dst);
        }
      }
    }
    state.stages.config_copied = true;
    writeTaskFile(wtPath, state);
  }

  // Stage 3: deps_installed
  if (!state.stages.deps_installed) {
    const pkgLock = path.join(wtPath, 'package-lock.json');
    const nodeMods = path.join(wtPath, 'node_modules');
    if (fs.existsSync(pkgLock) && !fs.existsSync(nodeMods)) {
      const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const ciRes = runCmd(npmCmd, ['ci'], { cwd: wtPath });
      if (!ciRes.ok) {
        console.error(`wt-new: npm ci failed: ${ciRes.stderr.trim()}`);
        return 1;
      }
    }
    state.stages.deps_installed = true;
    writeTaskFile(wtPath, state);
  }

  // Stage 4: hook_installed
  if (!state.stages.hook_installed) {
    if (repo.side === 'clean') {
      installPrePushHook(mainDir, paveHome);
    }
    state.stages.hook_installed = true;
    writeTaskFile(wtPath, state);
  }

  // Stage 5: adapters_run
  if (!state.stages.adapters_run) {
    const skillsRoot = skillsRepoRoot();
    // Run adapt only if adapters exist; never modify clean tracked files unless needed
    const adaptersDir = path.join(skillsRoot, 'adapters');
    if (fs.existsSync(adaptersDir)) {
      const adaptCode = await adaptMain(['all', '--check', '--repo', wtPath, '--skills-root', skillsRoot]);
      if (adaptCode !== 0) {
        // Non-fatal in wt-new if repo isn't wired yet; note in stderr
        console.error('wt-new: note: adapter drift detected (run pave-ws adapt all --repo <wt> if wiring)');
      }
    }
    state.stages.adapters_run = true;
    writeTaskFile(wtPath, state);
  }

  // Stage 6: issue_notified
  if (!state.stages.issue_notified) {
    if (hasIssue && !noGh) {
      const comment = claimComment(claimant, branch);
      const skillsRoot = skillsRepoRoot();
      const safeToPost = repo.side !== 'clean' || boundaryCheckText(comment, skillsRoot);
      if (safeToPost) {
        runCmd('gh', ['issue', 'edit', String(state.issue), '--repo', repo.github, '--add-label', 'in-progress']);
        runCmd('gh', ['issue', 'comment', String(state.issue), '--repo', repo.github, '--body', comment]);
      }
    }
    state.stages.issue_notified = true;
    writeTaskFile(wtPath, state);
  }

  // Stage 7: ready
  state.stages.ready = true;
  writeTaskFile(wtPath, state);

  console.log(wtPath);
  return 0;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirect) {
  main().then((c) => process.exit(c));
}
