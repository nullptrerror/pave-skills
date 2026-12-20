import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const STANDARD_SKILL_KEYS = new Set([
  'name',
  'description',
  'license',
  'compatibility',
  'metadata',
  'allowed-tools'
]);

export function skillsRepoRoot() {
  return path.resolve(__dirname, '..', '..');
}

export function resolvePaveHome() {
  if (process.env.PAVE_HOME && process.env.PAVE_HOME.trim()) {
    return path.resolve(process.env.PAVE_HOME.trim());
  }
  // If running from <PAVE_HOME>/skills/main/scripts/... or <PAVE_HOME>/skills/wt/<name>/scripts/...
  const root = skillsRepoRoot();
  const parent = path.dirname(root);
  const grandParent = path.dirname(parent);
  if (path.basename(root) === 'main' && path.basename(parent) === 'skills') {
    return grandParent;
  }
  if (path.basename(parent) === 'wt' && path.basename(grandParent) === 'skills') {
    return path.dirname(grandParent);
  }
  return path.resolve(process.cwd());
}

export function normalizeLf(text) {
  return text.replace(/\r\n/g, '\n');
}

export function sha12(text) {
  return crypto.createHash('sha256').update(normalizeLf(text), 'utf8').digest('hex').slice(0, 12);
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function writeIfChanged(filePath, content) {
  const normalized = normalizeLf(content);
  if (fs.existsSync(filePath)) {
    const existing = normalizeLf(fs.readFileSync(filePath, 'utf8'));
    if (existing === normalized) return false;
  }
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, normalized, 'utf8');
  return true;
}

export function readJson(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

export function discoverWorkspaceRepos(paveHome, skillsRoot = skillsRepoRoot()) {
  const baseManifestPath = path.join(skillsRoot, 'workspace', 'repos.json');
  const repos = [];
  const seenIds = new Set();

  if (fs.existsSync(baseManifestPath)) {
    const base = readJson(baseManifestPath);
    for (const r of base.repos || []) {
      if (!seenIds.has(r.id)) {
        seenIds.add(r.id);
        repos.push(r);
      }
    }
  }

  // Dynamically discover any sibling workspace fragment (<dir>/main/workspace/fragment.json)
  // without hardcoding any non-clean repository name.
  if (fs.existsSync(paveHome)) {
    const entries = fs.readdirSync(paveHome, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name === 'bin' || entry.name === 'data') continue;
      const fragPath = path.join(paveHome, entry.name, 'main', 'workspace', 'fragment.json');
      if (!fs.existsSync(fragPath)) continue;
      try {
        const frag = readJson(fragPath);
        for (const r of frag.repos || []) {
          if (!seenIds.has(r.id)) {
            seenIds.add(r.id);
            repos.push(r);
          }
        }
      } catch (err) {
        console.error(`warning: failed to parse ${fragPath}: ${err.message}`);
      }
    }
  }

  return repos;
}

export function loadWorkspaceManifest(paveHome) {
  const wsPath = path.join(paveHome, 'workspace.json');
  if (fs.existsSync(wsPath)) {
    return readJson(wsPath);
  }
  return {
    paveHome,
    repos: discoverWorkspaceRepos(paveHome)
  };
}

export function findRepoEntry(manifest, query) {
  const q = query.toLowerCase();
  return (manifest.repos || []).find(
    (r) =>
      r.id.toLowerCase() === q ||
      r.folder.toLowerCase() === q ||
      r.name.toLowerCase() === q ||
      (r.github && r.github.toLowerCase().endsWith('/' + q))
  );
}

export function runCmd(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd,
    env: opts.env || process.env,
    input: opts.input,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true
  });
  return {
    ok: res.status === 0,
    status: res.status ?? 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error || null
  };
}

export function runGit(args, cwd) {
  return runCmd('git', args, { cwd });
}

export function runGitOrThrow(args, cwd) {
  const r = runGit(args, cwd);
  if (!r.ok) {
    throw new Error(`git ${args.join(' ')} failed (${r.status}): ${r.stderr.trim() || r.stdout.trim()}`);
  }
  return r.stdout;
}

