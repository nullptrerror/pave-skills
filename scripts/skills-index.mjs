#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STANDARD_SKILL_KEYS,
  listSkillsInDir,
  normalizeLf,
  writeIfChanged
} from './lib/common.mjs';

const BEGIN_INDEX = '<!-- BEGIN skills index -->';
const END_INDEX = '<!-- END skills index -->';
const USER_ONLY_PREFIX = 'Only when the user asks for it by name:';
const KEBAB_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function usage() {
  console.log(`Usage: pave-ws skills-index [options]
  --repo <dir>   Target repository directory (default: .)
  --check        Verify frontmatter, uniqueness, and README index without writing`);
}

function validateSkills(skills) {
  const errors = [];
  const seenNames = new Map();

  for (const s of skills) {
    const rel = s.relLabel || s.skillFile;
    for (const key of s.keys) {
      if (!STANDARD_SKILL_KEYS.has(key)) {
        errors.push(`${rel}: disallowed frontmatter key '${key}' (allowed: ${[...STANDARD_SKILL_KEYS].join(', ')})`);
      }
    }
    const name = s.data.name;
    if (!name || typeof name !== 'string') {
      errors.push(`${rel}: missing required 'name'`);
    } else {
      if (!KEBAB_RE.test(name)) {
        errors.push(`${rel}: skill name '${name}' must be kebab-case`);
      }
      if (name !== s.dirName) {
        errors.push(`${rel}: frontmatter name '${name}' must match folder name '${s.dirName}'`);
      }
      if (seenNames.has(name)) {
        errors.push(`${rel}: duplicate skill name '${name}' (also in ${seenNames.get(name)})`);
      } else {
        seenNames.set(name, rel);
      }
    }

    const desc = s.data.description;
    if (!desc || typeof desc !== 'string' || !desc.trim()) {
      errors.push(`${rel}: missing required 'description'`);
    } else if (s.data.metadata && s.data.metadata.invocation === 'user') {
      if (!desc.startsWith(USER_ONLY_PREFIX)) {
        errors.push(`${rel}: metadata.invocation is 'user' so description must start with "${USER_ONLY_PREFIX}"`);
      }
    }
  }

  return errors;
}

function warnLocalCollisions(skills) {
  if (process.env.CI) return;
  const home = os.homedir();
  const userDirs = [
    path.join(home, '.claude', 'skills'),
    path.join(home, '.agents', 'skills'),
    path.join(home, '.codex', 'skills'),
    path.join(home, '.gemini', 'config', 'skills'),
    path.join(home, '.gemini', 'antigravity-cli', 'skills'),
    path.join(home, '.gemini', 'skills')
  ];
  const localNames = new Map();
  for (const d of userDirs) {
    if (!fs.existsSync(d)) continue;
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (fs.existsSync(path.join(d, entry.name, 'SKILL.md'))) {
        if (!localNames.has(entry.name)) localNames.set(entry.name, []);
        localNames.get(entry.name).push(d);
      }
    }
  }
  for (const s of skills) {
    if (localNames.has(s.data.name)) {
      console.warn(`skills-index: warning: skill '${s.data.name}' collides with local user skill in ${localNames.get(s.data.name).join(', ')}`);
    }
  }
}

function renderIndexTable(skills) {
  if (skills.length === 0) {
    return '_No skills defined in this repository yet._';
  }
  const rows = [
    '| Skill | Scope | Invocation | Description |',
    '| --- | --- | --- | --- |'
  ];
  for (const s of skills) {
    const invocation = s.data.metadata?.invocation === 'user' ? 'user' : 'model';
    const desc = String(s.data.description || '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
    rows.push(`| [\`${s.data.name}\`](${s.relPath}) | ${s.scope} | ${invocation} | ${desc} |`);
  }
  return rows.join('\n');
}

export async function main(argv = process.argv.slice(2)) {
  let repoDir = '.';
  let check = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      usage();
      return 0;
    } else if (arg === '--repo') {
      repoDir = argv[++i];
    } else if (arg === '--check') {
      check = true;
    } else if (!arg.startsWith('-')) {
      repoDir = arg;
    } else {
      console.error(`skills-index: unknown option: ${arg}`);
      return 2;
    }
  }

  const absRepo = path.resolve(repoDir);
  const allSkills = [];

  for (const [dirName, scope] of [['skills', 'shared'], ['agent-skills', 'repo']]) {
    const fullDir = path.join(absRepo, dirName);
    let loaded;
    try {
      loaded = listSkillsInDir(fullDir);
    } catch (err) {
      console.error(`skills-index: ${err.message}`);
      return 1;
    }
    for (const s of loaded) {
      allSkills.push({
        ...s,
        scope,
        relPath: `${dirName}/${s.dirName}/SKILL.md`,
        relLabel: `${dirName}/${s.dirName}/SKILL.md`
      });
    }
  }

  allSkills.sort((a, b) => (a.data.name || a.dirName).localeCompare(b.data.name || b.dirName));

  const errors = validateSkills(allSkills);
  if (errors.length > 0) {
    for (const e of errors) console.error(`skills-index: ${e}`);
    return 1;
  }

  warnLocalCollisions(allSkills);

  const readmePath = path.join(absRepo, 'README.md');
  if (!fs.existsSync(readmePath)) {
    return 0;
  }
  const raw = normalizeLf(fs.readFileSync(readmePath, 'utf8'));
  const startIdx = raw.indexOf(BEGIN_INDEX);
  const endIdx = raw.indexOf(END_INDEX);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    if (allSkills.length > 0 && fs.existsSync(path.join(absRepo, 'skills'))) {
      console.error(`skills-index: ${readmePath} is missing ${BEGIN_INDEX} / ${END_INDEX} markers`);
      return 1;
    }
    return 0;
  }

  const table = renderIndexTable(allSkills);
  const next = `${raw.slice(0, startIdx + BEGIN_INDEX.length)}\n\n${table}\n\n${raw.slice(endIdx)}`;

  if (check) {
    if (next !== raw) {
      console.error('skills-index: README.md skill index drifted; run pave-ws skills-index');
      return 1;
    }
    return 0;
  }

  const changed = writeIfChanged(readmePath, next);
  if (changed) console.log(`skills-index: updated ${path.relative(process.cwd(), readmePath) || 'README.md'}`);
  return 0;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirect) {
  main().then((c) => process.exit(c));
}
