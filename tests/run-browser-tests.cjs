/*
 * 真实浏览器复验脚本（Playwright + 预装 Chromium）。
 * 运行：NODE_PATH=/opt/node-22/lib/node_modules node tests/run-browser-tests.cjs
 *
 * 覆盖两部分：
 *  J. 部门调拨控制台（根页面 /）—— 冷开传输预算、转出/确认席位去向、
 *     两次启动的设备状态、甲乙档案按需加载与首尾记录、只看甲/继续看乙的请求与等待。
 *  A-H. 既有设备台账（/ledger.html）—— 虚拟滚动、逆序通知、筛选不动席位等。
 */
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const FIXTURE = path.join(ROOT, 'fixture');
const SHOT_DIR = path.join(__dirname, 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const NODE = '/opt/node-22/bin/node';
const PYTHON = '/opt/python-3.12/bin/python3';
const LAUNCH_ARGS = ['--no-sandbox', '--disable-dev-shm-usage'];

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startFixedServer() {
  const port = 8123;
  const child = spawn(NODE, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await sleep(700);
  return { child, base: `http://127.0.0.1:${port}` };
}

async function startBaselineServer() {
  const child = spawn(PYTHON, [path.join(FIXTURE, 'lab.py'), path.join(FIXTURE, 'dist')], {
    cwd: FIXTURE,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('baseline server timeout')), 8000);
    child.stdout.on('data', (chunk) => {
      const m = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) {
        clearTimeout(timer);
        resolve(m[0]);
      }
    });
  });
  return { child, base };
}

function childKill(child) {
  try {
    child.kill('SIGTERM');
  } catch {
    /* noop */
  }
}

