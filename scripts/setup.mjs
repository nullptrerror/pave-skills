#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolvePaveHome,
  skillsRepoRoot,
  discoverWorkspaceRepos,
  ensureDir,
  writeIfChanged,
  installPrePushHook,
  runCmd,
  isWindows,
  setUserEnvVarWindows,
  ensureDirOnUserPathWindows
} from './lib/common.mjs';
import { main as adaptMain } from './adapt.mjs';

function usage() {
  console.log(`Usage: pave-ws setup [options]
  --pave-home <dir>   Override PAVE_HOME target directory
  --skills-root <dir> Override pave-skills source directory
  --no-env            Skip modifying user environment variables / PATH
  --no-clone          Skip cloning missing repositories
  --no-install        Skip adapter install steps`);
}

function writeShims(paveHome, skillsMainRel = 'skills/main') {
  const binDir = path.join(paveHome, 'bin');
  ensureDir(binDir);

  const cmdShim = [
    '@echo off',
    `node "%~dp0..\\${skillsMainRel.replace(/\//g, '\\')}\\scripts\\pave-ws.mjs" %*`,
    ''
  ].join('\r\n');

  const shShim = [
    '#!/usr/bin/env sh',
    'DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"',
    `exec node "$DIR/../${skillsMainRel}/scripts/pave-ws.mjs" "$@"`,
    ''
  ].join('\n');

  const cmdPath = path.join(binDir, 'pave-ws.cmd');
  const shPath = path.join(binDir, 'pave-ws');
  let changed = false;

  if (!fs.existsSync(cmdPath) || fs.readFileSync(cmdPath, 'utf8') !== cmdShim) {
    fs.writeFileSync(cmdPath, cmdShim, 'utf8');
    changed = true;
  }
  if (writeIfChanged(shPath, shShim)) {
    changed = true;
  }
  try {
    fs.chmodSync(shPath, 0o755);
  } catch {
    // Windows chmod is best-effort
  }
  return changed;
}

function renderWorkspaceAgentsMd(skillsRoot, repos) {
  const tmplPath = path.join(skillsRoot, 'workspace', 'AGENTS.md.tmpl');
  const tmpl = fs.readFileSync(tmplPath, 'utf8');
  const rows = repos
    .map((r) => `| \`${r.folder}\\main\\\` | \`${r.name}\` | \`${r.github}\` | ${r.side} | ${r.description} |`)
    .join('\n');
  return tmpl.replace('{{REPO_ROWS}}', rows);
}

export async function main(argv = process.argv.slice(2)) {
  let paveHome = resolvePaveHome();
  let skillsRoot = skillsRepoRoot();
  let skipEnv = false;
  let skipClone = false;
  let skipInstall = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      usage();
      return 0;
    } else if (arg === '--pave-home') {
      paveHome = path.resolve(argv[++i]);
    } else if (arg === '--skills-root') {
      skillsRoot = path.resolve(argv[++i]);
    } else if (arg === '--no-env') {
      skipEnv = true;
    } else if (arg === '--no-clone') {
      skipClone = true;
    } else if (arg === '--no-install') {
      skipInstall = true;
    } else {
      console.error(`setup: unknown argument: ${arg}`);
      return 2;
    }
  }

  // 1. Core workspace folders
  for (const sub of ['bin', '.locks', 'data']) {
    ensureDir(path.join(paveHome, sub));
  }

  // 2. Discover repos (clean repos.json + any sibling workspace fragment)
  const repos = discoverWorkspaceRepos(paveHome, skillsRoot);
  for (const repo of repos) {
    const repoBase = path.join(paveHome, repo.folder);
    const mainDir = path.join(repoBase, 'main');
    const wtDir = path.join(repoBase, 'wt');
    ensureDir(repoBase);
    ensureDir(wtDir);

    if (!fs.existsSync(path.join(mainDir, '.git')) && !skipClone) {
      console.log(`setup: cloning ${repo.github} -> ${mainDir}`);
      const res = runCmd('gh', ['repo', 'clone', repo.github, mainDir]);
      if (!res.ok) {
        console.error(`setup: failed to clone ${repo.github}: ${res.stderr.trim()}`);
        return 1;
      }
    }

    if (repo.side === 'clean' && fs.existsSync(path.join(mainDir, '.git'))) {
      installPrePushHook(mainDir, paveHome);
    }
  }

  // Re-discover in case cloning added a new fragment
  const finalRepos = discoverWorkspaceRepos(paveHome, skillsRoot);

  // 3. Write workspace.json and PAVE_HOME/AGENTS.md
  const workspaceJson = {
    schemaVersion: 1,
    paveHome: paveHome.replace(/\\/g, '/'),
    repos: finalRepos
  };
  writeIfChanged(path.join(paveHome, 'workspace.json'), JSON.stringify(workspaceJson, null, 2) + '\n');
  writeIfChanged(path.join(paveHome, 'AGENTS.md'), renderWorkspaceAgentsMd(skillsRoot, finalRepos));

  // 4. Write pave-ws shims
  writeShims(paveHome);

  // 5. User environment variables & PATH (Windows)
  if (!skipEnv && isWindows()) {
    setUserEnvVarWindows('PAVE_HOME', paveHome);
    ensureDirOnUserPathWindows(path.join(paveHome, 'bin'));
    const denylistRepo = finalRepos.find((r) => r.denylistPath);
    if (denylistRepo) {
      const denylistFull = path.join(paveHome, denylistRepo.folder, 'main', ...denylistRepo.denylistPath.split('/'));
      if (fs.existsSync(denylistFull)) {
        setUserEnvVarWindows('PAVE_BOUNDARY_DENYLIST', denylistFull);
      }
    }
  }

  // 6. Generate workspace-level adapter outputs (e.g. PAVE_HOME/.agents/skills/, PAVE_HOME/CLAUDE.md, etc.)
  const adaptArgs = ['all', '--workspace', paveHome, '--skills-root', skillsRoot];
  const adaptCode = await adaptMain(adaptArgs);
  if (adaptCode !== 0) return adaptCode;

  // 7. Run non-interactive adapter install steps when adapters exist
  if (!skipInstall) {
    const installCode = await adaptMain(['all', '--install', '--workspace', paveHome, '--skills-root', skillsRoot]);
    if (installCode !== 0) return installCode;
  }

  console.log(`setup: workspace ready at ${paveHome} (${finalRepos.length} repos)`);
  return 0;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirect) {
  main().then((c) => process.exit(c));
}
