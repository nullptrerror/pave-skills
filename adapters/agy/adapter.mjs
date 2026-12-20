import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeLf, runCmd } from '../../scripts/lib/common.mjs';

export const name = 'agy';

export function findAgyBinary() {
  const which = runCmd(process.platform === 'win32' ? 'where.exe' : 'which', ['agy']);
  if (which.ok) {
    const first = which.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first) return first;
  }
  const direct = path.join(os.homedir(), '.gemini', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy');
  if (fs.existsSync(direct)) return direct;
  return 'agy';
}

export async function plan({ skillsRoot, isWorkspace }) {
  const files = new Map();
  const managedSubdirs = [];

  // Optional Antigravity-only lane files in adapters/agy/own/rules/*.md -> .agents/rules/
  if (!isWorkspace) {
    managedSubdirs.push('.agents/rules');
    const ownRulesDir = path.join(skillsRoot, 'adapters', 'agy', 'own', 'rules');
    if (fs.existsSync(ownRulesDir)) {
      for (const entry of fs.readdirSync(ownRulesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
        const content = normalizeLf(fs.readFileSync(path.join(ownRulesDir, entry.name), 'utf8'));
        files.set(`.agents/rules/${entry.name}`, content);
      }
    }
  }

  return { files, managedSubdirs };
}

export async function install() {
  const bin = findAgyBinary();
  const ver = runCmd(bin, ['--version']);
  if (!ver.ok) {
    console.error(`adapt[agy]: binary check failed (${bin}): ${ver.stderr.trim()}`);
    return 1;
  }
  console.log(`adapt[agy]: ready (${ver.stdout.trim()})`);
  return 0;
}

export async function refresh() {
  return install();
}

export function workerCommand(worktreePath, skillsRoot, paveHome) {
  const settingsPath = path.join(skillsRoot, 'adapters', 'agy', 'own', 'worker-settings.json');
  return {
    binary: findAgyBinary(),
    cwd: worktreePath,
    args: ['--settings', settingsPath, '--add-dir', paveHome],
    stdinPrompt: 'Do the task in .pave/task.md.'
  };
}
