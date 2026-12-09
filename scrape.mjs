// 공모전·교육 모아보기 수집기
// 링커리어 · 씽굿 · 요즘것들 · 이벤터스에서 4개 분야(과학/공학, IT/AI/데이터, 창업, 기획/아이디어)의
// 공모전 · 교육 · 행사 공고를, 정책브리핑에서 정부 부처 공모전을 모아 index.html(내장) / data.json 으로 저장한다.
// 실행: node scrape.mjs   (Edge 또는 Chrome이 설치되어 있어야 함)
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CATS = ['과학/공학', 'IT/AI/데이터', '창업', '기획/아이디어'];
const IT_RE = /(\bAI\b|\bIT\b|\bSW\b|\bICT\b|GPT|LLM|인공지능|데이터|소프트웨어|해커톤|[Hh]ackathon|코딩|프로그래밍|개발자|앱 ?개발|메타버스|블록체인|정보보호|사이버보안|클라우드|알고리즘|프론트엔드|백엔드)/;
// 분야 구분이 없는 목록(씽굿 교육)을 제목으로 분류할 때 쓰는 키워드
const KW = {
  '과학/공학': /(과학|공학|반도체|임베디드|IoT|로봇|바이오|화학|물리|에너지|기계|전자|우주|항공|플랜트|제조)/,
  'IT/AI/데이터': IT_RE,
  '창업': /(창업|스타트업|예비창업|사업화|투자유치|액셀러레이)/,
  '기획/아이디어': /(기획|아이디어|\bPM\b|\bPO\b)/,
};
// 정부·공공기관 주최 공모전은 4개 분야에 안 맞아도 담는다 (이벤트·모집 글은 제외)
const PUBLIC = '정부·공공기관';
const CONTEST_RE = /(공모|경진|대회|챌린지|해커톤|콘테스트|올림피아드)/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = new Date(); today.setHours(0, 0, 0, 0);
const iso = (d) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : null);

const items = new Map(); // url -> item
function add({ site, type, title, url, org = '', deadline = null, dateLabel = '마감', cat, extra = '', keepUncat = false, host = '' }) {
  if (!title || !url) return;
  title = title.replace(/\s+/g, ' ').trim();
  const cats = new Set([].concat(cat || []));
  if (IT_RE.test(title)) cats.add('IT/AI/데이터');
  if (!cats.size && !keepUncat && !(host === PUBLIC && CONTEST_RE.test(title))) return;
  const prev = items.get(url);
  if (prev) {
    cats.forEach((c) => prev.categories.includes(c) || prev.categories.push(c));
    if (host && !prev.host) prev.host = host;
    return;
  }
  items.set(url, { site, type, title, url, org: (org || '').trim(), deadline, dateLabel, extra, categories: [...cats], ...(host ? { host } : {}) });
}

// ---------- 링커리어 ----------
async function linkareerGrab(page, url, { type, cat, itOnly = false, host = '', keepUncat = false }) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const res = await page.evaluate(() => {
    const d = JSON.parse(document.getElementById('__NEXT_DATA__').textContent);
    const st = d.props.pageProps.__APOLLO_STATE__ || {};
    const rq = st.ROOT_QUERY || {};
    const keys = Object.keys(rq).filter((k) => k.startsWith('activities(') && rq[k] && rq[k].nodes);
    const key = keys.find((k) => k.includes('"pagination"')) || keys[0];
    const conn = key ? rq[key] : null;
    if (!conn) return { total: 0, list: [] };
    return {
      total: conn.totalCount,
      list: conn.nodes.map((n) => st[n.__ref]).filter(Boolean)
        .map((a) => ({ id: a.id, title: a.title, org: a.organizationName, close: a.recruitCloseAt })),
    };
  });
  for (const a of res.list) {
    if (itOnly && !IT_RE.test(a.title)) continue;
    add({ site: '링커리어', type, title: a.title, url: `https://linkareer.com/activity/${a.id}`, org: a.org,
      deadline: a.close ? iso(new Date(a.close)) : null, cat, host, keepUncat });
  }
  return res;
}

