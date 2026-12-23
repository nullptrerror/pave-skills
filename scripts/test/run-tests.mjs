#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { claimComment } from '../wt-new.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const PAVE_WS = path.join(REPO_ROOT, 'scripts', 'pave-ws.mjs');
const BOUNDARY_SCAN = path.join(REPO_ROOT, 'scripts', 'boundary-scan.mjs');
const NEUTRAL_CHECK = path.join(REPO_ROOT, 'scripts', 'neutral-check.mjs');

function runNode(script, args, opts = {}) {
  const env = { ...process.env };
  if (opts.clearBoundaryEnv) {
    delete env.BOUNDARY_PATTERNS;
    delete env.PAVE_BOUNDARY_DENYLIST;
  }
  Object.assign(env, opts.env || {});
  return spawnSync(process.execPath, [script, ...args], {
    cwd: opts.cwd || REPO_ROOT,
    env,
    input: opts.input,
    encoding: 'utf8',
    windowsHide: true
  });
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `pave-test-${prefix}-`));
}

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}\n${err.stack || err.message}`);
    process.exitCode = 1;
  }
}

// 1. boundary-scan fails closed with no patterns
test('boundary-scan fails closed without patterns', () => {
  const r = runNode(BOUNDARY_SCAN, ['--text'], { input: 'clean text', clearBoundaryEnv: true });
  assert.equal(r.status, 2, `expected exit 2, got ${r.status}: ${r.stderr}`);
});

// 2. boundary-scan word boundaries, hit detection, and zero pattern leakage
test('boundary-scan respects word boundaries and never prints pattern', () => {
  const patterns = '\\bFOOBAR\\b\n\\bfoo_\n';
  const clean = runNode(BOUNDARY_SCAN, ['--text'], {
    input: 'package space compact impact foobarred\n',
    clearBoundaryEnv: true,
    env: { BOUNDARY_PATTERNS: patterns }
  });
  assert.equal(clean.status, 0, `expected 0 on clean text, got ${clean.status}: ${clean.stderr}`);

  const dirty = runNode(BOUNDARY_SCAN, ['--text'], {
    input: 'line 1 ok\nline 2 has FOOBAR inside\n',
    clearBoundaryEnv: true,
    env: { BOUNDARY_PATTERNS: patterns }
  });
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /stdin:2/);
  assert.ok(!dirty.stderr.includes('FOOBAR'), 'must never leak matched term or pattern');
});

// 3. boundary-scan catches deleted-in-later-commit term in --commits and --pre-push
test('boundary-scan catches term committed then deleted in later commit', () => {
  const tmp = makeTempDir('boundary-git');
  try {
    const bare = path.join(tmp, 'remote.git');
    const work = path.join(tmp, 'work');
    fs.mkdirSync(bare, { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    git(['init', '--bare', bare], tmp);
    git(['init', '-b', 'main'], work);
    git(['config', 'user.name', 'Tester'], work);
    git(['config', 'user.email', 'tester@example.com'], work);
    git(['remote', 'add', 'origin', bare], work);

    fs.writeFileSync(path.join(work, 'doc.txt'), 'clean start\n');
    git(['add', 'doc.txt'], work);
    git(['commit', '-m', 'chore: init'], work);
    git(['push', '-u', 'origin', 'main'], work);

    // Feature branch: commit 1 plants forbidden term, commit 2 deletes it
    git(['checkout', '-b', 'feat/planted-check'], work);
    fs.writeFileSync(path.join(work, 'doc.txt'), 'contains SECRETTERM here\n');
    git(['add', 'doc.txt'], work);
    git(['commit', '-m', 'feat: add doc'], work);

    fs.writeFileSync(path.join(work, 'doc.txt'), 'clean again\n');
    git(['add', 'doc.txt'], work);
    git(['commit', '-m', 'fix: remove doc line'], work);

    const patterns = '\\bSECRETTERM\\b\n';
    // Tree is clean now, but commit history must fail!
    const treeRes = runNode(BOUNDARY_SCAN, ['--tree', work], {
      clearBoundaryEnv: true,
      env: { BOUNDARY_PATTERNS: patterns }
    });
    assert.equal(treeRes.status, 0);

    const commitsRes = runNode(BOUNDARY_SCAN, ['--commits', 'origin/main..HEAD', '--repo', work], {
      clearBoundaryEnv: true,
      env: { BOUNDARY_PATTERNS: patterns }
    });
    assert.equal(commitsRes.status, 1, 'expected --commits to catch deleted term');
    assert.ok(!commitsRes.stderr.includes('SECRETTERM'), 'must not leak pattern');

    const headSha = git(['rev-parse', 'HEAD'], work);
    const prePushInput = `refs/heads/feat/planted-check ${headSha} refs/heads/feat/planted-check 0000000000000000000000000000000000000000\n`;
    const prePushRes = runNode(BOUNDARY_SCAN, ['--pre-push', '--repo', work], {
      input: prePushInput,
      clearBoundaryEnv: true,
      env: { BOUNDARY_PATTERNS: patterns }
    });
    assert.equal(prePushRes.status, 1, 'expected --pre-push to refuse push');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 4. neutral-check refuses planted tool name in core and passes on clean core
test('neutral-check passes on pave-skills core and refuses planted tool name', () => {
  const selfRes = runNode(NEUTRAL_CHECK, ['--repo', REPO_ROOT]);
  assert.equal(selfRes.status, 0, `expected neutral-check to pass on repo: ${selfRes.stderr}`);

  const tmp = makeTempDir('neutral');
  try {
    fs.mkdirSync(path.join(tmp, 'rules'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'rules', 'sample.md'), 'Use Claude Code for this.\n');
    const badRes = runNode(NEUTRAL_CHECK, ['--repo', tmp, '--terms', path.join(REPO_ROOT, 'lint', 'tool-terms.txt')]);
    assert.equal(badRes.status, 1, 'expected neutral-check to fail on tool name');
    assert.match(badRes.stderr, /rules\/sample\.md:1/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 5. skills-index validates 6-key frontmatter and rejects disallowed keys
test('skills-index validates frontmatter and rejects disallowed keys', () => {
  const tmp = makeTempDir('skills-idx');
  try {
    fs.mkdirSync(path.join(tmp, 'skills', 'bad-skill'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'skills', 'bad-skill', 'SKILL.md'),
      '---\nname: bad-skill\ndescription: Test.\ndisable-model-invocation: true\n---\n# Bad\n'
    );
    const badRes = runNode(PAVE_WS, ['skills-index', '--check', '--repo', tmp], { env: { CI: '1' } });
    assert.equal(badRes.status, 1, 'expected skills-index to reject extra frontmatter key');
    assert.match(badRes.stderr, /disallowed frontmatter key/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 6. sync-rules idempotency and --check drift detection
test('sync-rules is idempotent and detects drift', () => {
  const tmp = makeTempDir('sync-rules');
  try {
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), '# Demo repo\n\nRepo rule.\n');
    const r1 = runNode(PAVE_WS, ['sync-rules', '--repo', tmp, '--skills-root', REPO_ROOT]);
    assert.equal(r1.status, 0, r1.stderr);
    const after1 = fs.readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8');

    const r2 = runNode(PAVE_WS, ['sync-rules', '--repo', tmp, '--skills-root', REPO_ROOT]);
    assert.equal(r2.status, 0, r2.stderr);
    const after2 = fs.readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8');
    assert.equal(after1, after2);

    const chk = runNode(PAVE_WS, ['sync-rules', '--check', '--repo', tmp, '--skills-root', REPO_ROOT]);
    assert.equal(chk.status, 0, chk.stderr);
    assert.ok(fs.existsSync(path.join(tmp, 'tools', 'pave', 'boundary-scan.mjs')));

    // Introduce drift
    fs.appendFileSync(path.join(tmp, 'tools', 'pave', 'tool-terms.txt'), '\n# drift\n');
    const chkBad = runNode(PAVE_WS, ['sync-rules', '--check', '--repo', tmp, '--skills-root', REPO_ROOT]);
    assert.equal(chkBad.status, 1, 'expected drift check to fail');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 7. setup, wt-new, wt-list, wt-done lifecycle & idempotency
test('setup, wt-new, handoff, claim refusal, and wt-done idempotency', () => {
  const tmp = makeTempDir('ws-lifecycle');
  try {
    const bare = path.join(tmp, 'bare-core.git');
    const ws = path.join(tmp, 'ws');
    const coreMain = path.join(ws, 'core', 'main');
    fs.mkdirSync(bare, { recursive: true });
    fs.mkdirSync(coreMain, { recursive: true });
    git(['init', '--bare', bare], tmp);
    git(['init', '-b', 'main'], coreMain);
    git(['config', 'user.name', 'Tester'], coreMain);
    git(['config', 'user.email', 'tester@example.com'], coreMain);
    git(['remote', 'add', 'origin', bare], coreMain);
    fs.writeFileSync(path.join(coreMain, '.gitignore'), '.pave/\n');
    fs.writeFileSync(path.join(coreMain, 'README.md'), '# Core\n');
    git(['add', '.'], coreMain);
    git(['commit', '-m', 'docs: init'], coreMain);
    git(['push', '-u', 'origin', 'main'], coreMain);

    // setup twice -> identical state
    const s1 = runNode(PAVE_WS, ['setup', '--pave-home', ws, '--skills-root', REPO_ROOT, '--no-env', '--no-clone', '--no-install']);
    assert.equal(s1.status, 0, s1.stderr);
    const wsJson1 = fs.readFileSync(path.join(ws, 'workspace.json'), 'utf8');
    const wsAgents1 = fs.readFileSync(path.join(ws, 'AGENTS.md'), 'utf8');

    const s2 = runNode(PAVE_WS, ['setup', '--pave-home', ws, '--skills-root', REPO_ROOT, '--no-env', '--no-clone', '--no-install']);
    assert.equal(s2.status, 0, s2.stderr);
    assert.equal(fs.readFileSync(path.join(ws, 'workspace.json'), 'utf8'), wsJson1);
    assert.equal(fs.readFileSync(path.join(ws, 'AGENTS.md'), 'utf8'), wsAgents1);
    assert.ok(fs.existsSync(path.join(ws, 'bin', 'pave-ws.cmd')));
    assert.ok(fs.existsSync(path.join(coreMain, '.git', 'hooks', 'pre-push')));

    // wt-new creates worktree; second run by same claimant returns identical path
    const w1 = runNode(PAVE_WS, ['wt-new', 'core', '42', 'demo-task', 'feat', '--pave-home', ws, '--claimant', 'agent-a', '--no-gh']);
    assert.equal(w1.status, 0, w1.stderr);
    const wtPath = w1.stdout.trim();
    assert.ok(fs.existsSync(path.join(wtPath, '.pave', 'task.md')));

    // Simulate unfinished setup stage and confirm re-run resumes it
    const taskFile = path.join(wtPath, '.pave', 'task.md');
    fs.writeFileSync(taskFile, fs.readFileSync(taskFile, 'utf8').replace('- [x] ready', '- [ ] ready'));
    const w2 = runNode(PAVE_WS, ['wt-new', 'core', '42', 'demo-task', 'feat', '--pave-home', ws, '--claimant', 'agent-a', '--no-gh']);
    assert.equal(w2.status, 0, w2.stderr);
    assert.equal(w2.stdout.trim(), wtPath);
    assert.match(fs.readFileSync(taskFile, 'utf8'), /- \[x\] ready/);

    // Second claim by another claimant is refused
    const wConflict = runNode(PAVE_WS, ['wt-new', 'core', '42', 'demo-task', 'feat', '--pave-home', ws, '--claimant', 'agent-b', '--no-gh']);
    assert.equal(wConflict.status, 1, 'expected conflicting claim to be refused');

    // Handoff transfers claim to agent-b
    const wHandoff = runNode(PAVE_WS, ['wt-new', 'core', '42', 'demo-task', 'feat', '--pave-home', ws, '--claimant', 'agent-b', '--handoff', '--no-gh']);
    assert.equal(wHandoff.status, 0, wHandoff.stderr);
    assert.equal(wHandoff.stdout.trim(), wtPath);
    assert.match(fs.readFileSync(taskFile, 'utf8'), /`agent-b`/);

    // wt-list shows the worktree
    const list1 = runNode(PAVE_WS, ['wt-list', '--pave-home', ws, '--no-gh', '--json']);
    assert.equal(list1.status, 0, list1.stderr);
    const items = JSON.parse(list1.stdout);
    assert.equal(items.length, 1);
    assert.equal(items[0].claim, 'agent-b');

    // wt-done refuses when CWD is inside target worktree
    const doneInside = runNode(PAVE_WS, ['wt-done', 'core', '42-demo-task', '--pave-home', ws, '--no-gh'], { cwd: wtPath });
    assert.equal(doneInside.status, 1, 'expected wt-done inside target worktree to refuse');

    // wt-done refuses dirty worktree
    fs.writeFileSync(path.join(wtPath, 'dirty.txt'), 'uncommitted\n');
    const doneDirty = runNode(PAVE_WS, ['wt-done', 'core', '42-demo-task', '--pave-home', ws, '--no-gh'], { cwd: ws });
    assert.equal(doneDirty.status, 1, 'expected wt-done on dirty worktree to refuse');

    // wt-done refuses unpushed commit
    git(['add', 'dirty.txt'], wtPath);
    git(['commit', '-m', 'feat: unpushed'], wtPath);
    const doneUnpushed = runNode(PAVE_WS, ['wt-done', 'core', '42-demo-task', '--pave-home', ws, '--no-gh'], { cwd: ws });
    assert.equal(doneUnpushed.status, 1, 'expected wt-done on unpushed commit to refuse');

    // Reset branch to origin/main and remove cleanly
    git(['reset', '--hard', 'origin/main'], wtPath);
    const doneOk1 = runNode(PAVE_WS, ['wt-done', 'core', '42-demo-task', '--pave-home', ws, '--no-gh'], { cwd: ws });
    assert.equal(doneOk1.status, 0, doneOk1.stderr);
    assert.ok(!fs.existsSync(wtPath));

    // wt-done run a second time does nothing and exits 0
    const doneOk2 = runNode(PAVE_WS, ['wt-done', 'core', '42-demo-task', '--pave-home', ws, '--no-gh'], { cwd: ws });
    assert.equal(doneOk2.status, 0, doneOk2.stderr);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 8. adapters generate cleanly, map invocation, isolate lanes, and pass --check
test('adapters generate for all tools, map invocation keys, and pass --check', () => {
  const tmp = makeTempDir('adapt');
  try {
    fs.mkdirSync(path.join(tmp, 'agent-skills', 'fixture-user'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'agent-skills', 'fixture-user', 'SKILL.md'),
      '---\nname: fixture-user\ndescription: "Only when the user asks for it by name: Fixture skill."\nmetadata:\n  invocation: user\n---\n# Fixture\n'
    );

    const a1 = runNode(PAVE_WS, ['adapt', 'all', '--repo', tmp, '--skills-root', REPO_ROOT]);
    assert.equal(a1.status, 0, a1.stderr);

    // Check shared .agents/skills/ has both shared and repo skills + openai.yaml for user skills
    assert.ok(fs.existsSync(path.join(tmp, '.agents', 'skills', 'worktree', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(tmp, '.agents', 'skills', 'orchestrate', 'agents', 'openai.yaml')));
    assert.ok(!fs.existsSync(path.join(tmp, '.agents', 'skills', 'worktree', 'agents', 'openai.yaml')));
    assert.ok(fs.existsSync(path.join(tmp, '.agents', 'skills', 'fixture-user', 'agents', 'openai.yaml')));

    // Check Claude adapter outputs: CLAUDE.md, .claude/settings.json, repo skill with disable-model-invocation, NO duplicate shared skills
    assert.equal(fs.readFileSync(path.join(tmp, 'CLAUDE.md'), 'utf8').trim(), '@AGENTS.md');
    const claudeSettings = JSON.parse(fs.readFileSync(path.join(tmp, '.claude', 'settings.json'), 'utf8'));
    assert.equal(claudeSettings.enabledPlugins['pave@pave-skills'], true);
    const claudeFixture = fs.readFileSync(path.join(tmp, '.claude', 'skills', 'fixture-user', 'SKILL.md'), 'utf8');
    assert.match(claudeFixture, /disable-model-invocation: true/);
    assert.ok(!fs.existsSync(path.join(tmp, '.claude', 'skills', 'worktree')), 'shared skills must not duplicate into .claude/skills/');

    // Check Codex-only config
    assert.ok(fs.existsSync(path.join(tmp, '.codex', 'config.toml')));

    // Check --check passes for every tool and all
    for (const t of ['claude', 'codex', 'agy', 'all']) {
      const chk = runNode(PAVE_WS, ['adapt', t, '--check', '--repo', tmp, '--skills-root', REPO_ROOT]);
      assert.equal(chk.status, 0, `adapt ${t} --check failed: ${chk.stderr}`);
    }

    // Drift detection
    fs.appendFileSync(path.join(tmp, 'CLAUDE.md'), '\n# drift\n');
    const drift = runNode(PAVE_WS, ['adapt', 'claude', '--check', '--repo', tmp, '--skills-root', REPO_ROOT]);
    assert.equal(drift.status, 1, 'expected claude drift check to fail');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 9. the issue comment, which can be public, does not name the account or the computer
test('wt-new leaves the account and computer name out of the issue comment', () => {
  const local = `${os.userInfo().username}@${os.hostname()}`;
  assert.equal(claimComment(local, 'fix/42-demo'), 'Claimed on branch `fix/42-demo`.');
  assert.equal(claimComment('agent-a', 'fix/42-demo'), 'Claimed by `agent-a` on branch `fix/42-demo`.');
});

if (!process.exitCode) {
  console.log(`All ${passed} tests passed.`);
}
