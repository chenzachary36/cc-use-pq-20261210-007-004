import { randomUUID } from 'node:crypto';
import { allocate, releasePending } from './capacity.js';
import { integer, note, reject, revision } from './errors.js';
import { originOf, shipment } from '../network/itinerary.js';
import { earliestCutoff } from '../network/schedule.js';

function append(row, type, facts) {
  row.events.push({ sequence: row.events.length + 1, type, ...facts });
}

export function nextMove(row) {
  return row.moves.find(move => move.status === 'in_transit' || move.status === 'planned');
}

export function startOf(row) {
  if (row.state !== 'booked' && row.state !== 'needs_replan') {
    reject('journey_active', '在途、完成或撤回的任务不能生成续派方案');
  }
  const last = row.moves.findLast(move => move.status === 'received');
  if (last) {
    return { from: last.leg.to, ready: last.received, incoming: true };
  }
  return originOf(row.cargo);
}

function verifyVersion(row, input) {
  if (row.version !== revision(input.version)) {
    reject('version_changed', '此记录已有更新，请查看当前交接状态');
  }
}

// 按承诺编号或班次定位当前链路上的段。同一班次可能对应多个历史承诺，
// 因此优先用 cid 精确匹配；只给 leg 时仅在该班次存在唯一待装承诺时解析。
export function findCommitment(row, { leg, cid } = {}) {
  if (cid) {
    const byCid = row.moves.find(move => move.cid === cid);
    if (!byCid) reject('commitment_unknown', '查不到该舱位承诺，请刷新当前凭据', 409);
    if (leg && byCid.leg.id !== leg) {
      reject('commitment_mismatch', '承诺编号与班次不一致，请按页面当前凭据办理', 409);
    }
    return byCid;
  }
  const live = row.moves.filter(move => move.leg.id === leg && move.status === 'planned');
  if (live.length === 1) return live[0];
  if (live.length > 1) reject('commitment_ambiguous', '同一班次存在多份承诺，请选择具体承诺编号', 409);
  const anyLeg = row.moves.find(move => move.leg.id === leg);
  if (anyLeg?.status === 'released') {
    reject('commitment_released', '该班次的原承运承诺已解除；若已重新订回，请对新承诺重新入闸核对', 409);
  }
  reject('leg_changed', '请按当前班次办理交接');
}

// 段级调整的起点：保留锚点之前已经生效或已核对的段，只替换锚点及其后段。
export function suffixStart(row, anchor) {
  const chain = row.moves.filter(move => move.status !== 'released');
  let index = -1;
  if (anchor?.cid) index = chain.findIndex(move => move.cid === anchor.cid);
  else if (anchor?.leg) index = chain.findIndex(move => move.leg.id === anchor.leg && move.status === 'planned');
  if (index < 0) reject('anchor_missing', '找不到要调整的当前段承诺，请刷新后重试', 409);
  const target = chain[index];
  if (target.status !== 'planned') {
    reject('anchor_active', '已装载或已签收的段是生效事实，不能作为调整起点', 409);
  }
  const previous = chain[index - 1];
  if (!previous) return startOf(row);
  if (previous.status === 'received') {
    return { from: previous.leg.to, ready: previous.received, incoming: true };
  }
  // 前一段是待装承诺（可能已完成入闸核对）：按计划到达时刻接续，换装时间仍计入。
  return { from: previous.leg.to, ready: previous.leg.arrive, incoming: true };
}

export function book(context, input) {
  const cargo = shipment(input.cargo ?? {}, context.schedule);
  const start = originOf(cargo);
  const moves = allocate(context, cargo, start, input.route);
  const row = { id: randomUUID(), version: 1, state: 'booked', cargo, moves, events: [] };
  append(row, 'booked', { at: start.ready, legs: moves.map(move => move.leg.id), facility: start.from });
  return row;
}

function adjustmentAt(input, schedule) {
  return input.at === undefined ? null : integer(input.at, '调整时间', schedule.startsAt, 2879);
}

export function rebook(context, row, input) {
  verifyVersion(row, input);
  const anchor = input.anchor && (input.anchor.cid || input.anchor.leg)
    ? { cid: input.anchor.cid ?? null, leg: input.anchor.leg ?? null }
    : null;
  const start = anchor ? suffixStart(row, anchor) : startOf(row);
  const moves = allocate(context, row.cargo, start, input.route, row.id);
  const at = adjustmentAt(input, context.schedule) ?? start.ready;

  let released;
  const releasedCommits = [];
  let anchorFact = null;
  if (anchor) {
    const chain = row.moves.filter(move => move.status !== 'released');
    const index = anchor.cid
      ? chain.findIndex(move => move.cid === anchor.cid)
      : chain.findIndex(move => move.leg.id === anchor.leg && move.status === 'planned');
    if (index < 0) reject('anchor_missing', '找不到要调整的当前段承诺，请刷新后重试', 409);
    const target = chain[index];
    if (target.status !== 'planned') reject('anchor_active', '已装载或已签收的段是生效事实，不能作为调整起点', 409);
    anchorFact = { anchorLeg: target.leg.id, anchorCid: target.cid };
    released = [];
    for (const move of chain.slice(index)) {
      if (move.status !== 'planned') continue;
      move.status = 'released';
      released.push(move.leg.id);
      releasedCommits.push({ cid: move.cid, leg: move.leg.id });
    }
  } else {
    const pending = row.moves.filter(move => move.status === 'planned');
    released = releasePending(row);
    releasedCommits.push(...pending.map(move => ({ cid: move.cid, leg: move.leg.id })));
  }
  row.moves.push(...moves);
  // 段级调整可能保留已装船在途的前缀段；存在在途路段时状态必须仍是 in_transit，
  // 否则与 invariants 的“只能有一个实际在途路段”一致性校验冲突。
  row.state = row.moves.some(move => move.status === 'in_transit') ? 'in_transit' : 'booked';
  const facts = {
    at, legs: moves.map(move => move.leg.id), released, facility: start.from,
  };
  if (anchor) {
    Object.assign(facts, {
      scope: 'suffix',
      ...anchorFact,
      releasedCommits,
      addedCids: moves.map(move => move.cid),
    });
  }
  append(row, 'rebooked', facts);
}