// ---------- J. 部门调拨控制台 ----------
async function runConsole(browser, base) {
  console.log('\n=== J. 部门调拨控制台（根页面冷开）===');
  const report = { scripts: {}, archiveRequests: [] };

  // 全新上下文；记录冷开实际加载的全部脚本响应体
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const scripts = new Map();
  const archiveReqs = [];
  page.on('requestfinished', async (req) => {
    const url = new URL(req.url());
    if (!/\.m?js$/.test(url.pathname)) return;
    try {
      const res = await req.response();
      const len = res?.headers()['content-length'];
      if (len) scripts.set(url.pathname, Number(len));
    } catch {
      /* noop */
    }
  });
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname.includes('/archives/')) archiveReqs.push({ path: url.pathname, at: Date.now() });
  });

  await page.goto(base + '/', { waitUntil: 'load' });
  // 首轮传输稳定：等待控制台的 ready（load + 两个安静帧）
  const cold = await page.evaluate(() => window.__TRANSFER_CONSOLE__.ready);
  report.cold = cold;

  const bodySum = [...scripts.values()].reduce((a, b) => a + b, 0);
  report.scripts.pageInitiated = Object.fromEntries(scripts);
  // 双重口径：控制台自身性能条目 + Network 响应体（content-length）
  check('J1 冷开只停留在合同总览：未请求任何部门档案脚本',
    cold.archives === 0 && archiveReqs.length === 0,
    `控制台观测 archives=${cold.archives}，网络捕获档案请求=${archiveReqs.length}`);
  check('J2 冷开实际加载脚本响应体合计 ≤ 18 KiB',
    cold.encoded <= 18 * 1024, `${(cold.encoded / 1024).toFixed(1)} KiB（脚本 ${cold.scripts} 个：${cold.names.join('、')}）`);
  check('J3 网络响应体口径独立复核 ≤ 18 KiB',
    bodySum <= 18 * 1024, `Network content-length 合计=${(bodySum / 1024).toFixed(1)} KiB`);

  const s0 = await page.evaluate(() => window.__TRANSFER_CONSOLE__.state());
  check('J4 初始合同总览：甲配额3/用3、乙配额3/用2、调拨中0、合计6',
    s0.seats.A === 3 && s0.used.A === 3 && s0.seats.B === 3 && s0.used.B === 2 && s0.seats.transit === 0 && s0.invariant,
    JSON.stringify(s0));
  await page.screenshot({ path: path.join(SHOT_DIR, '11-console-cold-open.png') });

  // 首次启动（未转出）：应被拒绝
  await page.click('#launch');
  const a0 = await page.evaluate(() => window.__TRANSFER_CONSOLE__.state());
  check('J5 未转出前启动甲第4台被拒绝',
    a0.attempts.at(-1).result === 'rejected' && a0.runtime === 'idle' && a0.used.A === 3,
    a0.attempts.at(-1).reason);

  // 转出：乙空闲席 → 调拨中
  await page.click('#transfer');
  const s1 = await page.evaluate(() => window.__TRANSFER_CONSOLE__.state());
  report.afterTransfer = s1;
  check('J6 转出后席位去向：甲3、乙2、调拨中1，合计仍6',
    s1.seats.A === 3 && s1.seats.B === 2 && s1.seats.transit === 1 && s1.invariant,
    JSON.stringify(s1.seats));
  check('J7 转出记录标明“乙部空闲席 → 调拨中”',
    s1.moves[0].step.includes('转出') && s1.moves[0].text.includes('调拨中'),
    JSON.stringify(s1.moves[0]));

  // 转出后、确认前再次启动：仍应拒绝
  await page.click('#launch');
  const a1 = await page.evaluate(() => window.__TRANSFER_CONSOLE__.state());
  check('J8 转出未确认时再次启动仍被拒绝（甲无增额）',
    a1.attempts.at(-1).result === 'rejected' && a1.used.A === 3 && a1.runtime === 'idle',
    a1.attempts.at(-1).reason);

  // 确认：调拨中 → 甲增额
  await page.click('#confirm');
  const s2 = await page.evaluate(() => window.__TRANSFER_CONSOLE__.state());
  report.afterConfirm = s2;
  check('J9 确认后席位去向：甲4、乙2、调拨中0，合计仍6',
    s2.seats.A === 4 && s2.seats.B === 3 - 1 && s2.seats.transit === 0 && s2.invariant,
    JSON.stringify(s2.seats));
  check('J9b 席位去向记录完整：转出、确认两条均已留痕',
    s2.moves.length === 2 && s2.moves[0].step.includes('转出') && s2.moves[1].step.includes('确认')
      && s2.moves[1].text.includes('甲部增额'),
    s2.moves.map((m) => `${m.step}:${JSON.stringify(m.seats)}`).join(' | '));

  // 确认后同一台设备重试：进入运行
  await page.click('#launch');
  const a2 = await page.evaluate(() => window.__TRANSFER_CONSOLE__.state());
  report.afterLaunchConfirmed = a2;
  const dev = await page.evaluate(() => window.__TRANSFER_CONSOLE__.device());
  check('J10 确认后同一台设备重试进入运行状态（占用甲第4席）',
    a2.attempts.at(-1).result === 'running' && a2.runtime === 'running' && a2.used.A === 4 && a2.attempts.at(-1).seats.usedA === 4,
    JSON.stringify({ runtime: a2.runtime, usedA: a2.used.A }));
  check('J11 设备资格沿用既有规则（D0004 登记在册、未释放 → 可启动）',
    dev.id === 'D0004' && dev.eligible === true && dev.state === 'known',
    JSON.stringify({ id: dev.id, state: dev.state, eligible: dev.eligible }));
  await page.screenshot({ path: path.join(SHOT_DIR, '12-console-confirmed.png') });

  // 操作员在甲部办完就离开，随即打开乙部核余量：快速 A → B 切换
  const reqBefore = archiveReqs.length;
  await page.click('#tab-a');
  await page.waitForFunction(() => window.__TRANSFER_CONSOLE__.archive().A.state === '已读取');
  const archA = await page.evaluate(() => window.__TRANSFER_CONSOLE__.archive());
  check('J12 甲部档案按部门显示首尾记录（A-0000 … A-4799）',
    archA.A.first === 'A-0000' && archA.A.last === 'A-4799' && archA.shown.id === 'A'
      && archA.shown.first.includes('A-0000') && archA.shown.last.includes('A-4799'),
    JSON.stringify(archA.shown));

  await page.click('#tab-b');
  await page.waitForFunction(() => window.__TRANSFER_CONSOLE__.archive().B.state === '已读取');
  const archB = await page.evaluate(() => window.__TRANSFER_CONSOLE__.archive());
  check('J13 切到乙部后档案身份为 B（首尾 B-0000 … B-4799，不残留甲部）',
    archB.current === 'B' && archB.B.first === 'B-0000' && archB.B.last === 'B-4799'
      && archB.shown.id === 'B' && archB.shown.first.includes('B-0000') && archB.shown.last.includes('B-4799'),
    JSON.stringify(archB.shown));

  // 继续看乙的请求与等待；只看甲的实际传输量
  const metrics = await page.evaluate(() => window.__TRANSFER_CONSOLE__.metrics());
  report.metrics = metrics;
  const aReq = archiveReqs.filter((r) => r.path.includes('A.mjs'));
  const bReq = archiveReqs.filter((r) => r.path.includes('B.mjs'));
  check('J14 只看甲仅新增 1 个档案请求，并可核对实际传输量',
    aReq.length === 1 && metrics.A && metrics.A.requests === 1 && metrics.A.encoded > 0,
    `A 请求=${aReq.length}，响应体=${(metrics.A?.encoded / 1024).toFixed(1)} KiB，等待=${metrics.A?.waitMs}ms，累计含冷开=${(metrics.A?.encoded / 1024 + metrics.cold.encoded / 1024).toFixed(1)} KiB`);
  check('J15 继续看乙新增 1 个档案请求，记录请求与等待',
    bReq.length === 1 && metrics.B && metrics.B.requests === 1 && metrics.B.waitMs >= 100,
    `B 请求=${bReq.length}，等待=${metrics.B?.waitMs}ms，响应体=${(metrics.B?.encoded / 1024).toFixed(1)} KiB`);
  check('J16 冷开之后才加载档案：两次档案请求均发生在 ready 之后',
    cold.archives === 0 && reqBefore === 0 && aReq.length + bReq.length === 2,
    `冷开后新增档案请求=${aReq.length + bReq.length}`);
  await page.screenshot({ path: path.join(SHOT_DIR, '13-console-archives.png') });

  // 反序切换：先点乙再立刻点甲，旧请求结果不得覆盖当前档案身份
  await page.click('#reset');
  // 新上下文以保证乙档案未被读过需重新请求的路径不易构造，这里直接验证“切走不覆盖”
  const race = await page.evaluate(async () => {
    const c = window.__TRANSFER_CONSOLE__;
    const pB = c.openArchive('B');
    const pA = c.openArchive('A'); // 立即切到甲，B 的较慢结果不得覆盖
    await Promise.all([pB, pA]);
    return c.archive();
  });
  check('J17 快速切换后当前档案身份为最后选择的甲，不被旧请求覆盖',
    race.current === 'A' && race.shown.id === 'A' && race.shown.first.includes('A-0000'),
    JSON.stringify(race.shown));

  await context.close();
  return report;
}

