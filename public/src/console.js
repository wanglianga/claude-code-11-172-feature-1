import { SeatStore, STATE_LABEL, RELEASED } from './state.js';

const $ = (id) => document.getElementById(id);
const CONTRACT = 6;
const TARGET = 'D0004';

// 沿用既有设备资格：登记在册且未释放才可启动；失联保留席位，released 才回收。
const devices = new SeatStore([['D0001', 'known'], ['D0002', 'known'], ['D0003', 'inactive'], ['D0004', 'known']]);

let stage = 'overview'; // overview → transferred → confirmed
let runtime = 'idle';
const depts = { A: { alloc: 3, used: 3 }, B: { alloc: 3, used: 2 } };
let transit = 0;
const moves = [];
const attempts = [];
const TABS = { A: { state: '未读取' }, B: { state: '未读取' } };
let seq = 0;
let current = null;
const metrics = {};
const KiB = (n) => `${(n / 1024).toFixed(1)} KiB`;
const clock = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });
const seats = () => ({ A: depts.A.alloc, B: depts.B.alloc, transit });
const invariant = () => depts.A.alloc + depts.B.alloc + transit === CONTRACT;

function overview() {
  $('a-alloc').textContent = depts.A.alloc;
  $('a-used').textContent = depts.A.used;
  $('a-idle').textContent = depts.A.alloc - depts.A.used;
  $('b-alloc').textContent = depts.B.alloc;
  $('b-used').textContent = depts.B.used;
  $('b-idle').textContent = depts.B.alloc - depts.B.used;
  $('t-seats').textContent = transit;
  $('a-note').textContent = depts.A.alloc - depts.A.used ? `${depts.A.alloc - depts.A.used} 席空闲` : '三席均已用';
  $('b-note').textContent = `三席中 ${depts.B.used} 席在用`;
  $('t-note').textContent = transit ? '中心待确认' : '无进行中的调拨';
  $('invariant').textContent = invariant()
    ? `守恒 ${depts.A.alloc}+${depts.B.alloc}+${transit}=6 ✓`
    : `守恒失败 ${depts.A.alloc + depts.B.alloc + transit}≠6`;
  $('invariant').className = `badge ${invariant() ? 'ok' : 'bad'}`;
}

function flow() {
  const s = seats();
  const label = {
    overview: '合同总览 · 尚未发起转出',
    transferred: '乙部已转出空闲席 · 等待中心确认',
    confirmed: '中心已确认 · 甲部增额生效',
  }[stage];
  $('stage').textContent = `${label}（甲 ${s.A} · 乙 ${s.B} · 调拨中 ${s.transit}）`;
  $('transfer').disabled = stage !== 'overview' || depts.B.alloc - depts.B.used < 1;
  $('confirm').disabled = stage !== 'transferred';
  $('moves').innerHTML = moves.length
    ? moves.map((m) => `<li class="ok"><b>${m.step}</b> ${m.text}
        <span class="when">${m.at} · 甲${m.seats.A} 乙${m.seats.B} 调拨中${m.seats.transit}</span></li>`).join('')
    : '<li class="empty">尚未发生席位移动：甲 3、乙 3（已用 2）、调拨中 0。</li>';
}

function device() {
  const d = devices.get(TARGET);
  $('device').innerHTML = `目标设备 <b>${TARGET}</b> · <span class="st-${d.state}">${STATE_LABEL[d.state]}</span> · v${d.epoch}`;
  const eligible = d.state !== RELEASED;
  $('qual').textContent = eligible
    ? '资格：登记在册、未释放 → 可申请启动；仍受甲部席位约束。'
    : '资格：已释放、席位回收 → 不可启动。';
  $('qual').className = `qual ${eligible ? 'ok' : 'bad'}`;
  $('device-state').className = `state-badge ${runtime}`;
  $('device-state').textContent = `${TARGET} ${runtime === 'running' ? '运行中' : '未启动'}（甲部已用 ${depts.A.used}/${depts.A.alloc} 席）`;
  $('attempts').innerHTML = attempts.length
    ? attempts.map((a) => `<li class="${a.result === 'running' ? 'ok' : 'bad'}">
        <b>第 ${a.n} 次启动</b> · ${a.at} · ${a.result === 'running' ? '进入运行' : '被拒绝'}：${a.reason}
        <span class="when">甲配额${a.seats.A}席（已用 ${a.seats.usedA}）· 乙配额${a.seats.B}席 · 调拨中${a.seats.transit}</span></li>`).join('')
    : '<li class="empty">暂无启动尝试。</li>';
}