export function parseSkillFrontmatter(content, filePath = 'SKILL.md') {
  const norm = normalizeLf(content);
  if (!norm.startsWith('---\n')) {
    throw new Error(`${filePath}: missing opening YAML frontmatter '---' on line 1`);
  }
  const endIdx = norm.indexOf('\n---\n', 4);
  const endIdxEof = endIdx === -1 && norm.endsWith('\n---') ? norm.length - 4 : endIdx;
  if (endIdxEof === -1) {
    throw new Error(`${filePath}: missing closing YAML frontmatter '---'`);
  }

  const yamlText = norm.slice(4, endIdxEof);
  const body = norm.slice(endIdxEof + (endIdx === -1 ? 4 : 5));
  const lines = yamlText.split('\n');
  const data = {};
  const keys = [];

  function unquote(v) {
    const t = v.trim();
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
      return t.slice(1, -1);
    }
    return t;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!m) {
      throw new Error(`${filePath}: invalid YAML frontmatter line: ${line}`);
    }
    const key = m[1];
    const rest = m[2].trim();
    keys.push(key);

    if (rest === '>' || rest === '>-' || rest === '|' || rest === '|-') {
      const folded = rest.startsWith('>');
      const blockLines = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
        i++;
        blockLines.push(lines[i].replace(/^\s+/, ''));
      }
      data[key] = folded ? blockLines.join(' ').trim() : blockLines.join('\n').trim();
    } else if (rest === '') {
      // Nested map or list
      const children = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
        i++;
        if (lines[i].trim() && !lines[i].trim().startsWith('#')) {
          children.push(lines[i]);
        }
      }
      if (children.length > 0 && children[0].trim().startsWith('- ')) {
        data[key] = children.map((c) => unquote(c.trim().slice(2)));
      } else {
        const obj = {};
        for (const c of children) {
          const cm = c.trim().match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
          if (cm) obj[cm[1]] = unquote(cm[2]);
        }
        data[key] = obj;
      }
    } else {
      data[key] = unquote(rest);
    }
  }

  return { data, keys, body, rawYaml: yamlText };
}

export function formatSkillFrontmatter(frontmatterObj, body) {
  const lines = ['---'];
  for (const [k, v] of Object.entries(frontmatterObj)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'boolean') {
      lines.push(`${k}: ${v ? 'true' : 'false'}`);
    } else if (typeof v === 'object' && !Array.isArray(v)) {
      lines.push(`${k}:`);
      for (const [nk, nv] of Object.entries(v)) {
        lines.push(`  ${nk}: ${nv}`);
      }
    } else if (Array.isArray(v)) {
      lines.push(`${k}:`);
      for (const item of v) lines.push(`  - ${item}`);
    } else {
      const s = String(v);
      const needsQuote = /[:#{}[\],&*?|>!%@`"']/.test(s) || s.includes('\n');
      lines.push(`${k}: ${needsQuote ? JSON.stringify(s) : s}`);
    }
  }
  lines.push('---');
  return lines.join('\n') + '\n' + normalizeLf(body);
}

export function listSkillsInDir(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const skills = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(dirPath, entry.name);
    const skillFile = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    const raw = fs.readFileSync(skillFile, 'utf8');
    const parsed = parseSkillFrontmatter(raw, skillFile);
    skills.push({
      dirName: entry.name,
      dirPath: skillDir,
      skillFile,
      raw,
      ...parsed
    });
  }
  return skills;
}