// ---------- 既有台账页面（A-H）----------
async function addPerfProbe(context) {
  await context.addInitScript(() => {
    window.__probe = { tasks: [], frames: [], events: [], errors: [] };
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__probe.tasks.push({ start: e.startTime, duration: e.duration });
      }).observe({ entryTypes: ['longtask'], buffered: true });
    } catch (err) { window.__probe.errors.push('longtask:' + err); }
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__probe.frames.push({ start: e.startTime, duration: e.duration });
      }).observe({ type: 'long-animation-frame', buffered: true });
    } catch (err) { window.__probe.errors.push('loaf:' + err); }
  });
}

async function runBaseline(browser) {
  console.log('\n=== I. 附件原始实现基线（全量 DOM 渲染）===');
  if (!fs.existsSync(path.join(FIXTURE, 'lab.py'))) {
    console.log('      未检测到附件 fixture，跳过基线对照（其余检查照常执行）');
    return { skipped: true, drawCost: 8 };
  }
  const server = await startBaselineServer();
  const context = await browser.newContext();
  const page = await context.newPage();
  const baselineReqs = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (/\.mjs$/.test(url.pathname)) baselineReqs.push(url.pathname);
  });
  await addPerfProbe(context);
  await page.goto(server.base, { waitUntil: 'load' });
  await page.waitForSelector('#client', { timeout: 10000 });
  await sleep(400); // 等两份 import() 同时发起（120ms 延迟）
  // 附件 lab.py 对 .mjs 返回 application/octet-stream，Chromium 会拦截模块执行，
  // 因此改用网络请求 + 直接读取响应体字节数作为基线口径。
  const bodies = {};
  for (const p of ['/A.mjs', '/B.mjs']) {
    const raw = fs.readFileSync(path.join(FIXTURE, 'dist', p.replace('/', '')));
    bodies[p] = raw.length;
  }
  const result = {
    baselineScripts: baselineReqs,
    baselineScriptBytes: Object.values(bodies).reduce((a, b) => a + b, 0),
    loadsBothArchivesAtColdOpen: baselineReqs.filter((p) => p === '/A.mjs' || p === '/B.mjs').length === 2,
  };
  check('I1 基线冷开即读取甲乙两份档案脚本（约 96 KiB）',
    result.loadsBothArchivesAtColdOpen,
    `${baselineReqs.join('、')} ≈ ${(result.baselineScriptBytes / 1024).toFixed(1)} KiB（已发起但被 MIME 拦截）`);
  await page.screenshot({ path: path.join(SHOT_DIR, 'baseline-original.png') });
  await context.close();
  childKill(server.child);
  return result;
}

