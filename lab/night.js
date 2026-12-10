// 夜班验收：40 次调整的派运、Chromium 141 / 390×844 / 冷缓存 / 弱网 / CPU 降速，
// 从旧详情地址直开到认出可用入闸凭据并开始装载核对（脚本+业务响应 ≤ 19 KiB，
// 操作区非输入 CLS ≤ 0.10）；同一票走完“承诺仍有效”和“同名班次换过承诺”两情形，
// 并在历史展开前后记录请求瀑布。
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBoth } from './bundle.js';
import { launch, profilePage } from './browser.js';
import { makeServer } from '../server/index.js';
import {
  apiCall, seedNightTicket,
  GATE_R21_EVIDENCE, LOAD_R21_EVIDENCE, RECEIVE_R21_EVIDENCE,
  GATE_S32_OLD_EVIDENCE, GATE_S32_NEW_EVIDENCE, LOAD_S32_NEW_EVIDENCE, RECEIVE_S32_EVIDENCE,
} from './night-seed.js';

const distRoot = fileURLToPath(new URL('../dist', import.meta.url));
const budgetBytes = 19 * 1024;
const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail: detail ?? null });
  assert.ok(condition, name + (detail ? '：' + detail : ''));
}

async function waitForText(locator, text, present = true, timeout = 12000) {
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    last = (await locator.textContent().catch(() => '')) ?? '';
    if (present ? last.includes(text) : !last.includes(text)) return last;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('等待文本 ' + JSON.stringify(text) + ' ' + (present ? '出现' : '消失') + ' 失败；最后内容：' + last.slice(0, 300));
}

function waterfall(phase) {
  return {
    name: phase.name,
    activeMs: phase.activeMs,
    layoutShift: phase.layoutShift,
    deskShift: phase.deskShift,
    scripts: phase.scripts.items.map(item => ({ url: item.url, transfer: item.transfer, body: item.body, elapsedMs: item.elapsedMs })),
    data: phase.data.items.map(item => ({ name: item.name, url: item.url, transfer: item.transfer, body: item.body, elapsedMs: item.elapsedMs })),
    other: phase.other.items.map(item => ({ url: item.url, transfer: item.transfer })),
  };
}

await buildBoth(distRoot);
const dir = mkdtempSync(join(tmpdir(), 'transfer-night-'));
const server = makeServer({ root: join(distRoot, 'split'), database: join(dir, 'night.sqlite3') });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;
const report = {
  scenario: 'night-shift-two-confirmations',
  config: {
    viewport: { width: 390, height: 844 }, isMobile: true, coldCache: true,
    network: { latencyMs: 65, downloadBytesPerSecond: 560000, uploadBytesPerSecond: 225000 },
    cpuSlowdown: 3, budgetBytes,
  },
  phases: [], cases: {}, checks: [],
};
const browser = await launch();
const session = await profilePage(browser, true);
const { page, stage, finish } = session;
page.setDefaultTimeout(20000);