function launch() {
  const d = devices.get(TARGET);
  const snap = { ...seats(), usedA: depts.A.used };
  let result = 'running';
  let reason;
  if (d.state === RELEASED) { result = 'rejected'; reason = '设备已释放、资格不合格'; }
  else if (depts.A.used >= depts.A.alloc) { result = 'rejected'; reason = `甲部席位已满 ${depts.A.used}/${depts.A.alloc}，转出未确认`; }
  else { depts.A.used += 1; runtime = 'running'; snap.usedA = depts.A.used; reason = `确认增额后占用甲部第 ${depts.A.used} 席成功`; }
  attempts.push({ n: attempts.length + 1, at: clock(), result, reason, seats: snap });
  render();
}

function transfer() {
  if (stage !== 'overview' || depts.B.alloc - depts.B.used < 1) return;
  depts.B.alloc -= 1; transit = 1; stage = 'transferred';
  moves.push({ step: '① 转出', text: '乙部空闲席 → 调拨中（待中心确认）', seats: seats(), at: clock() });
  render();
}

function confirm() {
  if (stage !== 'transferred') return;
  transit = 0; depts.A.alloc += 1; stage = 'confirmed';
  moves.push({ step: '② 确认', text: '调拨中席 → 甲部增额（中心确认）', seats: seats(), at: clock() });
  render();
}

function reset() {
  depts.A.alloc = 3; depts.B.alloc = 3; depts.A.used = 3; depts.B.used = 2;
  transit = 0; stage = 'overview'; runtime = 'idle';
  moves.length = 0; attempts.length = 0;
  render();
}

// 部门档案按需读取：只在该部门入口被打开时才 import；旧请求不覆盖当前档案身份。
async function openArchive(id) {
  const token = ++seq;
  current = id;
  for (const k of ['A', 'B']) $(`tab-${k.toLowerCase()}`).setAttribute('aria-selected', String(k === id));
  if (TABS[id].state === '已读取' && token === seq) { archive(id); return; }
  $('archive-title').textContent = `${id === 'A' ? '甲部' : '乙部'}读取中…`;
  const t0 = performance.now();
  let mod;
  try { mod = await import(`/archives/${id}.mjs`); }
  catch (err) {
    if (token !== seq) return;
    TABS[id].state = '读取失败';
    $('archive-meta').textContent = `读取失败：${err.message}`;
    return;
  }
  const waited = Math.round(performance.now() - t0);
  if (token !== seq) return; // 操作员已切走，旧结果不得覆盖当前档案身份
  const recs = mod.records;
  TABS[id] = { state: '已读取', first: recs[0], last: recs.at(-1), count: recs.length };
  const url = `/archives/${id}.mjs`;
  const entry = performance.getEntriesByType('resource').filter((e) => e.name.includes(url)).at(-1);
  const prev = metrics[id] || { requests: 0, waitMs: 0 }; // 请求与等待按每次读取累加
  metrics[id] = { url, requests: prev.requests + 1, waitMs: Math.round(prev.waitMs + (entry ? entry.duration : waited)), encoded: entry?.encodedBodySize || 0, at: clock() };
  archive(id); net();
}