async function linkareer(page) {
  // 공모전
  const base = 'https://linkareer.com/list/contest?filterType=CATEGORY&orderBy_direction=DESC&orderBy_field=CREATED_AT';
  for (const [id, cat] of Object.entries({ 35: '과학/공학', 28: '기획/아이디어', 41: '창업' })) {
    for (let p = 1; p <= 15; p++) {
      const r = await linkareerGrab(page, `${base}&filterBy_categoryIDs=${id}&page=${p}`, { type: '공모전', cat });
      if (r.list.length === 0 || p * 20 >= r.total) break;
      await sleep(500);
    }
  }
  // 공모전에는 IT 분야가 따로 없어서 전체 공모전 중 IT 키워드가 들어간 것을 추가
  for (let p = 1; p <= 20; p++) {
    const r = await linkareerGrab(page, `https://linkareer.com/list/contest?page=${p}`, { type: '공모전', cat: 'IT/AI/데이터', itOnly: true });
    if (r.list.length === 0 || p * 20 >= r.total) break;
    await sleep(500);
  }
  // 주최기관이 '공공기관/공기업'인 공모전 (분야와 상관없이, 공모전 목록이라 모두 담음)
  const pub = 'https://linkareer.com/list/contest?filterBy_organizationTypes=3&filterType=ORGANIZATION&orderBy_direction=DESC&orderBy_field=CREATED_AT';
  for (let p = 1; p <= 15; p++) {
    const r = await linkareerGrab(page, `${pub}&page=${p}`, { type: '공모전', host: PUBLIC, keepUncat: true });
    if (r.list.length === 0 || p * 20 >= r.total) break;
    await sleep(500);
  }
  // 교육 (분야별 최신 100건까지)
  const edu = {
    559: 'IT/AI/데이터', 562: 'IT/AI/데이터', 566: 'IT/AI/데이터', 620: 'IT/AI/데이터',
    615: '과학/공학', 580: '창업', 579: '기획/아이디어',
  };
  for (const [id, cat] of Object.entries(edu)) {
    for (let p = 1; p <= 5; p++) {
      const r = await linkareerGrab(page, `https://linkareer.com/list/education?categoryIds=${id}&page=${p}`, { type: '교육', cat });
      if (r.list.length === 0 || p * 20 >= r.total) break;
      await sleep(500);
    }
  }
}

// ---------- 씽굿 ----------
async function thinkgoodList(page, pagesite, body) {
  const out = [];
  let seen = 0;
  for (let p = 1; p <= 30; p++) {
    const r = await page.evaluate(async ({ pagesite, body }) => {
      const res = await fetch(`/thinkgood/user/${pagesite}/subList.do`, {
        method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
      });
      return res.json();
    }, { pagesite, body: { recordsPerPage: 50, currentPageNo: p, searchProcess: 'ING', searchStatus: 'Y', sidx: '', sord: '', ...body } });
    const list = r.listJsonData || [];
    out.push(...list.filter((c) => c.process !== 'END'));
    // 사이트가 페이지당 건수를 10건으로 고정하고, totalcnt 보다 실제 건수가 많을 때가 있어 빈 페이지까지 받는다
    if (!list.length) break;
    await sleep(500);
  }
  return out;
}

async function thinkgood(page) {
  // 공모전: 전체를 한 번에 받아 분야 코드로 나누고, 주최기관 구분으로 정부·공공기관을 표시
  await page.goto('https://www.thinkcontest.com/thinkgood/user/contest/index.do', { waitUntil: 'domcontentloaded', timeout: 60000 });
  const fields = { CCFD003: '과학/공학', CCFD002: 'IT/AI/데이터', CCFD017: '창업', CCFD005: '기획/아이디어' };
  for (const c of await thinkgoodList(page, 'contest', {})) {
    const cats = String(c.contest_field || '').split(',').map((s) => fields[s.trim()]).filter(Boolean);
    const host = /(중앙정부|지방자치단체|공공기관|공기업)/.test(c.host_organ_nm || '') ? PUBLIC : '';
    add({ site: '씽굿', type: '공모전', title: c.program_nm, url: `https://www.thinkcontest.com/thinkgood/user/contest/view.do?contest_pk=${c.contest_pk}`,
      org: c.host_company, deadline: (c.finish_dt || '').slice(0, 10) || null, cat: cats, host });
  }
  // 교육·강연: 분야 구분이 주제별이 아니라 제목 키워드로 분류 (4개 분야에 안 맞으면 제외)
  await page.goto('https://www.thinkcontest.com/thinkgood/user/educate/index.do', { waitUntil: 'domcontentloaded', timeout: 60000 });
  for (const c of await thinkgoodList(page, 'educate', {})) {
    const url = `https://www.thinkcontest.com/thinkgood/user/educate/view.do?contest_pk=${c.contest_pk}`;
    for (const [cat, re] of Object.entries(KW)) {
      if (re.test(c.program_nm || '')) {
        add({ site: '씽굿', type: '교육', title: c.program_nm, url, org: c.host_company, deadline: (c.finish_dt || '').slice(0, 10) || null, cat });
      }
    }
  }
}

