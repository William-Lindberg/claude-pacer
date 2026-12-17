// Claude Pacer: spreads your Claude 5-hour limit over the whole 5 hours.
// It reads files Claude Code already keeps on this computer and asks Claude Code itself for the exact percentage
// (the free /usage command). It never reads your login and sends nothing anywhere else.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const HOME = os.homedir();
const CDIR = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
const ACCOUNT = process.env.CLAUDE_CONFIG_DIR ? path.join(CDIR, '.claude.json') : path.join(HOME, '.claude.json');
const DATA = process.env.PACER_DATA || path.join(HERE, 'data');
const SETTINGS = path.join(CDIR, 'settings.json');
const H5 = 5 * 3600e3, MIN = 60e3;
const DEFAULTS = { headStartPercent: 8, finishAtPercent: 97, longestWaitMinutes: 4, longestWaitWhenFarAheadMinutes: 15, farAheadPoints: 10 };

const now = () => (process.env.PACER_NOW ? Date.parse(process.env.PACER_NOW) : Date.now());
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return d; } };
function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const t = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(t, JSON.stringify(v, null, 2));
  for (let i = 0; ; i++) {
    try { return fs.renameSync(t, f); } catch (e) { if (i > 4) { try { fs.unlinkSync(t); } catch {} throw e; } Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40); }
  }
}
export function config() {
  const c = { ...DEFAULTS }, own = readJson(path.join(HERE, 'settings.json'), {});
  for (const k of Object.keys(c)) if (Number.isFinite(own[k]) && own[k] >= 0) c[k] = own[k];
  c.finishAtPercent = Math.min(100, Math.max(10, c.finishAtPercent));
  c.headStartPercent = Math.min(c.finishAtPercent - 1, c.headStartPercent);
  c.longestWaitMinutes = Math.min(50, c.longestWaitMinutes);
  c.longestWaitWhenFarAheadMinutes = Math.min(50, c.longestWaitWhenFarAheadMinutes);
  return c;
}

/* ---- how heavy each reply was. Only the proportions matter: the scale is worked out from your real percentage. ---- */
const WEIGHT = { fable: [8, 40, 0.2], mythos: [8, 40, 0.2], opus: [4, 20, 0.2], sonnet: [2, 10, 0.1], haiku: [0.1, 0.5, 0.01] };
export function units(model, u) {
  const [i, o, r] = WEIGHT[Object.keys(WEIGHT).find((k) => String(model).includes(k))] || WEIGHT.opus;
  const w = u.cache_creation_input_tokens || 0, h = Math.min(w, (u.cache_creation || {}).ephemeral_1h_input_tokens || 0);
  return ((u.input_tokens || 0) * i + (u.output_tokens || 0) * o + (u.cache_read_input_tokens || 0) * r + h * i * 2 + (w - h) * i * 1.25) / 1e6;
}

