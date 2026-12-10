// 夜班验收的负载构造：同一票经过 40 次改派，再把前两段落成真实交接，
// 最后在双湾江运段 R21 留下入闸席核对（承诺 cid 与纸面凭证）。
// 全部通过真实 HTTP 接口办理，与浏览器走同一套事务、幂等和容量校验。

export const NIGHT_LABEL = '海上风电偏航主轴备件';
export const NIGHT_CARGO = {
  label: NIGHT_LABEL,
  origin: 'inland',
  destination: 'wind',
  freightClass: 'precision',
  units: 1,
  mass: 480,
  ready: 420,
  due: 1260,
};

export const GATE_R21_EVIDENCE = '纸面入闸凭证 RZ-SW-R21-07';
export const LOAD_R21_EVIDENCE = '双湾江运装船凭证 ZZ-R21-01';
export const RECEIVE_R21_EVIDENCE = '北堤换装签收 RC-R21-02';
export const GATE_S32_OLD_EVIDENCE = '纸面入闸凭证 RZ-OUT-S32-02';
export const GATE_S32_NEW_EVIDENCE = '纸面入闸凭证 RZ-OUT-S32-03 换承诺复核';
export const LOAD_S32_NEW_EVIDENCE = '北堤装船实际装载 ZZ-S32-C3';
export const RECEIVE_S32_EVIDENCE = '外海检修组签收 RC-S32-03';

export async function apiCall(base, method, path, { key, body } = {}) {
  const response = await fetch(base + '/api' + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(key ? { 'X-Desk-Request': key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) {
    const error = new Error(method + ' ' + path + ' -> ' + response.status + ' ' + json.code + ' ' + json.message);
    error.code = json.code;
    error.status = response.status;
    error.details = json.details;
    throw error;
  }
  return json;
}

export async function seedNightTicket(base) {
  const plan = await apiCall(base, 'POST', '/preview', { key: 'seed-preview', body: { cargo: NIGHT_CARGO } });
  const original = plan.routes.find(route => route.legs.map(leg => leg.id).join(' ') === 'T11 R21 S31');
  if (!original) throw new Error('种子路线 T11 R21 S31 不可用');

  const booked = await apiCall(base, 'POST', '/journeys', { key: 'seed-book', body: { cargo: NIGHT_CARGO, route: original.key } });
  const id = booked.id;
  let version = booked.version;

  // 40 次调整记录：每次释放上一代全部待装承诺并锁回同一方案，时间逐分钟推进。
  for (let i = 0; i < 40; i++) {
    const row = await apiCall(base, 'POST', '/journeys/' + id + '/rebook', {
      key: 'seed-adjust-' + String(i).padStart(2, '0'),
      body: { version, route: original.key, at: 421 + i },
    });
    version = row.version;
  }

  // 前两段完成真实交接，使当前段落在双湾 → 北堤的 R21 江运。
  let row = await apiCall(base, 'POST', '/journeys/' + id + '/handover', {
    key: 'seed-load-t11',
    body: { version, leg: 'T11', kind: 'load', at: 468, evidence: '澄江库区出库装载单 CL-T11-01' },
  });
  version = row.version;
  row = await apiCall(base, 'POST', '/journeys/' + id + '/handover', {
    key: 'seed-receive-t11',
    body: { version, leg: 'T11', kind: 'receive', at: 500, evidence: '双湾中转站到货签收 RC-T11-01' },
  });
  version = row.version;

  const desk = await apiCall(base, 'GET', '/journeys/' + id + '/desk');
  if (desk.current?.leg.id !== 'R21') {
    throw new Error('种子当前段应为 R21，实际为 ' + desk.current?.leg.id);
  }
  const cidR21 = desk.current.cid;
  const dossier = await apiCall(base, 'GET', '/journeys/' + id);
  const planned = dossier.moves.filter(move => move.status === 'planned');
  const cidS31 = planned.find(move => move.leg.id === 'S31')?.cid;
  if (!cidS31) throw new Error('种子缺少 S31 待装承诺');

  // 入闸席在双湾核对 R21 纸面凭证与当时的舱位承诺。
  row = await apiCall(base, 'POST', '/journeys/' + id + '/gate', {
    key: 'seed-gate-r21',
    body: { version, leg: 'R21', cid: cidR21, at: 550, evidence: GATE_R21_EVIDENCE },
  });
  version = row.version;

  // 为“只改后程另一段”准备锚定 S31 的后缀方案（替换为 S32）。
  const suffixPlan = await apiCall(base, 'POST', '/preview', {
    key: 'seed-preview-suffix',
    body: { id, anchor: { cid: cidS31 } },
  });
  const routeS32 = suffixPlan.routes.find(route => route.legs.map(leg => leg.id).join(' ') === 'S32');
  if (!routeS32) throw new Error('后缀方案 S32 不可用');

  return {
    id,
    label: NIGHT_LABEL,
    version,
    cidR21,
    cidS31,
    routeS31Key: original.key,
    routeS32Key: routeS32.key,
    gateR21: GATE_R21_EVIDENCE,
  };
}
