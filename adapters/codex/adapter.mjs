import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeLf, readJson, runCmd } from '../../scripts/lib/common.mjs';

export const name = 'codex';

export function findCodexBinary() {
  const which = runCmd(process.platform === 'win32' ? 'where.exe' : 'which', ['codex']);
  if (which.ok) {
    const first = which.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first) return first;
  }
  const extRoot = path.join(os.homedir(), '.vscode', 'extensions');
  if (fs.existsSync(extRoot)) {
    const dirs = fs
      .readdirSync(extRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('openai.chatgpt-'))
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const d of dirs) {
      const candidate = path.join(
        extRoot,
        d,
        'bin',
        process.platform === 'win32' ? 'windows-x86_64' : 'linux-x86_64',
        process.platform === 'win32' ? 'codex.exe' : 'codex'
      );
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return 'codex';
}

export async function plan({ skillsRoot }) {
  const files = new Map();
  const cfgSrc = path.join(skillsRoot, 'adapters', 'codex', 'own', 'project-config.toml');
  if (fs.existsSync(cfgSrc)) {
    const content = normalizeLf(fs.readFileSync(cfgSrc, 'utf8'));
    if (content.trim().length > 0) {
      files.set('.codex/config.toml', content.endsWith('\n') ? content : content + '\n');
    }
  }
  return { files, managedSubdirs: [] };
}

export async function install() {
  const bin = findCodexBinary();
  const ver = runCmd(bin, ['--version']);
  if (!ver.ok) {
    console.error(`adapt[codex]: binary check failed (${bin}): ${ver.stderr.trim()}`);
    return 1;
  }
  console.log(`adapt[codex]: ready (${ver.stdout.trim()})`);
  return 0;
}

export async function refresh() {
  return install();
}

export function workerCommand(worktreePath, skillsRoot) {
  const cfgPath = path.join(skillsRoot, 'adapters', 'codex', 'own', 'worker.json');
  const cfg = fs.existsSync(cfgPath) ? readJson(cfgPath) : { sandbox: 'workspace-write', ephemeral: true };
  const args = ['exec', '--cd', worktreePath, '--sandbox', cfg.sandbox || 'workspace-write'];
  if (cfg.ephemeral !== false) args.push('--ephemeral');
  if (Array.isArray(cfg.extraArgs)) args.push(...cfg.extraArgs);
  args.push('-');
  return {
    binary: findCodexBinary(),
    cwd: worktreePath,
    args,
    stdinPrompt: 'Do the task in .pave/task.md.'
  };
}
