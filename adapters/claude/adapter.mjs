import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatSkillFrontmatter,
  normalizeLf,
  readJson,
  runCmd
} from '../../scripts/lib/common.mjs';

export const name = 'claude';
export const MARKETPLACE_NAME = 'pave-skills';
export const MARKETPLACE_REPO = 'nullptrerror/pave-skills';
export const PLUGIN_NAME = 'pave';
export const PLUGIN_ID = `${PLUGIN_NAME}@${MARKETPLACE_NAME}`;

export function findClaudeBinary() {
  const which = runCmd(process.platform === 'win32' ? 'where.exe' : 'which', ['claude']);
  if (which.ok) {
    const first = which.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && !first.toLowerCase().includes('\\appdata\\roaming\\npm\\')) {
      return first;
    }
  }
  const extRoot = path.join(os.homedir(), '.vscode', 'extensions');
  if (fs.existsSync(extRoot)) {
    const dirs = fs
      .readdirSync(extRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('anthropic.claude-code-'))
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const d of dirs) {
      const candidate = path.join(extRoot, d, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return 'claude';
}

function readOwnConfig(skillsRoot) {
  const ownDir = path.join(skillsRoot, 'adapters', 'claude', 'own');
  const appendPath = path.join(ownDir, 'claude-md-append.md');
  const settingsPath = path.join(ownDir, 'settings-extra.json');
  const overridesPath = path.join(ownDir, 'skill-overrides.json');

  const claudeMdAppend = fs.existsSync(appendPath) ? normalizeLf(fs.readFileSync(appendPath, 'utf8')).trim() : '';
  const settingsExtra = fs.existsSync(settingsPath) ? readJson(settingsPath) : {};
  const skillOverrides = fs.existsSync(overridesPath) ? readJson(overridesPath) : {};
  return { claudeMdAppend, settingsExtra, skillOverrides };
}

function adaptSkillMd(skill, overrides) {
  const fm = {};
  for (const key of ['name', 'description', 'license', 'compatibility', 'allowed-tools', 'metadata']) {
    if (skill.data[key] !== undefined) fm[key] = skill.data[key];
  }
  if (skill.data.metadata?.invocation === 'user') {
    fm['disable-model-invocation'] = true;
  }
  const extra = overrides[skill.dirName];
  if (extra && typeof extra === 'object') {
    Object.assign(fm, extra);
  }
  return formatSkillFrontmatter(fm, skill.body);
}

function copySkillWithClaudeFm(skill, destPrefix, overrides, files) {
  function walk(dir, relPrefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const rel = `${relPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        if (rel === `${destPrefix}/${skill.dirName}/SKILL.md`) {
          files.set(rel, adaptSkillMd(skill, overrides));
        } else {
          files.set(rel, fs.readFileSync(full));
        }
      }
    }
  }
  walk(skill.dirPath, `${destPrefix}/${skill.dirName}`);
}

export async function plan({ skillsRoot, sharedSkills, repoSkills, isWorkspace, isSkillsRepo }) {
  const own = readOwnConfig(skillsRoot);
  const files = new Map();
  const managedSubdirs = [];

  // 1. CLAUDE.md importing AGENTS.md (+ optional lane append)
  const claudeMd = own.claudeMdAppend ? `@AGENTS.md\n\n${own.claudeMdAppend}\n` : '@AGENTS.md\n';
  files.set('CLAUDE.md', claudeMd);

  // 2. .claude/settings.json enabling pave@pave-skills
  const settings = {
    extraKnownMarketplaces: {
      [MARKETPLACE_NAME]: {
        source: {
          source: 'github',
          repo: MARKETPLACE_REPO
        }
      }
    },
    enabledPlugins: {
      [PLUGIN_ID]: true
    },
    ...own.settingsExtra
  };
  files.set('.claude/settings.json', JSON.stringify(settings, null, 2) + '\n');

  // 3. Repo skills in .claude/skills/ (committed copy of agent-skills/)
  if (!isWorkspace) {
    managedSubdirs.push('.claude/skills');
    for (const skill of repoSkills) {
      copySkillWithClaudeFm(skill, '.claude/skills', own.skillOverrides, files);
    }
  }

  // 4. Inside pave-skills itself: generate plugin bundle and marketplace catalog
  if (isSkillsRepo) {
    managedSubdirs.push('adapters/claude/plugin');
    files.set(
      '.claude-plugin/marketplace.json',
      JSON.stringify(
        {
          name: MARKETPLACE_NAME,
          owner: { name: 'nullptrerror' },
          description: 'PAVE shared agent skills marketplace',
          plugins: [
            {
              name: PLUGIN_NAME,
              source: './adapters/claude/plugin',
              description: 'Shared PAVE core skills for worktrees, landing, boundary checks, orchestration, and setup.'
            }
          ]
        },
        null,
        2
      ) + '\n'
    );

    // Leave version out of plugin.json so updates track git commits
    files.set(
      'adapters/claude/plugin/.claude-plugin/plugin.json',
      JSON.stringify(
        {
          name: PLUGIN_NAME,
          description: 'Shared PAVE core skills for worktrees, landing, boundary checks, orchestration, and setup.',
          license: 'MIT',
          author: { name: 'nullptrerror' }
        },
        null,
        2
      ) + '\n'
    );

    for (const skill of sharedSkills) {
      copySkillWithClaudeFm(skill, 'adapters/claude/plugin/skills', own.skillOverrides, files);
    }
  }

  return { files, managedSubdirs };
}

function claudeEnv() {
  return {
    ...process.env,
    CLAUDE_CODE_PLUGIN_PREFER_HTTPS: '1'
  };
}

function ensureMarketplace(claudeBin, env) {
  const list = runCmd(claudeBin, ['plugin', 'marketplace', 'list'], { env });
  const hasMp = list.ok && list.stdout.includes(MARKETPLACE_NAME);
  if (hasMp) {
    const upd = runCmd(claudeBin, ['plugin', 'marketplace', 'update', MARKETPLACE_NAME], { env });
    if (!upd.ok) {
      console.error(`adapt[claude]: marketplace update failed: ${upd.stderr.trim() || upd.stdout.trim()}`);
      return upd.status || 1;
    }
  } else {
    const add = runCmd(claudeBin, ['plugin', 'marketplace', 'add', MARKETPLACE_REPO], { env });
    if (!add.ok) {
      console.error(`adapt[claude]: marketplace add failed: ${add.stderr.trim() || add.stdout.trim()}`);
      return add.status || 1;
    }
  }
  return 0;
}

export async function install({ paveHome, repoDirs = [] }) {
  const claudeBin = findClaudeBinary();
  const env = claudeEnv();
  const mpCode = ensureMarketplace(claudeBin, env);
  if (mpCode !== 0) return mpCode;

  const targets = [paveHome, ...repoDirs].filter((d) => d && fs.existsSync(d));
  for (const dir of targets) {
    const res = runCmd(claudeBin, ['plugin', 'install', PLUGIN_ID, '--scope', 'project'], { cwd: dir, env });
    if (!res.ok) {
      console.error(`adapt[claude]: plugin install failed in ${dir}: ${res.stderr.trim() || res.stdout.trim()}`);
      return res.status || 1;
    }
  }
  console.log(`adapt[claude]: installed ${PLUGIN_ID} in ${targets.length} location(s)`);
  return 0;
}

export async function refresh({ paveHome, repoDirs = [] }) {
  const claudeBin = findClaudeBinary();
  const env = claudeEnv();
  const mpCode = ensureMarketplace(claudeBin, env);
  if (mpCode !== 0) return mpCode;

  const targets = [paveHome, ...repoDirs].filter((d) => d && fs.existsSync(d));
  for (const dir of targets) {
    let res = runCmd(claudeBin, ['plugin', 'update', PLUGIN_ID, '--scope', 'project'], { cwd: dir, env });
    if (!res.ok) {
      res = runCmd(claudeBin, ['plugin', 'install', PLUGIN_ID, '--scope', 'project'], { cwd: dir, env });
    }
    if (!res.ok) {
      console.error(`adapt[claude]: plugin refresh failed in ${dir}: ${res.stderr.trim() || res.stdout.trim()}`);
      return res.status || 1;
    }
  }
  console.log(`adapt[claude]: refreshed ${PLUGIN_ID} in ${targets.length} location(s)`);
  return 0;
}

export function workerCommand(worktreePath, paveHome) {
  return {
    binary: findClaudeBinary(),
    cwd: worktreePath,
    args: [
      '-p',
      '--permission-mode', 'acceptEdits',
      '--allowedTools',
      'Bash(git *)', 'PowerShell(git *)',
      'Bash(gh *)', 'PowerShell(gh *)',
      'Bash(pave-ws *)', 'PowerShell(pave-ws *)',
      'Bash(node *)', 'PowerShell(node *)',
      'Bash(npm *)', 'PowerShell(npm *)',
      'Bash(cargo *)', 'PowerShell(cargo *)',
      '--add-dir', paveHome
    ],
    stdinPrompt: 'Do the task in .pave/task.md.'
  };
}
