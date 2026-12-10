export const eventNames = {
  booked: '锁定舱位',
  rebooked: '调整续派',
  gate_checked: '入闸核对',
  loaded: '装载',
  received: '签收',
  delivered: '到达终点',
  missed_transfer: '错过接续',
  cancelled: '撤回',
};

const stateNames = {
  planned: '待装载', in_transit: '在途', received: '已签收', released: '已释放',
};

export function dossier(row) {
  return {
    ...row,
    delivery: row.events.find(event => event.type === 'delivered') ?? null,
    connections: row.events.filter(event => event.type === 'missed_transfer'),
  };
}

function field(value) {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^[\s]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function exportEvidence(row, schedule, at = null) {
  const labels = new Map(schedule.facilities.map(facility => [facility.id, facility.label]));
  const events = row.events.filter(event => at === null || event.at <= at);
  const eventTable = events.map(event => [
    event.sequence, eventNames[event.type] ?? event.type, schedule.day, event.at,
    event.leg ?? event.legs?.join(' / '), labels.get(event.facility), event.evidence ?? event.reason ?? '',
    event.released?.join(' '), event.ready, event.cutoff, event.cid ?? '',
  ]);
  const moveTable = row.moves.map(move => [
    move.leg.id, labels.get(move.leg.from), labels.get(move.leg.to), move.leg.cutoff,
    move.leg.depart, move.leg.arrive, stateNames[move.status], move.loaded, move.received, move.cid ?? '',
  ]);
  const sections = [
    ['派运编号', row.id],
    ['货件', row.cargo.label],
    ['历史截止分钟', at === null ? '全部' : at],
    [],
    ['序号', '事件', '起始日期', '自零时起分钟', '班次', '处理站', '证据', '释放班次', '可续接分钟', '截单分钟', '承诺编号'],
    ...eventTable,
    [],
    ['班次', '起点', '终点', '截单分钟', '计划出发', '计划到达', '状态', '实装分钟', '实收分钟', '承诺编号'],
    ...moveTable,
  ];
  return '﻿' + sections.map(row => row.map(field).join(',')).join('\r\n') + '\r\n';
}
