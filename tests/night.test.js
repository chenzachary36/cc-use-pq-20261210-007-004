import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../server/index.js';
import { deck, preview, pick, book, move, baseline } from './cases.js';
import { nightDesk, historyView } from '../dispatch/night.js';
import { exportEvidence } from '../dispatch/evidence.js';

const GATE = '纸面入闸凭证 RZ-TEST-01';

function routeKey(db, identifiers = 'T11 R21 S31') {
  return pick(preview(db), identifiers).key;
}

test('入闸核对绑定具体承诺 cid；同名班次解除后订回必须重新核对，旧装载不能证明新承诺', (t) => {
  const db = deck(t);
  const key = routeKey(db);
  const row = db.action('book', null, 'book-main', { cargo: baseline, route: key });
  const oldT11 = row.moves[0];
  assert.equal(oldT11.leg.id, 'T11');
  assert.ok(oldT11.cid.startsWith('c'));

  // 入闸席确认自己核对的班次与当时的舱位承诺。
  const gated = db.action('gate', row.id, 'gate-1', {
    version: 1, leg: 'T11', cid: oldT11.cid, at: 450, evidence: GATE,
  });
  assert.equal(gated.version, 2);
  assert.equal(gated.events.at(-1).type, 'gate_checked');
  assert.equal(gated.events.at(-1).cid, oldT11.cid);
  let desk = nightDesk(db.get(row.id), db.schedule());
  assert.equal(desk.current.leg.id, 'T11');
  assert.equal(desk.current.gate.cid, oldT11.cid);
  assert.equal(desk.current.credentialValid, true);

  // 本站承诺被解除，并重新订回同一班次 T11（新 cid）。
  const switched = db.action('rebook', row.id, 'switch-same-shift', {
    version: 2, anchor: { cid: oldT11.cid }, route: key, at: 430,
  });
  const newT11 = switched.moves.find(move => move.leg.id === 'T11' && move.status === 'planned');
  assert.notEqual(newT11.cid, oldT11.cid);
  assert.equal(switched.moves.find(move => move.cid === oldT11.cid).status, 'released');

  desk = nightDesk(db.get(row.id), db.schedule());
  assert.equal(desk.current.cid, newT11.cid);
  assert.equal(desk.current.gate, null);
  assert.equal(desk.current.staleGate?.cid, oldT11.cid);
  assert.equal(desk.current.staleGate.evidence, GATE);
  assert.equal(desk.current.credentialValid, false);

  // 旧承诺的核对与旧填写内容都不能用于新承诺。
  assert.throws(() => db.action('gate', row.id, 'gate-old', {
    version: 3, leg: 'T11', cid: oldT11.cid, at: 450, evidence: GATE,
  }), { code: 'commitment_released' });
  assert.throws(() => db.action('handover', row.id, 'load-old-cid', {
    version: 3, leg: 'T11', cid: oldT11.cid, kind: 'load', at: 468, evidence: '装船席旧填写',
  }), { code: 'commitment_changed' });

  // 入闸席对新承诺重新确认，装船席才能把装载事实挂到新 cid。
  const regated = db.action('gate', row.id, 'gate-2', {
    version: 3, leg: 'T11', cid: newT11.cid, at: 452, evidence: '纸面入闸凭证 RZ-TEST-02 换承诺复核',
  });
  const loaded = db.action('handover', row.id, 'load-new-cid', {
    version: 4, leg: 'T11', cid: newT11.cid, kind: 'load', at: 468, evidence: '新承诺实际装载 ZZ-NEW',
  });
  const loadEvent = loaded.events.find(event => event.type === 'loaded');
  assert.equal(loadEvent.cid, newT11.cid);
  assert.equal(loadEvent.gateSequence, regated.events.at(-1).sequence);

  // 旧核对与旧承诺仍可查对来处，没有被切换抹掉。
  const finalRow = db.get(row.id);
  assert.ok(finalRow.events.some(e => e.type === 'gate_checked' && e.cid === oldT11.cid && e.evidence === GATE));
  const csv = exportEvidence(finalRow, db.schedule());
  assert.ok(csv.includes(GATE));
  assert.ok(csv.includes(oldT11.cid));
  assert.ok(csv.includes(newT11.cid));
  assert.ok(csv.includes('新承诺实际装载 ZZ-NEW'));
});