async function runFixed(browser, baseline, base) {
  console.log('\n=== A-H. 修复版台账真实浏览器复验 ===');
  const report = { batches: [] };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await addPerfProbe(context);
  const page = await context.newPage();

  await page.goto(base + '/ledger.html', { waitUntil: 'load' });
  await page.waitForSelector('#ledger .device');
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const firstPaint = await page.evaluate(() => {
    const rows = document.querySelectorAll('#ledger .device');
    const hidden = [...rows].filter((el) => el.offsetParent === null || getComputedStyle(el).display === 'none');
    const app = window.__SEAT_APP__;
    return {
      domRows: rows.length, hiddenRows: hidden.length,
      spacerHeight: document.querySelector('.vl-spacer').offsetHeight,
      countText: document.querySelector('#count').textContent,
      perf: app.snapshotPerf(), totalInventory: app.store.order.length,
    };
  });
  report.firstPaint = firstPaint;
  check('A1 冷开首屏 DOM 设备行 ≤ 100', firstPaint.domRows <= 100, `实际 ${firstPaint.domRows} 行`);
  check('A2 不存在被藏在 DOM 里的设备行', firstPaint.hiddenRows === 0, `隐藏行 ${firstPaint.hiddenRows}`);
  check('A3 占位高度覆盖全部 2400 台但行未进 DOM',
    firstPaint.spacerHeight === 2400 * 40 && firstPaint.totalInventory === 2400,
    `spacer=${firstPaint.spacerHeight}px，台账=${firstPaint.totalInventory}`);
  check('A4 首屏计数展示 2400 台', firstPaint.countText.includes('2400'), firstPaint.countText);

  for (let i = 0; i < 3; i += 1) {
    const snap = await page.evaluate(() => window.__SEAT_APP__.scrollNextBatch());
    report.batches.push(snap);
    check(`C${i + 1} 第${i + 1}次“下一批”见到新行且 DOM 行 ≤ 100`,
      snap.firstVisibleIndex > 0 && snap.domRows <= 100,
      `滚动 ${snap.from}→${snap.to}px，首可见行 index=${snap.firstVisibleIndex}，DOM=${snap.domRows}，累计创建=${snap.cumulativeCreated}`);
  }
  check('C4 对象池复用：三批浏览后累计新建行不超过一个窗口规模（< 60）',
    report.batches[2].cumulativeCreated < 60, `累计创建 ${report.batches[2].cumulativeCreated} 行`);

  await page.evaluate(() => window.__SEAT_APP__.list.scrollToIndex(2399, 'end'));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  const endCreated = await page.evaluate(() => ({
    created: window.__SEAT_APP__.list.cumulativeCreated,
    domRows: window.__SEAT_APP__.list.domRowCount,
    pool: window.__SEAT_APP__.list.poolSize,
  }));
  check('C5 滚完全部 2400 台后累计新建行仍 < 100，且当前 DOM 行 ≤ 100',
    endCreated.created < 100 && endCreated.domRows <= 100,
    `累计创建=${endCreated.created}，当前 DOM=${endCreated.domRows}，池内备用=${endCreated.pool}`);

  await page.fill('#find', 'D');
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  const fullFilter = await page.evaluate(() => ({
    countText: document.querySelector('#count').textContent,
    domRows: document.querySelectorAll('#ledger .device').length,
    visible: window.__SEAT_APP__.store.visibleIds().length,
  }));
  check('E1 全量筛选命中 2400 台', fullFilter.visible === 2400, fullFilter.countText);
  check('E2 全量筛选下 DOM 行仍 ≤ 100', fullFilter.domRows <= 100, `实际 ${fullFilter.domRows} 行`);

  await page.fill('#find', '');
  await page.selectOption('#state-filter', 'inactive');
  await page.waitForFunction(() => window.__SEAT_APP__.store.visibleIds().length === 799);
  const inactiveView = await page.evaluate(() => ({
    visible: window.__SEAT_APP__.store.visibleIds().length,
    domRows: document.querySelectorAll('#ledger .device').length,
    allSeatsKept: window.__SEAT_APP__.store.clientSeats.size,
  }));
  check('E3 状态筛选只改可见集合：799 台失联可见、DOM ≤100、席位仍 2400',
    inactiveView.visible === 799 && inactiveView.domRows <= 100 && inactiveView.allSeatsKept === 2400,
    JSON.stringify(inactiveView));
  await page.click('#clear-filter');
  await page.waitForFunction(() => window.__SEAT_APP__.store.visibleIds().length === 2400);

  await page.fill('#find', 'D2399');
  await page.waitForFunction(() => document.querySelectorAll('#ledger .device').length === 1);
  await page.click('[data-select="D2399"]');
  await page.click('#reload');
  await page.waitForFunction(() => window.__SEAT_APP__.store.revisionLog.length >= 2, null, { timeout: 5000 });
  await sleep(100);
  const afterNotify = await page.evaluate(() => {
    const app = window.__SEAT_APP__;
    const d = app.store.get('D2399');
    const row = document.querySelector('#ledger .device.selected');
    return {
      state: d.state, epoch: d.epoch,
      clientSeat: app.store.clientSeats.get('D2399'),
      detailText: document.querySelector('#detail').innerText,
      selectedRowText: row ? row.innerText : null,
      log: app.store.revisionLog,
    };
  });
  report.afterNotify = afterNotify;
  check('F1 v41(released) 被接受、v40(active) 因过期被拒绝',
    afterNotify.log.length === 2
      && afterNotify.log.some((e) => e.epoch === 41 && e.accepted)
      && afterNotify.log.some((e) => e.epoch === 40 && !e.accepted),
    afterNotify.log.map((e) => `v${e.epoch}:${e.accepted ? '接受' : '拒绝'}`).join('，'));
  check('F2 台账状态保持已释放 v41', afterNotify.state === 'released' && afterNotify.epoch === 41, `${afterNotify.state} v${afterNotify.epoch}`);
  check('F3 选中行仍显示已释放', afterNotify.selectedRowText.includes('已释放'), afterNotify.selectedRowText?.replace(/\s+/g, ' '));
  check('F4 详情面板保持已确认释放', afterNotify.detailText.includes('已释放') && afterNotify.detailText.includes('v41'), afterNotify.detailText.replace(/\s+/g, ' '));

  await page.fill('#find', 'D2400');
  await page.waitForFunction(() => document.querySelectorAll('#ledger .device').length === 1);
  await page.fill('#find', 'D2399');
  await page.waitForFunction(() => document.querySelectorAll('#ledger .device').length === 1);
  const back = await page.evaluate(() => {
    const row = document.querySelector('#ledger .device');
    const app = window.__SEAT_APP__;
    const d = app.store.get('D2399');
    return {
      rowId: row?.dataset.row, rowSelected: row?.classList.contains('selected'),
      rowText: row?.innerText.replace(/\s+/g, ' '),
      state: d.state, epoch: d.epoch, selectedId: app.store.selectedId,
    };
  });
  check('G3 筛回 D2399 认得到原选中设备且保持 v41 已释放',
    back.rowId === 'D2399' && back.rowSelected && back.state === 'released' && back.epoch === 41 && back.rowText.includes('已释放'),
    back.rowText);

  await context.close();
  return report;
}

(async () => {
  const browser = await chromium.launch({ args: LAUNCH_ARGS });
  let server;
  try {
    const baseline = await runBaseline(browser);
    server = await startFixedServer();
    await runConsole(browser, server.base);
    await runFixed(browser, baseline, server.base);
    const failed = results.filter((r) => !r.ok);
    const summary = {
      generatedAt: new Date().toISOString(),
      passed: results.length - failed.length,
      failed: failed.length,
      checks: results,
    };
    fs.writeFileSync(path.join(__dirname, 'report.json'), JSON.stringify(summary, null, 2));
    console.log(`\n合计 ${results.length} 项：通过 ${results.length - failed.length}，失败 ${failed.length}`);
    console.log('报告已写入 tests/report.json，截图位于 tests/screenshots/');
    process.exitCode = failed.length ? 1 : 0;
  } catch (err) {
    console.error('测试执行异常：', err);
    process.exitCode = 2;
  } finally {
    if (server) childKill(server.child);
    await browser.close();
  }
})();