try {
  const ticket = await seedNightTicket(base);
  report.ticket = { id: ticket.id, label: ticket.label, adjustmentsAtOpen: 40 };

  // ── 阶段 0：旧派运地址冷开，到认出可用入闸凭据、装载表单可用 ──────────────
  const cold = await stage('旧地址直开·认出可用入闸凭据', async () => {
    await page.goto(base + '/#journey/' + ticket.id, { waitUntil: 'load' });
    await page.getByRole('heading', { name: ticket.label, exact: true }).waitFor();
    await page.locator('#workspace[aria-busy="false"]').waitFor();
    await page.locator('[data-night-desk]').waitFor();
    await page.locator('[data-gate-credential]').waitFor();
    await page.getByText(GATE_R21_EVIDENCE).first().waitFor();
    await page.getByLabel('实际时间').waitFor();
  }, true);
  report.phases.push(waterfall(cold));
  const coldTransfer = cold.scripts.transfer + cold.data.transfer;
  report.coldTransferBytes = coldTransfer;
  check('冷开脚本+业务响应传输 ≤ 19 KiB', coldTransfer <= budgetBytes,
    coldTransfer + ' B（脚本 ' + cold.scripts.transfer + ' + 业务 ' + cold.data.transfer + '）');
  check('操作区非输入累计 CLS ≤ 0.10', cold.deskShift <= 0.10, 'deskShift=' + cold.deskShift);
  check('整页非输入累计 CLS ≤ 0.10', cold.layoutShift <= 0.10, 'layoutShift=' + cold.layoutShift);
  check('窄屏无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth));
  const credentialCid = await page.locator('[data-gate-credential]').getAttribute('data-credential-cid');
  check('首屏凭据绑定种子 R21 承诺 cid', credentialCid === ticket.cidR21, credentialCid);
  const credentialText = await page.locator('[data-gate-credential]').textContent();
  check('首屏可见纸面入闸凭证与有效覆盖段', /RZ-SW-R21-07/.test(credentialText) && /R21/.test(credentialText) && /有效/.test(credentialText));
  check('首屏不出现同名换承诺警告', await page.locator('[data-gate-stale]').count() === 0);

  // ── 阶段 1：展开历史，按所选时间核查，记录瀑布 ───────────────────────────
  const historyPhase = await stage('展开历史·按时间核查先前核对', async () => {
    await page.locator('.history-details > summary', { hasText: '历史办理与时间核查' }).click();
    const evidenceTable = page.getByRole('table', { name: '现场证据' });
    await evidenceTable.waitFor();
    await waitForText(evidenceTable, GATE_R21_EVIDENCE);

    await page.getByLabel('历史截止分钟').fill('540');
    await page.getByRole('button', { name: '查看当时事实' }).click();
    await waitForText(evidenceTable, GATE_R21_EVIDENCE, false);

    await page.getByLabel('历史截止分钟').fill('560');
    await page.getByRole('button', { name: '查看当时事实' }).click();
    await waitForText(evidenceTable, GATE_R21_EVIDENCE, true);
    await waitForText(page.getByRole('table', { name: '班次及实际交接' }), ticket.cidR21.slice(1, 9));
  });
  report.phases.push(waterfall(historyPhase));
  const historyUrls = historyPhase.scripts.items.map(item => item.url).join(' ');
  check('历史展开按需加载 history 块', /history-panel-/.test(historyUrls), historyUrls);
  check('历史展开请求 /history 业务响应', historyPhase.data.items.some(item => /\/history/.test(item.url)));

  const csvAt540 = await (await fetch(base + '/api/journeys/' + ticket.id + '/evidence.csv?at=540')).text();
  const csvAt560 = await (await fetch(base + '/api/journeys/' + ticket.id + '/evidence.csv?at=560')).text();
  const csvFull = await (await fetch(base + '/api/journeys/' + ticket.id + '/evidence.csv')).text();
  check('CSV 截至 540 分钟查不到 550 分的 R21 入闸核对', !csvAt540.includes(GATE_R21_EVIDENCE));
  check('CSV 截至 560 分钟包含 R21 入闸核对与承诺编号',
    csvAt560.includes(GATE_R21_EVIDENCE) && csvAt560.includes(ticket.cidR21));
  check('完整 CSV 保留 40 次调整记录与全部承诺编号',
    (csvFull.match(/调整续派/g) ?? []).length === 40 && csvFull.includes(ticket.cidS31));

  // ── 情形 A：另一席只改后程 S31 → S32，本站 R21 已核对承诺继续有效 ─────────
  const caseA = await stage('情形A·只改后段，R21 核对接着用', async () => {
    const adjusted = await apiCall(base, 'POST', '/journeys/' + ticket.id + '/rebook', {
      key: 'night-case-a-suffix',
      body: { version: ticket.version, anchor: { cid: ticket.cidS31 }, route: ticket.routeS32Key, at: 600 },
    });
    report.cases.caseAAdjustVersion = adjusted.version;

    await page.getByRole('button', { name: '刷新当前状态' }).click();
    await page.locator('#workspace[aria-busy="false"]').waitFor();
    await page.locator('[data-gate-credential]').waitFor();
    const keptCid = await page.locator('[data-gate-credential]').getAttribute('data-credential-cid');
    assert.equal(keptCid, ticket.cidR21, 'Case A：R21 承诺 cid 必须原样保留');
    const cardText = await page.locator('[data-night-desk]').textContent();
    assert.match(cardText, /后程调整/);
    assert.match(cardText, /S32/);

    // 装船席凭仍有效的 R21 入闸核对登记实际装载（携带同一 cid）。
    await page.getByLabel('实际时间').fill('560');
    await page.getByLabel('交接凭证', { exact: true }).fill(LOAD_R21_EVIDENCE);
    await page.getByRole('button', { name: '登记装载', exact: true }).click();
    await page.locator('[data-state="in_transit"]').waitFor();
    await page.getByRole('heading', { name: ticket.label, exact: true }).waitFor();

    await page.getByLabel('实际时间').fill('650');
    await page.getByLabel('交接凭证', { exact: true }).fill(RECEIVE_R21_EVIDENCE);
    await page.getByRole('button', { name: '登记签收', exact: true }).click();
    await page.locator('[data-state="booked"]').waitFor();
    await page.getByRole('heading', { name: ticket.label, exact: true }).waitFor();
    await page.locator('[data-post="gate"] input[name="gate-evidence"]').waitFor();
    return { keptCid };
  });
  report.phases.push(waterfall(caseA));
  check('情形A：后段切换后 R21 入闸核对与承诺 cid 保留，装船席完成装载+签收', true);

  // 装船席早先填写的 R21 装载内容仍可在历史/CSV 查对来处（绑定 cidR21）。
  const dossierAfterA = await apiCall(base, 'GET', '/journeys/' + ticket.id);
  const r21Load = dossierAfterA.events.find(e => e.type === 'loaded' && e.evidence === LOAD_R21_EVIDENCE);
  check('R21 装载事实保留且绑定原承诺 cid（来处可查）', r21Load?.cid === ticket.cidR21 && r21Load.gateSequence != null);

  // ── 情形 B：当前海段 S32 先核对，随后承诺被解除并订回同一班次 S32 ─────────
  const caseBInfo = { cidS32C2: null, cidS32C3: null, finalVersion: null };
  const gateS32 = await stage('情形B-1·装船外港 S32 首次入闸核对', async () => {
    await page.getByLabel('入闸核对时间').fill('790');
    await page.getByLabel('纸面入闸凭证').fill(GATE_S32_OLD_EVIDENCE);
    await page.getByRole('button', { name: '确认入闸核对' }).click();
    await page.locator('[data-gate-credential]').waitFor();
    await waitForText(page.locator('[data-gate-credential]'), GATE_S32_OLD_EVIDENCE);
  });
  report.phases.push(waterfall(gateS32));

  const deskBeforeB = await apiCall(base, 'GET', '/journeys/' + ticket.id + '/desk');
  const cidS32C2 = deskBeforeB.current.cid;
  const versionBeforeB = deskBeforeB.version;
  const suffixPlanB = await apiCall(base, 'POST', '/preview', {
    key: 'night-preview-b', body: { id: ticket.id, anchor: { cid: cidS32C2 } },
  });
  const routeSameS32 = suffixPlanB.routes.find(route => route.legs.map(leg => leg.id).join(' ') === 'S32');
  check('情形B：锚定 S32 的后缀方案仍含同名班次 S32', Boolean(routeSameS32));

  const caseB = await stage('情形B-2·解除后订回同名 S32，旧核对失效需重核', async () => {
    const switched = await apiCall(base, 'POST', '/journeys/' + ticket.id + '/rebook', {
      key: 'night-case-b-rebook',
      body: { version: versionBeforeB, anchor: { cid: cidS32C2 }, route: routeSameS32.key, at: 805 },
    });
    const plannedS32 = switched.moves.filter(move => move.status === 'planned' && move.leg.id === 'S32');
    assert.equal(plannedS32.length, 1);
    const cidS32C3 = plannedS32[0].cid;
    const oldMove = switched.moves.find(move => move.cid === cidS32C2);
    assert.equal(oldMove.status, 'released');

    // 旧 cid 的装载/核对尝试必须被服务端拒绝：旧填写不能成为新承诺的证明。
    const staleLoad = await fetch(base + '/api/journeys/' + ticket.id + '/handover', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desk-Request': 'night-stale-load' },
      body: JSON.stringify({ version: switched.version, leg: 'S32', cid: cidS32C2, kind: 'load', at: 800, evidence: '旧页面残留填写' }),
    });
    const staleLoadJson = await staleLoad.json();
    check('旧承诺 cid 不能用于新承诺装载（服务端拒绝）', staleLoad.status === 409 && staleLoadJson.code === 'commitment_changed',
      staleLoad.status + ' ' + staleLoadJson.code);
    const staleGate = await fetch(base + '/api/journeys/' + ticket.id + '/gate', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desk-Request': 'night-stale-gate' },
      body: JSON.stringify({ version: switched.version, leg: 'S32', cid: cidS32C2, at: 795, evidence: '旧凭证重复提交' }),
    });
    const staleGateJson = await staleGate.json();
    check('已解除承诺不能再次确认', staleGate.status === 409 && staleGateJson.code === 'commitment_released',
      staleGate.status + ' ' + staleGateJson.code);

    await page.getByRole('button', { name: '刷新当前状态' }).click();
    await page.locator('#workspace[aria-busy="false"]').waitFor();
    await page.locator('[data-gate-stale]').waitFor();
    await waitForText(page.locator('[data-gate-stale]'), GATE_S32_OLD_EVIDENCE);
    check('页面当前有效凭据位不显示旧核对', await page.locator('[data-gate-credential]').count() === 0);
    const staleText = await page.locator('[data-gate-stale]').textContent();
    check('警告标明同名班次换过承诺并要求重新确认', /同名班次已换过承诺/.test(staleText) && /重新确认/.test(staleText));

    // 历史中仍可查对旧核对与装船席早先内容的来处。
    await page.locator('.history-details > summary', { hasText: '历史办理与时间核查' }).click();
    const evidenceTable = page.getByRole('table', { name: '现场证据' });
    await evidenceTable.waitFor();
    await waitForText(evidenceTable, GATE_S32_OLD_EVIDENCE);
    await waitForText(evidenceTable, LOAD_R21_EVIDENCE);

    // 入闸席对新承诺重新确认。
    await page.locator('.history-details > summary', { hasText: '历史办理与时间核查' }).click(); // 折叠回去，露出办理台
    await page.getByLabel('入闸核对时间').fill('800');
    await page.getByLabel('纸面入闸凭证').fill(GATE_S32_NEW_EVIDENCE);
    await page.getByRole('button', { name: '确认入闸核对' }).click();
    await page.locator('[data-gate-credential]').waitFor();
    await waitForText(page.locator('[data-gate-credential]'), GATE_S32_NEW_EVIDENCE);
    const newCid = await page.locator('[data-gate-credential]').getAttribute('data-credential-cid');
    check('重新确认绑定新承诺 cid C3', newCid === cidS32C3, newCid);

    // 装船席对新承诺重新登记装载并签收，票最终送达。
    await page.getByLabel('实际时间').fill('803');
    await page.getByLabel('交接凭证', { exact: true }).fill(LOAD_S32_NEW_EVIDENCE);
    await page.getByRole('button', { name: '登记装载', exact: true }).click();
    await page.locator('[data-state="in_transit"]').waitFor();
    await page.getByRole('heading', { name: ticket.label, exact: true }).waitFor();
    await page.getByLabel('实际时间').fill('900');
    await page.getByLabel('交接凭证', { exact: true }).fill(RECEIVE_S32_EVIDENCE);
    await page.getByRole('button', { name: '登记签收', exact: true }).click();
    await page.locator('[data-state="delivered"]').waitFor();
    await page.getByRole('heading', { name: ticket.label, exact: true }).waitFor();
    Object.assign(caseBInfo, { cidS32C2, cidS32C3, finalVersion: switched.version });
  });
  report.phases.push(waterfall(caseB));
  report.cases.caseB = caseBInfo;
  check('情形B：旧核对失效 → 入闸席对同名新承诺重核 → 装船席完成新承诺装载签收', true);

  // ── 终态服务端事实：两岗事实、原舱位、切换历史均未被抹掉 ──────────────────
  const finalRow = await apiCall(base, 'GET', '/journeys/' + ticket.id);
  check('终态 delivered', finalRow.state === 'delivered');
  const gates = finalRow.events.filter(e => e.type === 'gate_checked');
  check('三次入闸核对（R21、S32旧、S32新）全部留痕',
    gates.length === 3 && gates.some(e => e.evidence === GATE_R21_EVIDENCE && e.cid === ticket.cidR21)
    && gates.some(e => e.evidence === GATE_S32_OLD_EVIDENCE && e.cid === caseBInfo.cidS32C2)
    && gates.some(e => e.evidence === GATE_S32_NEW_EVIDENCE && e.cid === caseBInfo.cidS32C3));
  const finalLoad = finalRow.events.find(e => e.type === 'loaded' && e.evidence === LOAD_S32_NEW_EVIDENCE);
  check('新承诺装载事实绑定 C3 且关联新入闸核对序号', finalLoad?.cid === caseBInfo.cidS32C3 && finalLoad.gateSequence != null);
  const outerCapacity = await apiCall(base, 'GET', '/capacity?place=outer');
  const s32 = outerCapacity.legs.find(leg => leg.id === 'S32');
  check('S32 台账只计最终 C3 实际使用（旧 C2 已释放不计）',
    s32.usedSlots === 1 && s32.usedMass === 480
    && s32.references.some(ref => ref.id === ticket.id && ref.status === 'received'),
    JSON.stringify({ usedSlots: s32.usedSlots, usedMass: s32.usedMass, refs: s32.references.map(r => r.status) }));
  const finalCsv = await (await fetch(base + '/api/journeys/' + ticket.id + '/evidence.csv')).text();
  check('最终 CSV 同时保留旧/新入闸凭证、两岗装载内容与承诺编号',
    [GATE_R21_EVIDENCE, GATE_S32_OLD_EVIDENCE, GATE_S32_NEW_EVIDENCE, LOAD_R21_EVIDENCE, LOAD_S32_NEW_EVIDENCE]
      .every(text => finalCsv.includes(text)));

  const profile = await finish();
  report.pageErrors = profile.errors;
  check('浏览器无 pageerror', profile.errors.length === 0, profile.errors.join(' | '));
  report.coverage = profile.coverage.map(item => ({ url: item.url, units: item.units, usedUnits: item.usedUnits }));
  report.metrics = profile.metrics;
  report.checks = results;
  report.ok = results.every(item => item.ok);
} catch (error) {
  report.ok = false;
  report.checks = results;
  report.fatal = { message: error.message, stack: error.stack?.split('\n').slice(0, 6).join('\n') };
  try {
    const profile = await finish();
    report.pageErrors = profile.errors;
  } catch { /* ignore */ }
  console.error('夜间验收失败：', error);
} finally {
  report.checks = results;
  writeFileSync('/tmp/night-report.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    ok: report.ok,
    chromium: browser.version(),
    coldTransferBytes: report.coldTransferBytes,
    budgetBytes,
    checks: report.checks,
    phases: report.phases.map(p => ({
      name: p.name,
      scriptsTransfer: p.scripts.reduce((s, i) => s + i.transfer, 0),
      dataTransfer: p.data.reduce((s, i) => s + i.transfer, 0),
      cls: p.layoutShift, deskCls: p.deskShift,
      scripts: p.scripts.length, data: p.data.length,
    })),
    fatal: report.fatal?.message,
    pageErrors: report.pageErrors,
  }, null, 2));
  await session.close();
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  setTimeout(() => process.exit(report.ok ? 0 : 1), 200);
}