/* ---- read only what is new in Claude's logs since last time ---- */
function* logs(dir, since) {
  let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of list) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* logs(p, since);
    else if (e.name.endsWith('.jsonl')) { try { const s = fs.statSync(p); if (s.mtimeMs >= since) yield [p, s.size]; } catch {} }
  }
}
function scan(t) {
  const f = path.join(DATA, 'logs.json'), old = readJson(f, {}), next = {}, cut = t - H5 - 60 * MIN;
  for (const [p, size] of logs(path.join(CDIR, 'projects'), cut)) {
    let r = old[p]; if (!r || r.at > size) r = { at: 0, sum: {}, ids: {} };
    if (size > r.at) {
      const fd = fs.openSync(p, 'r'), buf = Buffer.alloc(4 << 20); let rest = Buffer.alloc(0), pos = r.at;
      try {
        for (let n; (n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos)) > 0;) {
          pos += n; let b = Buffer.concat([rest, buf.subarray(0, n)]), s = 0, e;
          while ((e = b.indexOf(10, s)) >= 0) { if (b.indexOf('"usage"', s) < e) line(r, b.subarray(s, e), cut); s = e + 1; }
          rest = Buffer.from(b.subarray(s)); r.at = pos - rest.length;
        }
      } finally { fs.closeSync(fd); }
    }
    for (const m of Object.keys(r.sum)) if (+m * MIN < cut) delete r.sum[m];
    r.ids = Object.fromEntries(Object.entries(r.ids).slice(-40));
    next[p] = r;
  }
  try { writeJson(f, next); } catch {}
  return Object.values(next).map((r) => r.sum);
}
function line(r, raw, cut) {
  if (raw.indexOf('"usage"') < 0) return;
  let j; try { j = JSON.parse(raw.toString('utf8')); } catch { return; }
  const m = j.message, t = Date.parse(j.timestamp);
  if (j.type !== 'assistant' || !m || !m.usage || !(t >= cut)) return;
  const id = m.id || j.uuid, u = units(m.model, m.usage), k = Math.floor(t / MIN), was = r.ids[id];
  if (was) { if (u <= was[1]) return; r.sum[was[0]] -= was[1]; } // one reply is logged several times; count it once
  r.sum[k] = (r.sum[k] || 0) + u; r.ids[id] = [k, u];
}
const total = (sums, a, b) => sums.reduce((x, s) => x + Object.entries(s).reduce((y, [m, v]) => (+m * MIN >= a && +m * MIN < b ? y + v : y), 0), 0);

/* ---- ask Claude Code for the exact percentage (its own /usage command: no tokens used) ---- */
function claudeProgram() {
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude', list = [process.env.PACER_CLAUDE, process.env.CLAUDE_CODE_EXECPATH];
  for (const d of (process.env.PATH || '').split(path.delimiter)) if (d) list.push(path.join(d, exe));
  list.push(path.join(HOME, '.local', 'bin', exe));
  for (const d of ['.vscode', '.vscode-insiders', '.cursor', '.windsurf']) {
    try {
      const x = path.join(HOME, d, 'extensions');
      const v = fs.readdirSync(x).filter((n) => n.startsWith('anthropic.claude-code-')).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      for (const n of v) list.push(path.join(x, n, 'resources', 'native-binary', exe));
    } catch {}
  }
  return list.find((p) => p && fs.existsSync(p) && !/\.(js|mjs|cmd)$/.test(p));
}
export function refresh(maxAge = 3 * MIN) {
  const cached = (readJson(ACCOUNT, {}).cachedUsageUtilization || {}).fetchedAtMs || 0, f = path.join(DATA, 'refresh.json'), last = readJson(f, {});
  if (process.env.PACER_NOW || last.notFree || now() - cached < maxAge || now() - (last.at || 0) < Math.min(maxAge, MIN)) return;
  const exe = claudeProgram(); if (!exe) return;
  fs.mkdirSync(DATA, { recursive: true });
  try { writeJson(f, { at: now() }); } catch { return; }
  const r = spawnSync(exe, ['-p', '/usage', '--model', 'haiku', '--output-format', 'json', '--no-session-persistence'], { cwd: DATA, env: { ...process.env, PACER_CHILD: '1' }, input: '', timeout: 25e3, windowsHide: true, encoding: 'utf8' });
  let j; try { j = JSON.parse(r.stdout); } catch { return; }
  if (j.total_cost_usd > 0) writeJson(f, { at: now(), notFree: true }); // an older Claude that doesn't know /usage: don't ask again
}