// 入闸席独立确认：核对纸面入闸凭证上的具体班次与当时锁定的舱位承诺（cid）。
// 该确认只绑定承诺，不改变路段状态；承诺被解除后确认自然失效，重新订回需再次核对。
export function gate(context, row, input) {
  verifyVersion(row, input);
  const move = findCommitment(row, { leg: input.leg, cid: input.cid });
  if (move.status === 'released') {
    reject('commitment_released', '该承运承诺已解除；若已订回同一班次，请对新承诺重新入闸核对', 409);
  }
  if (move.status !== 'planned') {
    reject('gate_closed', '该承诺已进入装载或交接，入闸核对须在装载前完成', 409);
  }
  const at = integer(input.at, '入闸核对时间', context.schedule.startsAt, 2879);
  if (at < row.cargo.ready) reject('gate_window', '入闸核对时间不能早于货件备妥时间', 400);
  if (at > move.leg.cutoff) reject('gate_window', '入闸核对时间晚于该班次接货截止', 400);
  const evidence = note(input.evidence);
  append(row, 'gate_checked', {
    at, leg: move.leg.id, cid: move.cid, facility: move.leg.from, evidence, desk: 'gate',
  });
}

function load(context, row, move, at, evidence) {
  if (move.status !== 'planned') reject('already_loaded', '该班次已装载，请登记签收');
  const start = startOf(row);
  const ready = earliestCutoff(context.index, move.leg.from, start.ready, row.cargo.freightClass, start.incoming);
  if (at < ready || at > move.leg.cutoff) {
    reject('loading_window', '装载登记须在备妥并完成换装后、接货截止前');
  }
  move.status = 'in_transit';
  move.loaded = at;
  row.state = 'in_transit';
  const gateEvent = [...row.events].reverse()
    .find(event => event.type === 'gate_checked' && event.cid === move.cid);
  append(row, 'loaded', {
    at, leg: move.leg.id, cid: move.cid, facility: move.leg.from, evidence,
    ...(gateEvent ? { gateSequence: gateEvent.sequence } : {}),
  });
}

function receive(context, row, move, at, evidence) {
  if (move.status !== 'in_transit') reject('load_required', '签收前需有本班装载凭证');
  if (at < move.leg.depart || at < move.loaded) {
    reject('receive_window', '签收时间不得早于班次出发');
  }
  move.status = 'received';
  move.received = at;
  append(row, 'received', { at, leg: move.leg.id, cid: move.cid, facility: move.leg.to, evidence });
  const next = nextMove(row);
  if (!next) {
    row.state = 'delivered';
    append(row, 'delivered', { at, facility: move.leg.to, late: at > row.cargo.due });
    return;
  }
  const ready = earliestCutoff(context.index, move.leg.to, at, row.cargo.freightClass, true);
  if (ready > next.leg.cutoff) {
    const released = releasePending(row);
    row.state = 'needs_replan';
    append(row, 'missed_transfer', { at, facility: move.leg.to, ready, cutoff: next.leg.cutoff, released });
  } else {
    row.state = 'booked';
  }
}

export function handover(context, row, input) {
  verifyVersion(row, input);
  const move = nextMove(row);
  if (!move || input.leg !== move.leg.id) reject('leg_changed', '请按当前班次办理交接');
  if (input.cid !== undefined && input.cid !== null && input.cid !== move.cid) {
    reject('commitment_changed', '该页面对应的舱位承诺已更换，旧填写内容不能作为新承诺的装载证明，请按当前凭据重新核对');
  }
  const at = integer(input.at, '证据时间', context.schedule.startsAt, 2879);
  const evidence = note(input.evidence);
  if (input.kind === 'load') {
    load(context, row, move, at, evidence);
  } else if (input.kind === 'receive') {
    receive(context, row, move, at, evidence);
  } else {
    reject('invalid_kind', '请选择装载或签收', 400);
  }
}

export function cancel(_context, row, input) {
  verifyVersion(row, input);
  if (row.state !== 'booked' || row.moves.some(move => move.status === 'received')) {
    reject('already_started', '已启程的任务须保留实际交接，不可撤回');
  }
  const released = releasePending(row);
  row.state = 'cancelled';
  append(row, 'cancelled', { at: row.cargo.ready, released, reason: note(input.reason) });
}