test('只调整以后才走的后段时，本站已入闸核对的承诺按 cid 原样保留并可继续装载', (t) => {
  const db = deck(t);
  const row = book(db, 'book-segment');
  const loadedT11 = move(db, row, 'load', 468, '澄江装载');
  const receivedT11 = move(db, loadedT11, 'receive', 500, '双湾签收');
  assert.equal(receivedT11.state, 'booked');

  const r21 = receivedT11.moves.find(move => move.leg.id === 'R21');
  const s31 = receivedT11.moves.find(move => move.leg.id === 'S31');
  const gated = db.action('gate', receivedT11.id, 'gate-r21', {
    version: receivedT11.version, leg: 'R21', cid: r21.cid, at: 550, evidence: '双湾纸面入闸 RZ-R21',
  });
  assert.equal(gated.version, 4);

  // 锚定后段 S31 的后缀方案：起点按 R21 计划到达 + 换装时长计算。
  const plan = db.preview({ id: row.id, anchor: { cid: s31.cid } });
  assert.deepEqual(plan.start, { from: 'outer', ready: 650, incoming: true });
  const s32 = pick(plan, 'S32');
  assert.ok(s32, '锚定 S31 的后缀应能改到 S32');

  const adjusted = db.action('rebook', row.id, 'adjust-later-segment', {
    version: 4, anchor: { cid: s31.cid }, route: s32.key, at: 600,
  });
  const keptR21 = adjusted.moves.find(move => move.cid === r21.cid);
  assert.equal(keptR21.status, 'planned', '本站 R21 承诺不得被后段调整释放');
  assert.equal(adjusted.moves.find(move => move.cid === s31.cid).status, 'released');
  const newS32 = adjusted.moves.filter(move => move.status === 'planned').find(move => move.leg.id === 'S32');
  assert.ok(newS32 && newS32.cid !== s31.cid);

  const desk = nightDesk(db.get(row.id), db.schedule());
  assert.equal(desk.current.leg.id, 'R21');
  assert.equal(desk.current.cid, r21.cid);
  assert.equal(desk.current.credentialValid, true);
  assert.equal(desk.latestAdjustment.scope, 'suffix');
  assert.deepEqual(desk.latestAdjustment.legs, ['S32']);

  // 装船席接着用同一份 R21 承诺登记装载，事实挂在保留的 cid 上。
  const r21Loaded = db.action('handover', row.id, 'load-r21-kept', {
    version: adjusted.version, leg: 'R21', cid: r21.cid, kind: 'load', at: 560, evidence: '双湾江运装载 ZZ-R21',
  });
  assert.equal(r21Loaded.state, 'in_transit');
  assert.equal(r21Loaded.events.at(-1).cid, r21.cid);
  assert.equal(db.capacity().find(leg => leg.id === 'R21').usedMass, 480);
  assert.equal(db.capacity().find(leg => leg.id === 'S31').usedSlots, 0);
  assert.equal(db.capacity().find(leg => leg.id === 'S32').usedSlots, 1);
});

test('40 次调整的派运：首屏 desk 载荷保持瘦小，历史视图与 CSV 支持按所选时间核查', (t) => {
  const db = deck(t);
  const key = pick(preview(db), 'T11 R21 S31').key;
  const booked = db.action('book', null, 'book-load40', { cargo: baseline, route: key });
  const id = booked.id;
  for (let i = 0; i < 40; i++) {
    db.action('rebook', id, 'load40-adj-' + String(i).padStart(2, '0'), {
      version: 1 + i, route: key, at: 421 + i,
    });
  }
  const row = db.get(id);
  assert.equal(row.events.filter(e => e.type === 'rebooked').length, 40);
  assert.equal(row.moves.length, 123);

  const desk = nightDesk(row, db.schedule());
  assert.equal(desk.adjustments, 40);
  assert.equal(desk.eventCount, 41);
  assert.ok(JSON.stringify(desk).length < 3000, 'desk 首屏载荷应与历史规模解耦，实际 ' + JSON.stringify(desk).length);

  const at420 = historyView(row, db.schedule(), 420);
  assert.equal(at420.events.length, 1, '420 分只有锁定事件');
  const at460 = historyView(row, db.schedule(), 460);
  assert.equal(at460.events.length, 41, '460 分应包含全部 40 次调整');
  assert.equal(at460.moves.length, 123, '台账始终保留全部承诺行');

  const csvEarly = exportEvidence(row, db.schedule(), 420);
  const csvLate = exportEvidence(row, db.schedule(), 460);
  assert.ok(!csvEarly.includes('调整续派'));
  assert.equal((csvLate.match(/调整续派/g) ?? []).length, 40);
  assert.ok(csvLate.includes('承诺编号'));
});

