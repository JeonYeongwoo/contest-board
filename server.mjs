// 공모전·교육 모아보기 로컬 서버
// - index.html 을 http://127.0.0.1:5178 로 열어 준다
// - "자소서 초안 작성" 요청을 받으면 Codex CLI(ChatGPT 구독 로그인)를 화면 없이 실행해 결과를 돌려준다
// 실행: 실행.bat 더블클릭 (또는 node server.mjs)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (Number(process.versions.node.split('.')[0]) < 18) {
  console.error(`Node.js ${process.versions.node} 은(는) 너무 오래된 버전입니다. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요.`);
  process.exit(1);
}

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = 5178;
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const TOKEN = crypto.randomBytes(16).toString('hex'); // 이 페이지에서 온 요청인지 확인용
const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const UNAVAILABLE_FILE = path.join(DIR, 'codex-unavailable-models.json');
const MAX_JOBS = 2;
const JOB_TIMEOUT_MS = 20 * 60 * 1000;
let running = 0;

// ---------- npm (PATH 와 상관없이 지금 실행 중인 Node 옆의 npm 을 쓴다) ----------
function npmCli() {
  const base = path.dirname(process.execPath);
  return [path.join(base, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(base, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    .find((p) => fs.existsSync(p)) || null;
}

// ---------- Codex 찾기: npm 으로 설치한 codex.js, 없으면 PATH 의 codex 실행 파일 ----------
function findCodex() {
  const js = [];
  if (process.env.APPDATA) js.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js'));
  const cli = npmCli();
  if (cli) {
    try { js.push(path.join(execFileSync(process.execPath, [cli, 'root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(), '@openai', 'codex', 'bin', 'codex.js')); } catch {}
  }
  const found = js.find((p) => fs.existsSync(p));
  if (found) return { cmd: process.execPath, pre: [found] };
  const names = process.platform === 'win32' ? ['codex.exe'] : ['codex'];
  for (const dir of (process.env.PATH || '').split(path.delimiter).map((d) => d.replace(/^"|"$/g, '')).filter(Boolean)) {
    for (const n of names) { const p = path.join(dir, n); if (fs.existsSync(p)) return { cmd: p, pre: [] }; }
  }
  return null;
}
const CODEX = findCodex();

// ---------- 모델 목록 (Codex 캐시에서 읽고, 구독에서 막힌 모델은 제외) ----------
const readJson = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } };
function unavailable() { return new Set(readJson(UNAVAILABLE_FILE, [])); }
function markUnavailable(slug) {
  const s = unavailable(); s.add(slug);
  fs.writeFileSync(UNAVAILABLE_FILE, JSON.stringify([...s], null, 1));
}
// 생각 깊이(reasoning effort)는 모델마다 Codex가 알려 주는 값 그대로 쓴다
function models() {
  const cache = readJson(path.join(CODEX_HOME, 'models_cache.json'), {});
  const bad = unavailable();
  return (cache.models || [])
    .filter((m) => m.visibility === 'list' && m.slug && !bad.has(m.slug))
    .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
    .map((m) => ({
      slug: m.slug, name: m.display_name || m.slug, desc: m.description || '',
      efforts: (m.supported_reasoning_levels || []).filter((l) => l && l.effort).map((l) => ({ effort: l.effort, desc: l.description || '' })),
      defaultEffort: m.default_reasoning_level || '',
    }));
}
// Codex 를 이 PC에서 한 번도 안 돌려 모델 목록(models_cache.json)이 아직 없으면 Codex 기본값으로 실행한다.
// 한 번 실행하면 Codex 가 목록을 저장하므로 다음부터는 실제 모델 목록이 보인다.
const CODEX_DEFAULT = { slug: 'codex-default', name: 'Codex 기본값', desc: '', efforts: [{ effort: 'default', desc: '' }], defaultEffort: 'default' };
const modelList = () => { const l = models(); return l.length ? l : [CODEX_DEFAULT]; };
// 사용자의 Codex 설정(config.toml)에 적힌 기본 모델·생각 깊이
function codexDefaults() {
  let text = '';
  try { text = fs.readFileSync(path.join(CODEX_HOME, 'config.toml'), 'utf8'); } catch { return {}; }
  const top = text.split(/^\s*\[/m)[0];
  const get = (k) => { const m = top.match(new RegExp('^\\s*' + k + '\\s*=\\s*"([^"]*)"', 'm')); return m ? m[1] : ''; };
  return { model: get('model'), effort: get('model_reasoning_effort') };
}

// ---------- 예시 자소서 (fewshot 폴더의 .txt) ----------
function fewshot() {
  const dir = path.join(DIR, 'fewshot');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.txt')).sort()
    .map((f) => ({ file: f, name: f.replace(/\.txt$/i, ''), text: fs.readFileSync(path.join(dir, f), 'utf8').replace(/^﻿/, '').replace(/\r\n?/g, '\n').slice(0, 20000) }));
}

// ---------- 이 PC의 AI 대화 기록 (Claude Code · Codex) ----------
// 목록은 파일 앞·뒤 일부만 읽어서 만들고, 본문은 사용자가 고른 대화만 읽는다.
// 페이지에는 파일 경로 대신 id만 주고, 서버가 id → 파일을 기억한다.
const CLAUDE_PROJECTS = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const CODEX_SESSION_DIRS = [path.join(CODEX_HOME, 'sessions'), path.join(CODEX_HOME, 'archived_sessions')];
const sessionIndex = new Map(); // id -> { file, tool }
const hashId = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const oneLine = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);

function readPart(file, bytes, fromEnd) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size; const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, fromEnd ? size - len : 0);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}
const jsonLines = (text) => text.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
function walkJsonl(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walkJsonl(p, out); else if (d.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

// Claude Code 한 줄 → { role, text } (도구 호출·결과, 생각, 시스템 알림은 버림)
const CONTINUED = /^This session is being continued from a previous conversation/;
function ccMessage(o) {
  if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain || o.isMeta || !o.message) return null;
  const c = o.message.content;
  let text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n') : '';
  if (o.type === 'user') {
    text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
    if (/^\s*<(command-|local-command|bash-|task-notification|user-memory|ide_)/.test(text) || /^\s*Caveat: The messages below/.test(text)) return null;
  }
  text = text.trim();
  if (!text) return null;
  return { role: o.type === 'user' ? (CONTINUED.test(text) ? 'summary' : 'user') : 'assistant', text, at: o.timestamp };
}
// Codex 한 줄 → { role, text } (환경 정보·AGENTS.md 같은 자동 입력은 버림)
const CODEX_AUTO = /^\s*(<environment_context>|<user_instructions>|<permissions instructions>|<turn_aborted>|<collaboration_mode|<subagent|# AGENTS\.md)/;
function cxMessage(o) {
  if (o.type !== 'response_item' || !o.payload || o.payload.type !== 'message') return null;
  const role = o.payload.role;
  if (role !== 'user' && role !== 'assistant') return null;
  const text = (o.payload.content || []).filter((b) => b && (b.type === 'input_text' || b.type === 'output_text')).map((b) => b.text).join('\n').trim();
  if (!text || (role === 'user' && CODEX_AUTO.test(text))) return null;
  return { role, text, at: o.timestamp };
}

function listClaudeSessions() {
  if (!fs.existsSync(CLAUDE_PROJECTS)) return [];
  const out = [];
  for (const d of fs.readdirSync(CLAUDE_PROJECTS, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dir = path.join(CLAUDE_PROJECTS, d.name);
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      const file = path.join(dir, f);
      try {
        const st = fs.statSync(file); if (st.size < 500) continue;
        const head = jsonLines(readPart(file, 256 * 1024)); const tail = jsonLines(readPart(file, 64 * 1024, true));
        const cwd = (head.find((o) => o.cwd) || tail.find((o) => o.cwd) || {}).cwd; if (!cwd) continue;
        const titled = [...tail].reverse().find((o) => o.type === 'custom-title' && o.customTitle) || head.find((o) => o.type === 'custom-title' && o.customTitle);
        const first = head.map(ccMessage).find((m) => m && m.role === 'user');
        if (!first && !titled) continue;
        out.push({ tool: 'Claude Code', file, cwd, title: titled ? titled.customTitle : first.text, start: (head.find((o) => o.timestamp) || {}).timestamp || st.birthtime.toISOString(), end: st.mtime.toISOString(), size: st.size });
      } catch {}
    }
  }
  return out;
}
function listCodexSessions() {
  return CODEX_SESSION_DIRS.flatMap((d) => walkJsonl(d)).map((file) => {
    try {
      const st = fs.statSync(file); const text = readPart(file, 512 * 1024); const head = jsonLines(text);
      const meta = (head.find((o) => o.type === 'session_meta') || {}).payload || {};
      let cwd = meta.cwd;
      if (!cwd) { const m = text.match(/"cwd":"((?:[^"\\]|\\.)*)"/); if (m) cwd = JSON.parse(`"${m[1]}"`); }
      const first = head.map(cxMessage).find((x) => x && x.role === 'user');
      if (!cwd || !first) return null;
      return { tool: 'Codex', file, cwd, title: first.text, start: meta.timestamp || (head[0] || {}).timestamp, end: st.mtime.toISOString(), size: st.size };
    } catch { return null; }
  }).filter(Boolean);
}
function historyProjects() {
  const tmp = path.resolve(os.tmpdir()).toLowerCase();
  const groups = new Map();
  sessionIndex.clear();
  for (const s of [...listClaudeSessions(), ...listCodexSessions()]) {
    const key = path.resolve(s.cwd).toLowerCase();
    if (key.startsWith(tmp)) continue; // 임시 폴더에서 돌린 것(이 서버의 초안 작성 등)은 제외
    const id = hashId(s.file);
    sessionIndex.set(id, { file: s.file, tool: s.tool });
    if (!groups.has(key)) groups.set(key, { id: hashId(key), name: path.basename(s.cwd) || s.cwd, cwd: s.cwd, sessions: [] });
    groups.get(key).sessions.push({ id, tool: s.tool, title: oneLine(s.title, 140), start: s.start, end: s.end, size: s.size });
  }
  return [...groups.values()].map((g) => {
    g.sessions.sort((a, b) => String(b.end).localeCompare(String(a.end)));
    g.tools = [...new Set(g.sessions.map((x) => x.tool))];
    g.start = g.sessions.map((x) => x.start).filter(Boolean).sort()[0] || '';
    g.end = g.sessions[0].end;
    return g;
  }).sort((a, b) => String(b.end).localeCompare(String(a.end)));
}

async function readMessages({ file, tool }) {
  const msgs = [];
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (tool === 'Codex' ? !line.includes('"response_item"') : !/"type":"(user|assistant)"/.test(line)) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const m = tool === 'Codex' ? cxMessage(o) : ccMessage(o);
    if (m) msgs.push(m);
  }
  return msgs;
}
// 비밀값으로 보이는 것은 지우고 보낸다
function redact(t) {
  return t
    .replace(/\b(sk-ant-[\w-]{16,}|sk-[\w-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|xox[abprs]-[\w-]{10,})/g, '[비밀값]')
    .replace(/(bearer\s+)[\w.~+/-]{20,}/gi, '$1[비밀값]')
    .replace(/((?:password|passwd|secret|token|api[_-]?key|비밀번호)\s*["']?\s*[:=]\s*["']?)[^\s"',;]{6,}/gi, '$1[비밀값]')
    .replace(/[A-Za-z0-9+/_-]{48,}={0,2}/g, '[긴 문자열]');
}
async function historyExcerpt(ids, budget = 60000) {
  if (!sessionIndex.size) historyProjects();
  const parts = [];
  for (const id of ids) {
    const s = sessionIndex.get(id); if (!s) continue;
    const msgs = await readMessages(s);
    if (msgs.length) parts.push({ tool: s.tool, msgs });
  }
  parts.sort((a, b) => String(a.msgs[0].at).localeCompare(String(b.msgs[0].at)));
  const clip = (t, n) => (t.length > n ? t.slice(0, n) + ' …' : t);
  const day = (iso) => String(iso || '').slice(0, 10);
  const render = (u, a) => parts.map((p) => [
    `=== ${p.tool} 대화 (${day(p.msgs[0].at)} ~ ${day(p.msgs[p.msgs.length - 1].at)}) ===`,
    ...p.msgs.map((m) => m.role === 'user' ? `[나] ${clip(m.text, u)}`
      : m.role === 'summary' ? `[이전 대화 요약] ${clip(m.text, u * 2)}`
      : a ? `[AI] ${clip(m.text, a)}` : null).filter(Boolean),
  ].join('\n')).join('\n\n');
  let text = '';
  for (const [u, a] of [[1500, 1000], [800, 500], [400, 250], [250, 120], [150, 0]]) {
    text = render(u, a);
    if (text.length <= budget) break;
  }
  if (text.length > budget) text = text.slice(0, budget / 2) + '\n…(중략)…\n' + text.slice(-budget / 2);
  return { text: redact(text), sessions: parts.length, messages: parts.reduce((n, p) => n + p.msgs.length, 0) };
}

// ---------- Codex 실행 ----------
function runCodex(prompt, model, effort) {
  return new Promise((resolve) => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'contest-board-'));
    const out = path.join(work, 'answer.txt');
    const pick = model === CODEX_DEFAULT.slug ? [] : ['-m', model, '-c', `model_reasoning_effort=${effort}`];
    const args = [...CODEX.pre, 'exec',
      '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules',
      '-s', 'read-only', ...pick,
      '-o', out, '--color', 'never', '-'];
    const child = spawn(CODEX.cmd, args, { cwd: work, windowsHide: true });
    let log = '';
    child.stdout.on('data', (d) => { log += d; if (log.length > 200000) log = log.slice(-100000); });
    child.stderr.on('data', (d) => { log += d; if (log.length > 200000) log = log.slice(-100000); });
    const timer = setTimeout(() => child.kill(), JOB_TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, code: 'spawn', message: e.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let text = '';
      try { text = fs.readFileSync(out, 'utf8').trim(); } catch {}
      fs.rmSync(work, { recursive: true, force: true });
      if (code === 0 && text) return resolve({ ok: true, text });
      if (/model_not_found|not supported when using Codex with a ChatGPT account/i.test(log)) {
        markUnavailable(model);
        return resolve({ ok: false, code: 'model_unavailable', message: `${model} 모델은 지금 ChatGPT 구독에서 쓸 수 없습니다. 다른 모델을 골라 주세요.` });
      }
      if (/usage limit|rate limit|too many requests|429/i.test(log)) return resolve({ ok: false, code: 'limit', message: 'ChatGPT 구독 사용량 한도에 걸렸습니다. 잠시 후 다시 시도하거나 다른 모델을 골라 주세요.' });
      if (/401|unauthorized|not logged in|login/i.test(log) && !text) return resolve({ ok: false, code: 'auth', message: 'Codex 로그인이 풀렸습니다. 터미널에서 codex login 을 한 번 실행해 주세요.' });
      if (code === null) return resolve({ ok: false, code: 'timeout', message: '시간이 너무 오래 걸려 중단했습니다. 생각 깊이를 낮추거나 다시 시도해 주세요.' });
      const last = log.split('\n').filter((l) => /error/i.test(l) && !/rmcp/.test(l)).slice(-1)[0] || '';
      resolve({ ok: false, code: 'failed', message: `초안을 받지 못했습니다. ${last.slice(0, 200)}` });
    });
    child.stdin.end(prompt, 'utf8');
  });
}

// ---------- 켤 때마다 공고 목록 새로 받기 (scrape.mjs 를 뒤에서 실행) ----------
const update = { state: 'idle' }; // idle | running | done | failed
const dataUpdatedAt = () => (readJson(path.join(DIR, 'data.json'), {}) || {}).updatedAt || '';
// 처음 실행하면 목록 받기에 필요한 패키지(playwright-core)를 이 폴더에 설치한다 (npm install 을 따로 안 해도 되게)
const depsReady = () => fs.existsSync(path.join(DIR, 'node_modules', 'playwright-core', 'package.json'));
function installDeps() {
  return new Promise((resolve) => {
    const cli = npmCli();
    if (!cli) { console.log('[설치] npm 을 찾지 못했습니다. https://nodejs.org 에서 Node.js 를 다시 설치해 주세요.'); return resolve(false); }
    console.log('[설치] 처음 실행이라 필요한 파일을 받는 중… (인터넷 연결 필요, 1분 안쪽)');
    const child = spawn(process.execPath, [cli, 'install', '--no-audit', '--no-fund', '--loglevel=error', '--update-notifier=false'], { cwd: DIR, stdio: 'inherit', windowsHide: true });
    child.on('error', () => resolve(false));
    child.on('close', (code) => {
      const ok = code === 0 && depsReady();
      console.log(ok ? '[설치] 완료' : '[설치] 실패 — 인터넷 연결을 확인하고 다시 실행해 주세요. 그동안은 지난 목록으로 볼 수 있습니다.');
      resolve(ok);
    });
  });
}
function startUpdate() {
  if (update.state === 'running') return false;
  update.state = 'running';
  (depsReady() ? Promise.resolve(true) : installDeps()).then((ready) => {
    if (!ready) { update.state = 'failed'; return; }
    runScrape();
  });
  return true;
}
function runScrape() {
  console.log('[목록] 공고 목록을 새로 받는 중… (1~3분, 그동안 지난 목록으로 볼 수 있습니다)');
  const child = spawn(process.execPath, [path.join(DIR, 'scrape.mjs')], { cwd: DIR, windowsHide: true });
  let log = ''; let ended = false;
  const keep = (d) => { log = (log + d).slice(-20000); };
  child.stdout.on('data', keep); child.stderr.on('data', keep);
  const timer = setTimeout(() => child.kill(), 10 * 60 * 1000);
  const finish = (ok) => {
    if (ended) return; ended = true; clearTimeout(timer);
    update.state = ok ? 'done' : 'failed';
    const last = (log.trim().split('\n').slice(-1)[0] || '').replace(/\x1b\[[0-9;]*m/g, '');
    console.log(ok ? `[목록] 완료 — ${last}` : `[목록] 실패 — 지난 목록을 그대로 씁니다. ${last}`);
  };
  child.on('error', () => finish(false));
  child.on('close', (code) => finish(code === 0));
  return true;
}

// ---------- HTTP ----------
function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  // 다른 사이트에서 이 서버를 부르지 못하게: 주소 확인
  if (!HOSTS.has(req.headers.host || '')) return send(res, 403, { error: 'forbidden' });
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    return send(res, 200, fs.readFileSync(path.join(DIR, 'index.html')), 'text/html; charset=utf-8');
  }
  if (req.method === 'GET' && url.pathname === '/api/ping') return send(res, 200, { app: 'contest-board' });
  if (req.method === 'GET' && url.pathname === '/data.json') return send(res, 200, fs.readFileSync(path.join(DIR, 'data.json')));
  if (url.pathname === '/api/update') {
    if (req.method === 'GET') return send(res, 200, { state: update.state, updatedAt: dataUpdatedAt() });
    // 실행.bat 을 다시 눌렀을 때(이미 켜져 있을 때) 새로 받기. 다른 사이트에서는 이 헤더를 붙여 보낼 수 없다
    if (req.method === 'POST' && (req.headers['x-launcher'] === 'contest-board' || req.headers['x-token'] === TOKEN)) return send(res, 200, { started: startUpdate() });
    return send(res, 403, { error: 'forbidden' });
  }
  if (req.method === 'GET' && url.pathname === '/api/config') {
    const list = modelList(); const user = codexDefaults();
    const defaultModel = list.some((m) => m.slug === user.model) ? user.model : (list[0] || {}).slug || '';
    return send(res, 200, { token: TOKEN, codex: !!CODEX, models: list, defaultModel, configEffort: user.effort || '', fewshot: fewshot() });
  }
  if (url.pathname === '/api/fewshot' || url.pathname === '/api/fewshot/delete') {
    if (req.method !== 'POST' || req.headers['x-token'] !== TOKEN) return send(res, 403, { error: 'forbidden' });
    let body;
    try { body = JSON.parse(await readBody(req, 600_000)) || {}; } catch { return send(res, 400, { ok: false, message: '요청을 읽지 못했습니다.' }); }
    const dir = path.join(DIR, 'fewshot');
    if (url.pathname === '/api/fewshot/delete') {
      const f = fewshot().find((x) => x.name === body.name);
      if (!f) return send(res, 404, { ok: false, message: '파일을 찾지 못했습니다.' });
      fs.unlinkSync(path.join(dir, f.file));
      return send(res, 200, { ok: true, fewshot: fewshot() });
    }
    const name = String(body.name || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/^\.+/, '').trim().slice(0, 60) || '내 자소서';
    const text = String(body.text || '').replace(/\r\n?/g, '\n').trim();
    if (!text) return send(res, 400, { ok: false, message: '파일 내용이 비어 있습니다.' });
    if (text.length > 150_000) return send(res, 400, { ok: false, message: '파일이 너무 큽니다.' });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name + '.txt'), text, 'utf8');
    return send(res, 200, { ok: true, name, fewshot: fewshot() });
  }
  if (url.pathname.startsWith('/api/history')) {
    if (req.headers['x-token'] !== TOKEN) return send(res, 403, { error: 'forbidden' });
    try {
      if (req.method === 'GET' && url.pathname === '/api/history') return send(res, 200, { ok: true, projects: historyProjects() });
      if (req.method === 'POST' && url.pathname === '/api/history/excerpt') {
        const { ids } = JSON.parse(await readBody(req, 100_000)) || {};
        if (!Array.isArray(ids) || !ids.length || ids.length > 60 || !ids.every((x) => typeof x === 'string')) return send(res, 400, { ok: false, message: '대화를 골라 주세요.' });
        const r = await historyExcerpt(ids);
        if (!r.sessions) return send(res, 404, { ok: false, message: '고른 대화를 읽지 못했습니다. 목록을 다시 열어 주세요.' });
        return send(res, 200, { ok: true, ...r });
      }
    } catch (e) { return send(res, 500, { ok: false, message: '대화 기록을 읽지 못했습니다. ' + oneLine(e.message, 120) }); }
  }
  if (req.method === 'POST' && url.pathname === '/api/draft') {
    if (req.headers['x-token'] !== TOKEN) return send(res, 403, { error: 'forbidden' });
    if (!CODEX) return send(res, 500, { ok: false, code: 'no_codex', message: 'Codex CLI를 찾지 못했습니다. npm i -g @openai/codex 로 설치해 주세요.' });
    let body;
    try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { ok: false, message: '요청을 읽지 못했습니다.' }); }
    const { prompt, model, effort } = body || {};
    if (typeof prompt !== 'string' || !prompt.trim()) return send(res, 400, { ok: false, message: '요청문이 비어 있습니다.' });
    const m = modelList().find((x) => x.slug === model);
    if (!m) return send(res, 400, { ok: false, code: 'model_unavailable', message: '선택한 모델을 쓸 수 없습니다.' });
    if (!m.efforts.some((x) => x.effort === effort)) return send(res, 400, { ok: false, message: `${m.name} 모델은 생각 깊이 ${effort} 를 지원하지 않습니다.` });
    if (running >= MAX_JOBS) return send(res, 429, { ok: false, code: 'busy', message: '이미 초안을 작성 중입니다. 끝난 뒤 다시 눌러 주세요.' });
    running++;
    const started = Date.now();
    console.log(`[초안] ${model} (${effort}) 작성 시작…`);
    try {
      const r = await runCodex(prompt, model, effort);
      console.log(`[초안] ${r.ok ? '완료' : '실패: ' + r.code} (${Math.round((Date.now() - started) / 1000)}초)`);
      return send(res, r.ok ? 200 : 502, r);
    } finally { running--; }
  }
  send(res, 404, { error: 'not found' });
});