// ---------- 요즘것들 ----------
async function allforyoungTag(page, board, tag, type, cat) {
  await page.goto(`https://www.allforyoung.com/posts/${board}?tags=${tag}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('main li a[href^="/posts/"]', { timeout: 30000 }).catch(() => {});
  let prev = 0;
  for (let i = 0; i < 15; i++) { // 무한 스크롤이면 더 불러오기
    const n = await page.$$eval('main li a[href^="/posts/"]', (a) => a.length);
    if (n === prev) break;
    prev = n;
    await page.mouse.wheel(0, 20000);
    await sleep(1500);
  }
  const list = await page.$$eval('main li a[href^="/posts/"]', (as) => as.map((a) => {
    const lines = a.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
    const h = a.querySelector('h1,h2,h3,h4,h5');
    const title = h ? h.textContent.trim() : '';
    const ti = lines.indexOf(title);
    return { href: a.getAttribute('href'), title, lines, org: ti >= 0 ? (lines[ti + 1] || '') : '' };
  }));
  for (const it of list) {
    if (it.lines.includes('AD')) continue; // 광고 카드 제외
    const dline = it.lines.find((l) => /D-\d+|오늘 마감|상시/.test(l)) || '';
    let deadline = null;
    const m = dline.match(/D-(\d+)/);
    if (m) { const d = new Date(today); d.setDate(d.getDate() + Number(m[1])); deadline = iso(d); }
    else if (/오늘 마감/.test(dline)) deadline = iso(today);
    add({ site: '요즘것들', type, title: it.title, url: `https://www.allforyoung.com${it.href}`, org: it.org, deadline,
      extra: /상시/.test(dline) ? '상시' : '', cat });
  }
}

async function allforyoung(page) {
  for (const [tag, cat] of Object.entries({ 34: '과학/공학', 28: 'IT/AI/데이터', 29: '창업', 19: '기획/아이디어' })) {
    await allforyoungTag(page, 'contest', tag, '공모전', cat);
  }
  const edu = { 11: '과학/공학', 2: 'IT/AI/데이터', 4: 'IT/AI/데이터', 5: 'IT/AI/데이터', 25: 'IT/AI/데이터', 3: 'IT/AI/데이터', 36: '창업', 37: '기획/아이디어' };
  for (const [tag, cat] of Object.entries(edu)) {
    await allforyoungTag(page, 'education', tag, '교육', cat);
  }
}

// ---------- 이벤터스 (행사·세미나) ----------
async function eventus(page) {
  const map = { '과학기술': '과학/공학', 'IT/프로그래밍': 'IT/AI/데이터', '창업': '창업' };
  for (const [ec, cat] of Object.entries(map)) {
    for (let p = 1; p <= 5; p++) {
      const url = `https://event-us.kr/search?category=${encodeURIComponent(ec)}&order=score&date=${encodeURIComponent('모든날')}&page=${p}`;
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForSelector('main a.line-clamp-2[href*="/event/"]', { timeout: 20000 }).catch(() => {});
      const list = await page.$$eval('main a.line-clamp-2[href*="/event/"]', (as) => as.map((a) => {
        let c = a;
        for (let i = 0; i < 4; i++) { c = c.parentElement; if (c.querySelector('img')) break; }
        const lines = c.innerText.split('\n').map((s) => s.trim()).filter(Boolean);
        return { href: a.href.split('?')[0], title: a.textContent.trim(), lines };
      }));
      if (!list.length) break;
      for (const it of list) {
        if (it.lines.includes('AD')) continue; // 광고 카드 제외
        const dl = it.lines.find((l) => /^\d{1,2}월\s*\d{1,2}일/.test(l)) || '';
        const m = dl.match(/(\d{1,2})월\s*(\d{1,2})일/);
        let deadline = null;
        if (m) {
          const d = new Date(today.getFullYear(), Number(m[1]) - 1, Number(m[2]));
          if (d < today && today - d > 60 * 864e5) d.setFullYear(d.getFullYear() + 1);
          deadline = iso(d);
        }
        const loc = it.lines[it.lines.indexOf(dl) + 1] || '';
        // 이벤터스는 마감일 대신 행사일이 표시됨
        add({ site: '이벤터스', type: '행사', title: it.title, url: it.href, org: '', deadline, dateLabel: '행사일', extra: loc, cat });
      }
      await sleep(500);
    }
  }
}