function archive(id) {
  const t = TABS[id];
  $('archive-title').textContent = `${id === 'A' ? '甲部' : '乙部'}档案 · ${t.state}`;
  $('archive-meta').dataset.archive = id;
  $('archive-meta').textContent = t.state === '已读取' ? `档案标识 ${id} · 首尾记录` : '未读取';
  $('archive-first').textContent = t.first ? `${t.first}（第 1 条）` : '—';
  $('archive-last').textContent = t.last ? `${t.last}（第 ${t.count} 条）` : '—';
  $('archive-quota').textContent = id === 'A'
    ? `甲部配额 ${depts.A.alloc} 席（已用 ${depts.A.used}）`
    : `乙部配额 ${depts.B.alloc} 席（已用 ${depts.B.used}，余 ${depts.B.alloc - depts.B.used}）`;
  $('loaded-a').textContent = TABS.A.first ? `甲部档案：${TABS.A.first} … ${TABS.A.last}（${TABS.A.count} 条）` : '甲部档案：未读取（冷开不预读）';
  $('loaded-b').textContent = TABS.B.first ? `乙部档案：${TABS.B.first} … ${TABS.B.last}（${TABS.B.count} 条）` : '乙部档案：未读取（冷开不预读）';
}

function measureCold() {
  const list = performance.getEntriesByType('resource').filter((e) => /\.m?js$/.test(new URL(e.name).pathname));
  const encoded = list.reduce((n, e) => n + (e.encodedBodySize || 0), 0);
  metrics.cold = {
    scripts: list.length, names: list.map((e) => new URL(e.name).pathname), encoded,
    within: encoded <= 18432, archives: list.filter((e) => e.name.includes('/archives/')).length, at: clock(),
  };
  net();
}

function net() {
  const c = metrics.cold;
  $('net-cold').innerHTML = c
    ? `冷开脚本 ${c.scripts} 个（${c.names.join('、')}），响应体 <b>${KiB(c.encoded)}</b> / 18 KiB
       <b class="${c.within ? 'ok' : 'bad'}">${c.within ? '✓' : '✗'}</b> · 档案已加载 ${c.archives} 份。`
    : '冷开传输测量中…';
  $('net-a').innerHTML = metrics.A
    ? `只看甲：请求 ${metrics.A.requests} 个（${metrics.A.url}），响应体 <b>${KiB(metrics.A.encoded)}</b>，
       等待 <b>${metrics.A.waitMs}ms</b>；含冷开脚本实际传输 <b>${KiB(metrics.A.encoded + (metrics.cold?.encoded || 0))}</b>。`
    : '只看甲：尚未读取甲部档案（无档案请求）。';
  $('net-b').innerHTML = metrics.B
    ? `继续看乙：请求 ${metrics.B.requests} 个（${metrics.B.url}），等待 <b>${metrics.B.waitMs}ms</b>，响应体 <b>${KiB(metrics.B.encoded)}</b>。`
    : '继续看乙：尚未读取乙部档案。';
}

function render() { overview(); flow(); device(); archive(current || 'A'); net(); }

$('transfer').onclick = transfer;
$('confirm').onclick = confirm;
$('reset').onclick = reset;
$('launch').onclick = launch;
$('tab-a').onclick = () => openArchive('A');
$('tab-b').onclick = () => openArchive('B');
render();

// 首轮传输稳定（load + 两帧）后落定冷开测量
const ready = new Promise((done) => {
  const finish = () => requestAnimationFrame(() => requestAnimationFrame(() => { measureCold(); done(metrics.cold); }));
  if (document.readyState === 'complete') finish();
  else window.addEventListener('load', finish, { once: true });
});

window.__TRANSFER_CONSOLE__ = {
  ready,
  state: () => ({ stage, seats: seats(), used: { A: depts.A.used, B: depts.B.used }, invariant: invariant(), runtime, moves: [...moves], attempts: [...attempts] }),
  cold: () => metrics.cold,
  metrics: () => JSON.parse(JSON.stringify(metrics)),
  archive: () => ({ current, A: { ...TABS.A }, B: { ...TABS.B }, shown: { id: $('archive-meta').dataset.archive || null, first: $('archive-first').textContent, last: $('archive-last').textContent } }),
  device: () => ({ id: TARGET, ...devices.get(TARGET), runtime, eligible: devices.get(TARGET).state !== RELEASED }),
  transfer, confirm, reset, launch, openArchive,
};