test('实物已装船后，在途段事实与原舱位不被后续切换抹掉，且不能把在途段当调整起点', (t) => {
  const db = deck(t);
  const key = pick(preview(db), 'T11 R21 S31').key;
  const row = db.action('book', null, 'book-shipped', { cargo: baseline, route: key });
  const t11 = row.moves[0];
  const loadedT11 = db.action('handover', row.id, 'ship-load-t11', {
    version: 1, leg: 'T11', cid: t11.cid, kind: 'load', at: 450, evidence: '实物已装短驳车',
  });
  assert.equal(loadedT11.moves[0].status, 'in_transit');

  // 试图以已装载的 T11 为锚点调整必须被拒绝（生效事实不可重写）。
  assert.throws(() => db.action('rebook', row.id, 'anchor-loaded', {
    version: 2, anchor: { cid: t11.cid }, route: key,
  }), { code: 'anchor_active' });

  // 只调整更后段 R21/S31 的方案：锚定 R21（仍待装），保留在途 T11 及其占用。
  const r21 = loadedT11.moves.find(move => move.leg.id === 'R21');
  const plan = db.preview({ id: row.id, anchor: { cid: r21.cid } });
  const alternative = pick(plan, 'R22 S32');
  const switched = db.action('rebook', row.id, 'switch-after-ship', {
    version: 2, anchor: { cid: r21.cid }, route: alternative.key, at: 480,
  });
  const keptT11 = switched.moves.find(move => move.cid === t11.cid);
  assert.equal(keptT11.status, 'in_transit');
  assert.equal(keptT11.loaded, 450);
  assert.equal(switched.events.find(e => e.type === 'loaded' && e.cid === t11.cid).evidence, '实物已装短驳车');
  const t11Ledger = db.capacity().find(leg => leg.id === 'T11');
  assert.equal(t11Ledger.usedMass, 480, '已装船/在途的原舱位仍计入真实使用量');
  assert.ok(t11Ledger.references.some(ref => ref.id === row.id && ref.status === 'in_transit'));
  const csv = exportEvidence(db.get(row.id), db.schedule());
  assert.ok(csv.includes('实物已装短驳车'));
  assert.ok(csv.includes(t11.cid));
});

test('desk/history/gate 与时间 CSV 经 HTTP 路由可用，路径式详情地址返回页面外壳', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'night-http-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>联运</title><main>详情外壳</main>');
  const server = makeServer({ root });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (path, key, body) => fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desk-Request': key }, body: JSON.stringify(body),
  });

  const plan = await (await post('/api/preview', 'p', { cargo: {
    label: 'HTTP 夜票', origin: 'inland', destination: 'wind', freightClass: 'precision',
    units: 1, mass: 480, ready: 420, due: 1260,
  } })).json();
  const route = plan.routes.find(r => r.legs.map(l => l.id).join(' ') === 'T11 R21 S31');
  const created = await (await post('/api/journeys', 'b', {
    cargo: { label: 'HTTP 夜票', origin: 'inland', destination: 'wind', freightClass: 'precision', units: 1, mass: 480, ready: 420, due: 1260 },
    route: route.key,
  })).json();
  const endpoint = '/api/journeys/' + created.id;

  const deskRes = await fetch(base + endpoint + '/desk');
  assert.equal(deskRes.status, 200);
  const desk = await deskRes.json();
  assert.equal(desk.current.leg.id, 'T11');
  assert.equal(desk.current.gate, null);

  const gateRes = await post(endpoint + '/gate', 'g1', {
    version: 1, leg: 'T11', cid: desk.current.cid, at: 450, evidence: 'HTTP 纸面入闸凭证',
  });
  assert.equal(gateRes.status, 200);
  const desk2 = await (await fetch(base + endpoint + '/desk')).json();
  assert.equal(desk2.current.gate.evidence, 'HTTP 纸面入闸凭证');

  const history = await (await fetch(base + endpoint + '/history?at=450')).json();
  assert.ok(history.events.some(e => e.type === 'gate_checked'));
  const csv = await (await fetch(base + endpoint + '/evidence.csv?at=450')).text();
  assert.ok(csv.includes('HTTP 纸面入闸凭证'));
  const csvEarly = await (await fetch(base + endpoint + '/evidence.csv?at=419')).text();
  assert.equal(csvEarly.includes('HTTP 纸面入闸凭证'), false);

  const badGate = await post(endpoint + '/gate', 'g2', { version: 2, leg: 'T11', cid: 'c-doesnotexist', at: 450, evidence: 'x' });
  assert.equal(badGate.status, 409);
  assert.equal((await badGate.json()).code, 'commitment_unknown');

  const missing = await fetch(base + '/api/journeys/' + '0'.repeat(36) + '/desk');
  assert.equal(missing.status, 404);

  const pathPage = await fetch(base + '/journey/' + created.id);
  assert.equal(pathPage.status, 200);
  assert.match(await pathPage.text(), /详情外壳/);
});
