import { reject } from './errors.js';

// 详情首屏只返回船边当前要办的那一段及其两岗凭据状态；
// 40 次调整产生的完整台账与事件由 /history 展开时按需读取。
export function nextOpenMove(row) {
  return row.moves.find(move => move.status === 'in_transit' || move.status === 'planned') ?? null;
}

function latestGate(row, cid) {
  for (let i = row.events.length - 1; i >= 0; i--) {
    const event = row.events[i];
    if (event.type === 'gate_checked' && event.cid === cid) return event;
  }
  return null;
}

function latestLoaded(row, cid) {
  for (let i = row.events.length - 1; i >= 0; i--) {
    const event = row.events[i];
    if (event.type === 'loaded' && event.cid === cid) return event;
  }
  return null;
}

function shortCid(cid) {
  return typeof cid === 'string' ? cid.slice(1, 9) : '';
}

export function adjustmentCount(row) {
  return row.events.filter(event => event.type === 'rebooked').length;
}

export function nightDesk(row, schedule) {
  const labels = new Map(schedule.facilities.map(facility => [facility.id, facility.label]));
  const base = {
    id: row.id,
    version: row.version,
    state: row.state,
    label: row.cargo.label,
    day: schedule.day,
    originLabel: labels.get(row.cargo.origin) ?? row.cargo.origin,
    destinationLabel: labels.get(row.cargo.destination) ?? row.cargo.destination,
    due: row.cargo.due,
    freightClass: row.cargo.freightClass,
    adjustments: adjustmentCount(row),
    eventCount: row.events.length,
    moveCount: row.moves.length,
    hasReceived: row.moves.some(move => move.status === 'received'),
    missed: row.events.findLast(event => event.type === 'missed_transfer') ?? null,
    delivery: row.events.find(event => event.type === 'delivered') ?? null,
    latestAdjustment: null,
    current: null,
  };
  const lastAdjustment = [...row.events].reverse().find(event => event.type === 'rebooked');
  if (lastAdjustment) {
    base.latestAdjustment = {
      sequence: lastAdjustment.sequence,
      at: lastAdjustment.at,
      scope: lastAdjustment.scope ?? 'full',
      anchorLeg: lastAdjustment.anchorLeg ?? null,
      legs: lastAdjustment.legs ?? [],
      released: lastAdjustment.released ?? [],
    };
  }

  const move = nextOpenMove(row);
  if (!move) return base;

  const gate = latestGate(row, move.cid);
  let staleGate = null;
  if (!gate) {
    for (let i = row.events.length - 1; i >= 0; i--) {
      const event = row.events[i];
      if (event.type === 'gate_checked' && event.leg === move.leg.id && event.cid !== move.cid) {
        staleGate = event;
        break;
      }
    }
  }
  const loaded = move.status === 'in_transit' ? latestLoaded(row, move.cid) : null;
  const lastReceived = row.moves.findLast(item => item.status === 'received');
  const handling = schedule.facilities.find(facility => facility.id === move.leg.from)?.handling[row.cargo.freightClass] ?? 0;
  const earliest = lastReceived ? lastReceived.received + handling : row.cargo.ready;
  const suggestedAt = Math.max(schedule.startsAt, Math.min(earliest, move.leg.cutoff));

  base.current = {
    cid: move.cid,
    cidShort: shortCid(move.cid),
    status: move.status,
    leg: { ...move.leg },
    fromLabel: labels.get(move.leg.from) ?? move.leg.from,
    toLabel: labels.get(move.leg.to) ?? move.leg.to,
    suggestedAt,
    gate: gate ? {
      sequence: gate.sequence, at: gate.at, evidence: gate.evidence,
      cid: gate.cid, cidShort: shortCid(gate.cid),
    } : null,
    staleGate: staleGate ? {
      sequence: staleGate.sequence, at: staleGate.at, evidence: staleGate.evidence,
      cid: staleGate.cid, cidShort: shortCid(staleGate.cid),
    } : null,
    load: loaded ? {
      sequence: loaded.sequence, at: loaded.at, evidence: loaded.evidence,
      gateSequence: loaded.gateSequence ?? null, cid: loaded.cid, cidShort: shortCid(loaded.cid),
    } : null,
    credentialValid: Boolean(gate) && move.status === 'planned',
  };
  return base;
}

export function parseAt(value, schedule) {
  if (value === undefined || value === null || value === '') return null;
  const at = Number(value);
  if (!Number.isSafeInteger(at) || at < schedule.startsAt || at > 2879) {
    reject('invalid_number', '历史时间应为 ' + schedule.startsAt + ' 至 2879 的整数分钟', 400);
  }
  return at;
}

export function historyView(row, schedule, atValue) {
  const at = parseAt(atValue, schedule);
  return {
    at,
    day: schedule.day,
    state: row.state,
    version: row.version,
    cargo: row.cargo,
    facilities: schedule.facilities.map(({ id, label }) => ({ id, label })),
    events: row.events.filter(event => at === null || event.at <= at),
    moves: row.moves,
    adjustments: adjustmentCount(row),
  };
}
