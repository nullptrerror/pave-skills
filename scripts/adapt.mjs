#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  resolvePaveHome,
  skillsRepoRoot,
  loadWorkspaceManifest,
  listSkillsInDir,
  syncFilesMap
} from './lib/common.mjs';

// Shared discovery locations (read by two or more listed tools in docs/agent-matrix.md).
// No tool adapter's lane (own/) may write into any path matching these prefixes.
const SHARED_LOCATIONS = [
  'AGENTS.md',
  '.agents/skills/'
];

function usage() {
  console.log(`Usage: pave-ws adapt [tool|all] [options]
  [tool|all]           Adapter name (e.g. claude, codex, agy) or 'all' (default: all)
  --repo <dir>         Target repository directory (default: .)
  --workspace <dir>    Target workspace root (PAVE_HOME) instead of a repo
  --skills-root <dir>  Override pave-skills source directory
  --check              Verify generated adapter outputs without modifying files
  --install            Run non-interactive install step for selected adapter(s)
  --refresh            Run non-interactive refresh step for selected adapter(s)`);
}

function collectSkillTree(skill, destPrefix, outMap) {
  function walk(dir, relPrefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const rel = `${relPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        outMap.set(rel, fs.readFileSync(full));
      }
    }
  }
  walk(skill.dirPath, `${destPrefix}/${skill.dirName}`);
}

function buildSharedAgentsSkills(sharedSkills, repoSkills) {
  // Written once from core alone into the shared .agents/skills/ location (read by Codex and Antigravity).
  // Sidecar agents/openai.yaml is generated strictly from metadata.invocation: user.
  const combined = new Map();
  for (const s of sharedSkills) combined.set(s.dirName, s);
  for (const s of repoSkills) combined.set(s.dirName, s);

  const files = new Map();
  for (const name of [...combined.keys()].sort()) {
    const skill = combined.get(name);
    collectSkillTree(skill, '.agents/skills', files);
    if (skill.data.metadata?.invocation === 'user') {
      files.set(
        `.agents/skills/${name}/agents/openai.yaml`,
        'policy:\n  allow_implicit_invocation: false\n'
      );
    }
  }
  return files;
}

async function loadAdapters(skillsRoot) {
  const adaptersDir = path.join(skillsRoot, 'adapters');
  if (!fs.existsSync(adaptersDir)) return [];
  const mods = [];
  for (const entry of fs.readdirSync(adaptersDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const modPath = path.join(adaptersDir, entry.name, 'adapter.mjs');
    if (!fs.existsSync(modPath)) continue;
    const mod = await import(pathToFileURL(modPath).href);
    mods.push({ name: entry.name, ...mod });
  }
  return mods;
}

function assertNotSharedLocation(toolName, relPath) {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  for (const shared of SHARED_LOCATIONS) {
    if (shared.endsWith('/') ? norm.startsWith(shared) : norm === shared) {
      throw new Error(`adapter '${toolName}' attempted to write into shared location '${norm}'`);
    }
  }
}

export async function main(argv = process.argv.slice(2)) {
  let toolSelector = 'all';
  let repoDir = '.';
  let workspaceDir = null;
  let skillsRoot = null;
  let check = false;
  let doInstall = false;
  let doRefresh = false;

  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      usage();
      return 0;
    } else if (arg === '--repo') {
      repoDir = argv[++i];
    } else if (arg === '--workspace') {
      workspaceDir = path.resolve(argv[++i]);
    } else if (arg === '--skills-root') {
      skillsRoot = path.resolve(argv[++i]);
    } else if (arg === '--check') {
      check = true;
    } else if (arg === '--install') {
      doInstall = true;
    } else if (arg === '--refresh') {
      doRefresh = true;
    } else if (arg.startsWith('-')) {
      console.error(`adapt: unknown option: ${arg}`);
      return 2;
    } else {
      positional.push(arg);
    }
  }

  if (positional.length > 0) toolSelector = positional[0];

  const targetDir = workspaceDir || path.resolve(repoDir);
  const isWorkspace = Boolean(workspaceDir);
  const effectiveSkillsRoot =
    skillsRoot ||
    (!isWorkspace && fs.existsSync(path.join(targetDir, 'skills')) && fs.existsSync(path.join(targetDir, 'rules', 'shared.md'))
      ? targetDir
      : skillsRepoRoot());
  const paveHome = workspaceDir || resolvePaveHome();
  const isSkillsRepo = !isWorkspace && fs.existsSync(path.join(targetDir, 'rules', 'shared.md')) && fs.existsSync(path.join(targetDir, 'skills'));

  const allAdapters = await loadAdapters(effectiveSkillsRoot);
  const selected =
    toolSelector === 'all'
      ? allAdapters
      : allAdapters.filter((a) => a.name === toolSelector);

  if (toolSelector !== 'all' && selected.length === 0) {
    console.error(`adapt: unknown tool '${toolSelector}' (available: ${allAdapters.map((a) => a.name).join(', ') || 'none'})`);
    return 2;
  }

  // Handle --install / --refresh lifecycle steps
  if (doInstall || doRefresh) {
    const manifest = loadWorkspaceManifest(paveHome);
    const repoDirs = (manifest.repos || [])
      .map((r) => path.join(paveHome, r.folder, 'main'))
      .filter((d) => fs.existsSync(path.join(d, '.git')));

    for (const adapter of selected) {
      const fn = doInstall ? adapter.install : adapter.refresh;
      if (typeof fn === 'function') {
        const code = await fn({ paveHome, skillsRoot: effectiveSkillsRoot, repoDirs });
        if (code && code !== 0) {
          console.error(`adapt: ${adapter.name} ${doInstall ? 'install' : 'refresh'} failed (${code})`);
          return code;
        }
      }
    }
    return 0;
  }

  const sharedSkills = listSkillsInDir(path.join(effectiveSkillsRoot, 'skills'));
  const repoSkills = isWorkspace ? [] : listSkillsInDir(path.join(targetDir, 'agent-skills'));

  let hasErrors = false;

  // 1. Write shared .agents/skills/ from core alone (when generating for 'all' or any tool that uses it)
  if (allAdapters.length > 0 && (toolSelector === 'all' || toolSelector === 'codex' || toolSelector === 'agy')) {
    const sharedExpected = buildSharedAgentsSkills(sharedSkills, repoSkills);
    const sharedDiffs = syncFilesMap(targetDir, sharedExpected, {
      check,
      managedSubdirs: ['.agents/skills']
    });
    if (check && sharedDiffs.length > 0) {
      for (const d of sharedDiffs) console.error(`adapt[shared]: ${d}`);
      hasErrors = true;
    } else if (!check) {
      for (const d of sharedDiffs) console.log(`adapt[shared]: ${d}`);
    }
  }

  // 2. Run each selected tool adapter (strictly enforcing single-tool locations)
  for (const adapter of selected) {
    if (typeof adapter.plan !== 'function') continue;
    const { files, managedSubdirs = [] } = await adapter.plan({
      targetDir,
      skillsRoot: effectiveSkillsRoot,
      paveHome,
      sharedSkills,
      repoSkills,
      isWorkspace,
      isSkillsRepo
    });

    for (const rel of files.keys()) {
      assertNotSharedLocation(adapter.name, rel);
    }
    for (const sub of managedSubdirs) {
      assertNotSharedLocation(adapter.name, sub.endsWith('/') ? sub : `${sub}/`);
    }

    const diffs = syncFilesMap(targetDir, files, { check, managedSubdirs });
    if (check && diffs.length > 0) {
      for (const d of diffs) console.error(`adapt[${adapter.name}]: ${d}`);
      hasErrors = true;
    } else if (!check) {
      for (const d of diffs) console.log(`adapt[${adapter.name}]: ${d}`);
    }
  }

  return hasErrors ? 1 : 0;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirect) {
  main().then((c) => process.exit(c));
}