/* ---- where are we now? ---- */
export function measure() {
  try { refresh(); } catch {}
  const t = now(), acc = readJson(ACCOUNT, {}), c = acc.cachedUsageUtilization, w = c && c.utilization && c.utilization.five_hour;
  if (!w || !w.resets_at) return { ok: false, why: 'Claude has not saved a 5-hour percentage on this computer yet.' };
  const real = Number(w.utilization_precise ?? w.utilization) || 0, sums = scan(t), calF = path.join(DATA, 'scale.json');
  let end = Date.parse(w.resets_at), start = end - H5, fetched = c.fetchedAtMs, scale = readJson(calF, {}), used;
  const who = String(c.accountUuid || '');
  if (scale.who !== who) scale = { who };
  if (t < end) {
    const before = total(sums, start, fetched);
    if (real >= 1 && before > 0) { scale.perUnit = real / before; try { writeJson(calF, scale); } catch {} }
    used = real + total(sums, fetched, t + MIN) * (scale.perUnit || 0);
  } else { // that window is over; a new one starts with the first reply after it
    const first = Math.min(...sums.flatMap((s) => Object.entries(s).filter(([m, v]) => +m * MIN >= end && v > 0).map(([m]) => +m * MIN)));
    if (!Number.isFinite(first)) return { ok: true, fresh: true, used: 0, elapsed: 0, end: null, week: week(c) };
    start = first; end = start + H5; used = total(sums, start, t + MIN) * (scale.perUnit || 0);
  }
  return { ok: true, used: Math.min(100, used), real, fetched, elapsed: Math.max(0, Math.min(1, (t - start) / H5)), start, end, week: week(c), guess: fetched < t - 3 * MIN };
}
function week(c) { const w = c.utilization.seven_day; return w && Date.parse(w.resets_at) > now() ? { used: Number(w.utilization_precise ?? w.utilization) || 0, end: Date.parse(w.resets_at) } : null; }

/* ---- the pace line: a small head start, then a straight line to the end of the window ---- */
export function plan(m, c) {
  if (!m.ok || m.fresh) return { allowed: 100, wait: 0, ahead: 0 };
  const span = c.finishAtPercent - c.headStartPercent, allowed = c.headStartPercent + span * m.elapsed, ahead = m.used - allowed;
  if (ahead <= 0) return { allowed, wait: 0, ahead };
  const until = m.start + Math.min(1, (m.used - c.headStartPercent) / span) * H5;
  const most = (ahead > c.farAheadPoints ? c.longestWaitWhenFarAheadMinutes : c.longestWaitMinutes) * MIN;
  return { allowed, ahead, wait: Math.max(0, Math.min(until - now(), most)), until };
}

const pct = (x) => `${Math.round(x)}%`;
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const isOff = () => fs.existsSync(path.join(DATA, 'paused'));

async function hook() {
  if (process.env.PACER_CHILD) return;
  const inp = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'), c = config();
  if (isOff()) return;
  let m = measure(), p = plan(m, c);
  if (inp.hook_event_name === 'UserPromptSubmit') {
    if (p.ahead <= 0 || String(process.env.CLAUDE_CODE_ENTRYPOINT || '').startsWith('sdk')) return; // never touch other programs' prompts
    return out({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `Claude Pacer: about ${pct(m.used)} of the person's 5-hour Claude limit is used and ${pct(m.elapsed * 100)} of the time has passed. Prefer fewer, smaller steps and avoid optional subagents.` } });
  }
  if (inp.hook_event_name !== 'PreToolUse' || p.wait < 5000) return;
  const began = Date.now(), stop = began + p.wait; let check = began + 30e3;
  while (Date.now() < stop && !isOff()) {
    await new Promise((r) => setTimeout(r, Math.min(1000, stop - Date.now())));
    if (Date.now() > check) { check += 30e3; m = measure(); if (plan(m, c).wait === 0) break; }
  }
  const s = Math.round((Date.now() - began) / 1000);
  out({ systemMessage: `Claude Pacer waited ${s < 90 ? `${s} seconds` : `${Math.round(s / 60)} minutes`} so your limit lasts until ${clock(m.end)} (about ${pct(m.used)} used).` });
}
const out = (o) => process.stdout.write(JSON.stringify(o));