export function syncFilesMap(rootDir, expectedFiles, { check = false, managedSubdirs = [] } = {}) {
  // expectedFiles: Map<relPosixPath, string | Buffer>
  const diffs = [];

  for (const [rel, content] of expectedFiles.entries()) {
    const full = path.join(rootDir, ...rel.split('/'));
    const nextBuf = Buffer.isBuffer(content) ? content : Buffer.from(normalizeLf(content), 'utf8');
    let same = false;
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const prevRaw = fs.readFileSync(full);
      const prevBuf = Buffer.isBuffer(content) ? prevRaw : Buffer.from(normalizeLf(prevRaw.toString('utf8')), 'utf8');
      same = prevBuf.equals(nextBuf);
    }
    if (!same) {
      if (check) {
        diffs.push(`drift: ${rel}`);
      } else {
        ensureDir(path.dirname(full));
        fs.writeFileSync(full, nextBuf);
        diffs.push(`wrote: ${rel}`);
      }
    }
  }

  // Remove stale files under managedSubdirs not present in expectedFiles
  for (const sub of managedSubdirs) {
    const subFull = path.join(rootDir, ...sub.split('/'));
    if (!fs.existsSync(subFull)) continue;
    function walkAndPrune(dir, prefix) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = `${prefix}/${entry.name}`;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walkAndPrune(full, rel);
          if (!check && fs.existsSync(full) && fs.readdirSync(full).length === 0) {
            fs.rmdirSync(full);
          }
        } else if (entry.isFile()) {
          if (!expectedFiles.has(rel)) {
            if (check) {
              diffs.push(`stale: ${rel}`);
            } else {
              fs.rmSync(full, { force: true });
              diffs.push(`removed: ${rel}`);
            }
          }
        }
      }
    }
    walkAndPrune(subFull, sub);
  }

  return diffs;
}

export function installPrePushHook(repoMainDir, paveHome) {
  const hooksDir = path.join(repoMainDir, '.git', 'hooks');
  if (!fs.existsSync(path.join(repoMainDir, '.git'))) return false;
  ensureDir(hooksDir);
  const hookPath = path.join(hooksDir, 'pre-push');
  const fallbackScript = path.join(paveHome, 'skills', 'main', 'scripts', 'boundary-scan.mjs').replace(/\\/g, '/');
  const content = [
    '#!/usr/bin/env sh',
    '# Managed by pave-ws setup / wt-new. Clean-side boundary pre-push guard.',
    'set -eu',
    'TOP="$(git rev-parse --show-toplevel)"',
    'if [ -f "$TOP/tools/pave/boundary-scan.mjs" ]; then',
    '  SCANNER="$TOP/tools/pave/boundary-scan.mjs"',
    `else`,
    `  SCANNER="${fallbackScript}"`,
    'fi',
    'exec node "$SCANNER" --pre-push --repo "$TOP"',
    ''
  ].join('\n');
  const changed = writeIfChanged(hookPath, content);
  try {
    fs.chmodSync(hookPath, 0o755);
  } catch {
    // Windows chmod is best-effort
  }
  return changed;
}

export function isWindows() {
  return process.platform === 'win32';
}

export function setUserEnvVarWindows(name, value) {
  if (!isWindows()) return false;
  const current = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', `[Environment]::GetEnvironmentVariable('${name}', 'User')`],
    { encoding: 'utf8', windowsHide: true }
  ).trim();
  if (current === value) return false;
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', `[Environment]::SetEnvironmentVariable('${name}', '${value.replace(/'/g, "''")}', 'User')`],
    { encoding: 'utf8', windowsHide: true }
  );
  return true;
}

export function ensureDirOnUserPathWindows(dirPath) {
  if (!isWindows()) return false;
  const current = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', `[Environment]::GetEnvironmentVariable('Path', 'User')`],
    { encoding: 'utf8', windowsHide: true }
  ).trim();
  const normTarget = path.resolve(dirPath).toLowerCase();
  const parts = current ? current.split(';').filter(Boolean) : [];
  if (parts.some((p) => path.resolve(p).toLowerCase() === normTarget)) {
    return false;
  }
  const next = [...parts, path.resolve(dirPath)].join(';');
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', `[Environment]::SetEnvironmentVariable('Path', '${next.replace(/'/g, "''")}', 'User')`],
    { encoding: 'utf8', windowsHide: true }
  );
  return true;
}