// 기본 브라우저로 연다. Windows 는 cmd 를 PATH 에서 찾지 않고 ComSpec(C:\Windows\System32\cmd.exe)으로. 못 열어도 서버는 계속 돈다.
function openBrowser(u) {
  const [cmd, args] = process.platform === 'win32'
    ? [process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'), ['/c', 'start', '', u]]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [u]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => console.log(`브라우저를 열지 못했습니다. 주소창에 직접 입력하세요: ${u}`));
  child.unref();
}
const URL_ = `http://127.0.0.1:${PORT}/`;

// 이미 켜진 서버에 요청 (fetch 뒤 바로 끝내면 Windows에서 Node가 비정상 종료해서 http 모듈 사용)
function askRunning(method, p, headers = {}) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, agent: false, timeout: 3000,
      headers: { Host: `127.0.0.1:${PORT}`, ...headers } }, (res) => {
      let body = ''; res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}
server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE') {
    // 이미 켜져 있으면 목록 새로 받기만 시키고 브라우저를 연 뒤 끝냄
    const ping = await askRunning('GET', '/api/ping');
    if (ping && ping.app === 'contest-board') {
      console.log('이미 실행 중입니다. 공고 목록을 새로 받고 브라우저를 엽니다.');
      if (!process.argv.includes('--no-update')) await askRunning('POST', '/api/update', { 'X-Launcher': 'contest-board' });
      if (!process.argv.includes('--no-open')) openBrowser(URL_);
      process.exitCode = 0; return;
    }
    console.error(`${PORT}번 포트를 다른 프로그램이 쓰고 있습니다.`); process.exitCode = 1; return;
  }
  throw e;
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('공모전·교육 모아보기 실행 중:', URL_);
  console.log(CODEX ? 'Codex 연결됨 (ChatGPT 구독 로그인 사용)' : 'Codex CLI를 찾지 못함 — 자소서 자동 작성은 꺼집니다');
  console.log('이 창을 닫으면 페이지의 자소서 작성 기능이 멈춥니다.');
  if (!process.argv.includes('--no-update')) startUpdate();
  if (!process.argv.includes('--no-open')) openBrowser(URL_);
});
