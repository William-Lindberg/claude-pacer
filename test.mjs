// node test.mjs : checks the pacer against made-up data in a temporary folder. Never touches your real Claude files.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert';
import { spawnSync, spawn } from 'node:child_process';
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pacer-')), P = path.join(import.meta.dirname, 'pacer.mjs'), SF = path.join(T, 'settings.json');
const t0 = Date.parse('2026-01-05T10:00:00Z'), iso = (m) => new Date(t0 + m * 6e4).toISOString();
const env = (m) => ({ ...process.env, CLAUDE_CONFIG_DIR: T, PACER_DATA: path.join(T, 'd'), PACER_NOW: iso(m), CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' });
const run = (m, args, input = '', more = {}) => spawnSync(process.execPath, [P, ...args], { env: { ...env(m), ...more }, input, encoding: 'utf8', timeout: 20e3 });
const usage = (pct, at) => fs.writeFileSync(path.join(T, '.claude.json'), JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: t0 + at * 6e4, accountUuid: 'a', utilization: pct === null ? { five_hour: null } : { five_hour: { utilization: pct, resets_at: iso(300) } } } }));
const msg = (id, m, out) => JSON.stringify({ type: 'assistant', timestamp: iso(m), uuid: id + m, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 0, output_tokens: out } } }) + '\n';
const log = path.join(T, 'projects', 'p', 'a.jsonl'); fs.mkdirSync(path.dirname(log), { recursive: true });
const ask = (e) => JSON.stringify({ hook_event_name: e });

usage(50, 150); assert.match(run(150, ['status']).stdout, /about 50%[\s\S]*on pace/);
assert.equal(run(150, ['hook'], ask('PreToolUse')).stdout, '', 'on pace: no wait');
assert.equal(run(150, ['hook'], ask('UserPromptSubmit')).stdout, '');
usage(80, 150); assert.match(run(150, ['status']).stdout, /faster than the time/);
assert.match(run(150, ['hook'], ask('UserPromptSubmit')).stdout, /additionalContext/);
assert.equal(run(150, ['hook'], ask('UserPromptSubmit'), { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }).stdout, '', 'other programs are left alone');
assert.equal(run(150, ['hook'], ask('PreToolUse'), { PACER_CHILD: '1' }).stdout, '');
// estimate since the last exact figure; a reply logged twice counts once; a half-written line is kept for later
fs.writeFileSync(log, msg('x', 60, 1000) + msg('x', 60, 1000) + msg('y', 140, 1000) + msg('y', 140, 1000)); fs.utimesSync(log, new Date(iso(140)), new Date(iso(140)));
usage(20, 100); assert.match(run(150, ['status']).stdout, /about 40%/);
const z = msg('z', 145, 1000); fs.appendFileSync(log, z.slice(0, 50)); assert.match(run(150, ['status']).stdout, /about 40%/);
fs.appendFileSync(log, z.slice(50)); assert.match(run(150, ['status']).stdout, /about 60%/);
// after the reset
assert.match(run(310, ['status']).stdout, /new 5 hours starts/);
fs.appendFileSync(log, msg('n', 320, 1000)); assert.match(run(330, ['status']).stdout, /about 20%[\s\S]* 3%/);
// no percentage (other kinds of account), broken or missing files: never in the way
usage(null, 0); assert.equal(run(150, ['hook'], ask('PreToolUse')).status, 0); assert.match(run(150, ['status']).stdout, /not saved/);
fs.writeFileSync(path.join(T, '.claude.json'), '{oops'); assert.equal(run(150, ['hook'], ask('PreToolUse')).status, 0);
assert.equal(run(150, ['hook'], 'not json').status, 0);
// on / off keeps everything else in the settings
const other = { model: 'opus', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine.exe' }] }] } };
fs.writeFileSync(SF, JSON.stringify(other)); run(150, ['on']); run(150, ['on']);
const s = JSON.parse(fs.readFileSync(SF)); assert.equal(s.hooks.PreToolUse.length, 2); assert.equal(s.hooks.UserPromptSubmit.length, 1); assert.equal(s.model, 'opus');
// a waiting step is let go the moment it is turned off
usage(80, 150);
const w = spawn(process.execPath, [P, 'hook'], { env: env(150) }); let got = ''; w.stdout.on('data', (d) => (got += d)); w.stdin.end(ask('PreToolUse'));
await new Promise((r) => setTimeout(r, 2500)); assert.equal(w.exitCode, null, 'it waits');
const t = Date.now(); run(150, ['off']); await new Promise((r) => (w.exitCode !== null ? r() : w.on('exit', r)));
assert.ok(Date.now() - t < 4000); assert.match(got, /waited \d+ seconds/);
assert.deepEqual(JSON.parse(fs.readFileSync(SF)), other, 'off leaves settings exactly as before');
fs.writeFileSync(SF, '{bad'); assert.equal(run(150, ['on']).status, 1); assert.equal(fs.readFileSync(SF, 'utf8'), '{bad');
fs.rmSync(T, { recursive: true, force: true }); console.log('All checks passed.');