/* ---- turning it on and off ---- */
const mine = (h) => [h.command, ...(h.args || [])].some((x) => /[\\/]pacer\.mjs/.test(String(x)));
function strip(s) {
  for (const ev of Object.keys(s.hooks || {})) {
    if (!Array.isArray(s.hooks[ev])) continue;
    s.hooks[ev] = s.hooks[ev].map((g) => (Array.isArray(g.hooks) && g.hooks.some(mine) ? { ...g, hooks: g.hooks.filter((h) => !mine(h)) } : g)).filter((g) => !Array.isArray(g.hooks) || g.hooks.length);
    if (!s.hooks[ev].length) delete s.hooks[ev];
  }
  if (s.hooks && !Object.keys(s.hooks).length) delete s.hooks;
  return s;
}
export function hooksFor() {
  const h = (timeout, statusMessage) => [{ hooks: [{ type: 'command', command: process.execPath, args: [SELF, 'hook'], timeout, ...(statusMessage ? { statusMessage } : {}) }] }];
  return { PreToolUse: h(3300, 'Pacing your Claude usage'), UserPromptSubmit: h(30) };
}
function change(on) {
  let s = {};
  if (fs.existsSync(SETTINGS)) {
    const raw = fs.readFileSync(SETTINGS, 'utf8');
    try { s = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { throw new Error(`Claude's settings file has a mistake in it, so nothing was changed: ${SETTINGS}`); }
    fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(path.join(DATA, 'claude-settings-backup.json'), raw);
  }
  strip(s);
  if (on) { s.hooks = s.hooks || {}; for (const [ev, g] of Object.entries(hooksFor())) s.hooks[ev] = [...(s.hooks[ev] || []), ...g]; }
  writeJson(SETTINGS, s);
  const f = path.join(DATA, 'paused');
  if (on) fs.rmSync(f, { force: true }); else { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(f, 'off'); } // also frees a step that is waiting now
}
function status() {
  const s = readJson(SETTINGS, {}), on = !isOff() && Object.values(s.hooks || {}).flat().some((g) => (g.hooks || []).some(mine));
  const m = measure(), c = config(), p = plan(m, c), L = [`\n  Claude Pacer is ${on ? 'ON' : 'OFF'}\n`];
  if (!m.ok) L.push(`  ${m.why}`, '  Open Claude Code, look at its usage screen once, then try again.');
  else if (m.fresh) L.push('  Your last 5 hours are over. A new 5 hours starts with your next message.');
  else {
    const bar = (x) => '#'.repeat(Math.round(x / 4)).padEnd(25, '.');
    L.push(`  Limit used   [${bar(m.used)}] about ${pct(m.used)}`, `  Time passed  [${bar(m.elapsed * 100)}] ${pct(m.elapsed * 100)}   (resets at ${clock(m.end)})`, '');
    L.push(p.ahead > 0 ? `  You are using it faster than the time is passing. Back on pace around ${clock(p.until)}.` : '  You are on pace. Nothing is being slowed down.');
    if (m.guess) L.push(`  (Last exact figure: ${pct(m.real)} at ${clock(m.fetched)}. The rest is an estimate.)`);
  }
  if (m.week) L.push(`\n  This week: ${pct(m.week.used)} used, resets ${new Date(m.week.end).toLocaleString([], { weekday: 'long', hour: '2-digit', minute: '2-digit' })}.`);
  console.log(L.join('\n') + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const cmd = process.argv[2] || 'status';
  try {
    if (cmd === 'hook') await hook();
    else if (cmd === 'on' || cmd === 'off') { change(cmd === 'on'); status(); if (cmd === 'on') console.log('  Chats that are already open may need to be closed and opened again.\n'); }
    else status();
  } catch (e) {
    if (cmd === 'hook') process.exit(0); // never get in Claude's way
    console.log(`\n  ${e.message}\n`); process.exitCode = 1;
  }
}