// ---------- 정책브리핑 (정부 부처 공모전) ----------
// '진행중인 이벤트' 중 공모전만 담는다. 주관 부처는 제목 앞 [ ] 안의 이름.
// 부처 공모전은 분야가 다양해서 4개 분야에 안 맞아도 빼지 않는다.
async function korea(page) {
  const seen = new Set();
  for (let p = 1; p <= 10; p++) {
    await page.goto(`https://www.korea.kr/etc/byulBeforeList.do?pageIndex=${p}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const list = await page.$$eval('.list_type.event li a', (as) => as.map((a) => ({
      href: a.href,
      title: (a.querySelector('strong') || {}).textContent || '',
      period: (a.querySelector('.source') || {}).textContent || '',
    })));
    const fresh = list.filter((x) => x.href.startsWith('http') && !seen.has(x.href));
    if (!fresh.length) break;
    for (const it of fresh) {
      seen.add(it.href);
      const m = it.title.trim().match(/^\[([^\]]+)\]\s*(.+)$/);
      const title = (m ? m[2] : it.title).trim().replace(/\s*(···|…|\.{3})$/, '');
      if (!/(공모|경진대회|대회|챌린지|해커톤)/.test(title)) continue;
      const end = it.period.match(/~\s*(\d{4})\.(\d{2})\.(\d{2})/);
      const cats = Object.entries(KW).filter(([, re]) => re.test(title)).map(([c]) => c);
      if (/(제안|정책)/.test(title) && !cats.includes('기획/아이디어')) cats.push('기획/아이디어');
      add({ site: '정책브리핑', type: '공모전', title, url: it.href, org: m ? m[1] : '',
        deadline: end ? `${end[1]}-${end[2]}-${end[3]}` : null, cat: cats, keepUncat: true, host: PUBLIC });
    }
    await sleep(500);
  }
}

// index.html 안의 데이터 블록을 교체 (파일 하나로 열리도록)
function embed(out) {
  const htmlPath = path.join(DIR, 'index.html');
  const json = JSON.stringify(out).replace(/</g, '\\u003c');
  const html = fs.readFileSync(htmlPath, 'utf8')
    .replace(/<script id="contest-data">[\s\S]*?<\/script>/, () => `<script id="contest-data">window.CONTEST_DATA = ${json};</script>`);
  fs.writeFileSync(htmlPath, html);
}

async function main() {
  // node scrape.mjs --embed : 새로 수집하지 않고 data.json 만 index.html 에 다시 넣기
  if (process.argv.includes('--embed')) {
    embed(JSON.parse(fs.readFileSync(path.join(DIR, 'data.json'), 'utf8')));
    console.log('data.json → index.html 반영');
    return;
  }
  // 이 PC에 이미 있는 Edge 나 Chrome 을 화면 없이 쓴다 (브라우저를 따로 내려받지 않음)
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
    .catch(() => chromium.launch({ channel: 'chrome', headless: true }))
    .catch(() => { throw new Error('Microsoft Edge 나 Google Chrome 을 찾지 못했습니다. 둘 중 하나를 설치해 주세요.'); });
  const ctx = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const sites = { 링커리어: linkareer, 씽굿: thinkgood, 요즘것들: allforyoung, 이벤터스: eventus, 정책브리핑: korea };
  const status = {};
  for (const [name, fn] of Object.entries(sites)) {
    const before = items.size;
    try { await fn(page); status[name] = 'ok'; }
    catch (e) { status[name] = `error: ${e.message.split('\n')[0]}`; }
    console.log(`${name}: +${items.size - before} (${status[name]})`);
  }
  await browser.close();

  // 받지 못한 사이트는 지난번 목록을 그대로 둔다 (한 사이트가 잠깐 안 돼도 목록에서 사라지지 않게)
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(path.join(DIR, 'data.json'), 'utf8')); } catch {}
  for (const name of Object.keys(sites)) {
    if (status[name] === 'ok' && [...items.values()].some((x) => x.site === name)) continue;
    const old = ((prev && prev.items) || []).filter((x) => x.site === name && !items.has(x.url));
    old.forEach((x) => items.set(x.url, x));
    if (old.length) { status[name] = `${status[name]} — 지난 목록 ${old.length}건 유지`; console.log(`${name}: 지난 목록 ${old.length}건 유지`); }
  }
  if (!items.size) throw new Error('목록을 하나도 받지 못했습니다');

  const now = new Date(); // 받는 데 몇 분 걸리므로 시작 시각이 아니라 끝난 시각 기준
  const list = [...items.values()]
    .filter((x) => !x.deadline || x.deadline >= iso(now))
    .map((x) => ({ ...x, categories: CATS.filter((c) => x.categories.includes(c)) }));
  const out = { updatedAt: new Date().toISOString(), status, items: list };
  fs.writeFileSync(path.join(DIR, 'data.json'), JSON.stringify(out, null, 1));
  embed(out);
  const byType = list.reduce((m, x) => ((m[x.type] = (m[x.type] || 0) + 1), m), {});
  console.log(`총 ${list.length}건 저장 → index.html`, byType);
}

main().catch((e) => { console.error('목록 받기 실패:', e.message.split('\n')[0]); process.exit(1); });
