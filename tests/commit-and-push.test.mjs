// Run: node --test tests/commit-and-push.test.mjs   (real git, local repositories only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { repoRoot } from './support.mjs';

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
const ident = (cwd, name) => { git(cwd, 'config', 'user.name', name); git(cwd, 'config', 'user.email', `${name}@example.com`); };
const entry = { slug: 'notely', name: 'Notely', repo: 'KayzR1/notely', url: 'https://github.com/KayzR1/notely', live: null, website: 'Notely texts you the night before something is due.', readme: 'texts you the night before something is due.' };

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  const runner = path.join(base, 'runner'), remote = path.join(base, 'remote.git'), admin = path.join(base, 'admin');
  fs.cpSync(repoRoot, runner, { recursive: true, filter: (p) => !/[\\/](\.git|node_modules|tests)([\\/]|$)/.test(p) });
  git(base, 'init', '-q', '--bare', '-b', 'main', remote);
  git(runner, 'init', '-q', '-b', 'main'); ident(runner, 'runner'); git(runner, 'add', '-A'); git(runner, 'commit', '-q', '-m', 'start');
  git(runner, 'remote', 'add', 'origin', remote); git(runner, 'push', '-q', '-u', 'origin', 'main');
  git(base, 'clone', '-q', remote, admin); ident(admin, 'admin');
  return { runner, admin, remote };
}
test('a save from /admin while the sync runs is kept, and the new project still lands', () => {
  const { runner, admin, remote } = setup();
  // the sync has prepared its changes, but you save in /admin before it pushes
  const addedFile = path.join(runner, '..', 'added.json'); fs.writeFileSync(addedFile, JSON.stringify([entry]));
  execFileSync('node', ['scripts/apply-added.mjs', addedFile], { cwd: runner }); execFileSync('node', ['scripts/build.mjs'], { cwd: runner });
  const pj = path.join(admin, 'projects.json'); fs.writeFileSync(pj, fs.readFileSync(pj, 'utf8').replace('"name": "Ember"', '"name": "Ember (my edit)"'));
  git(admin, 'commit', '-qam', 'Edit projects'); git(admin, 'push', '-q', 'origin', 'main');
  const out = execFileSync('bash', ['scripts/commit-and-push.sh'], { cwd: runner, encoding: 'utf8', env: { ...process.env, ADDED_FILE: addedFile } });
  assert.match(out, /Push rejected/); assert.match(out, /Pushed\./);
  const check = path.join(runner, '..', 'check'); git(runner, 'clone', '-q', remote, check);
  const data = JSON.parse(fs.readFileSync(path.join(check, 'projects.json'), 'utf8'));
  assert.equal(data.projects.find((p) => p.slug === 'ember').name, 'Ember (my edit)'); // your save survived
  assert.equal(data.projects.at(-1).slug, 'notely'); assert.equal(data.projects.at(-1).new, true); assert.ok(data.known.includes('KayzR1/notely'));
  const html = fs.readFileSync(path.join(check, 'projects.html'), 'utf8');
  assert.match(html, /Ember \(my edit\)/); assert.match(html, /id="notely"/);
  assert.deepEqual(git(check, 'log', '--format=%s').split('\n'), ['Add new projects from GitHub', 'Edit projects', 'start']); // one straight line, nothing forced
});

test('if you hid the project before the sync pushed, it is not added back', () => {
  const { runner, admin, remote } = setup();
  const addedFile = path.join(runner, '..', 'added.json'); fs.writeFileSync(addedFile, JSON.stringify([entry]));
  execFileSync('node', ['scripts/apply-added.mjs', addedFile], { cwd: runner }); execFileSync('node', ['scripts/build.mjs'], { cwd: runner });
  const pj = path.join(admin, 'projects.json'); const d = JSON.parse(fs.readFileSync(pj, 'utf8')); d.known.push('KayzR1/notely'); fs.writeFileSync(pj, JSON.stringify(d, null, 2) + '\n');
  git(admin, 'commit', '-qam', 'Edit projects'); git(admin, 'push', '-q', 'origin', 'main');
  execFileSync('bash', ['scripts/commit-and-push.sh'], { cwd: runner, encoding: 'utf8', env: { ...process.env, ADDED_FILE: addedFile } });
  const check = path.join(runner, '..', 'check'); git(runner, 'clone', '-q', remote, check);
  assert.ok(!JSON.parse(fs.readFileSync(path.join(check, 'projects.json'), 'utf8')).projects.some((p) => p.slug === 'notely'));
});

test('nothing to commit: says so and succeeds', () => {
  const { runner } = setup();
  assert.match(execFileSync('bash', ['scripts/commit-and-push.sh'], { cwd: runner, encoding: 'utf8' }), /No changes\./);
});

test('apply-added is safe to run twice', () => {
  const { runner } = setup();
  const addedFile = path.join(runner, '..', 'added.json'); fs.writeFileSync(addedFile, JSON.stringify([entry]));
  execFileSync('node', ['scripts/apply-added.mjs', addedFile], { cwd: runner }); const once = fs.readFileSync(path.join(runner, 'projects.json'), 'utf8');
  assert.match(execFileSync('node', ['scripts/apply-added.mjs', addedFile], { cwd: runner, encoding: 'utf8' }), /Nothing to re-apply/);
  assert.equal(fs.readFileSync(path.join(runner, 'projects.json'), 'utf8'), once);
});
