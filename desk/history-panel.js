import { eventNames } from '../dispatch/evidence.js';
import { minuteLabel, modes } from '../network/schedule.js';
import { read } from './client.js';
import { button, byPlace, el, field, notice, table } from './ui.js';

const movements = { planned: '待装载', in_transit: '在途', received: '已签收', released: '已释放' };
const shortCid = cid => (typeof cid === 'string' ? cid.slice(1, 9) : '—');

function factRows(view) {
  const place = byPlace({ facilities: view.facilities });
  return view.events.map(event => [
    event.sequence,
    eventNames[event.type] ?? event.type,
    minuteLabel(event.at),
    place(event.facility),
    event.leg ?? event.legs?.join(' / ') ?? '—',
    event.cid ? shortCid(event.cid) : '—',
    event.evidence ?? event.reason ?? (event.released?.join(' / ') ?? '—'),
  ]);
}

function ledgerRows(view) {
  const place = byPlace({ facilities: view.facilities });
  return view.moves.map(move => [
    shortCid(move.cid),
    move.leg.id + ' · ' + (modes[move.leg.mode] ?? move.leg.mode),
    place(move.leg.from) + ' → ' + place(move.leg.to),
    minuteLabel(move.leg.cutoff),
    movements[move.status] ?? move.status,
    move.loaded == null ? '—' : minuteLabel(move.loaded),
    move.received == null ? '—' : minuteLabel(move.received),
  ]);
}

function csvLinks(id, at) {
  const scoped = '/api/journeys/' + id + '/evidence.csv' + (at == null ? '' : '?at=' + at);
  return el('div', { class: 'form-actions' },
    el('a', { class: 'button secondary', href: '/api/journeys/' + id + '/evidence.csv' }, '下载完整证据 CSV'),
    el('a', { class: 'button secondary', href: scoped, 'data-csv-at': at ?? 'all' },
      at == null ? '下载当前时间 CSV' : '下载截至 ' + minuteLabel(at) + ' 的 CSV'));
}

export async function mountHistory(slot, id, { signal, initialAt = null } = {}) {
  slot.replaceChildren(notice('正在按所选时间核对办理事实…'));
  let at = initialAt;
  const atInput = el('input', {
    name: 'history-at', type: 'number', min: '420', max: '2879', step: '1',
    value: at ?? 2879, 'aria-label': '历史截止分钟（420 至 2879）',
  });
  const queryButton = button('查看当时事实', { type: 'submit' });
  const filterForm = el('form', { class: 'history-filter' },
    field('按模拟时间核查（自当日零时起分钟；清空看全部）', atInput), queryButton);
  const body = el('div', { class: 'stack' });
  const csvSlot = el('div');

  async function load(nextAt) {
    body.replaceChildren(notice('正在读取该时间的办理事实…'));
    try {
      const query = nextAt == null || nextAt === '' ? '' : '?at=' + encodeURIComponent(nextAt);
      const view = await read('journeys/' + id + '/history' + query, { signal });
      if (signal.aborted) return;
      at = view.at;
      body.replaceChildren(
        table('现场证据', ['顺序', '办理', '时间', '场站', '班次', '承诺', '凭证/释放'], factRows(view)),
        table('班次及实际交接', ['承诺', '班次', '区间', '接货截止', '状态', '实装', '实收'], ledgerRows(view)),
        csvLinks(id, view.at),
      );
      csvSlot.replaceChildren();
    } catch (error) {
      if (!signal.aborted) body.replaceChildren(notice(error.message, true));
    }
  }

  filterForm.addEventListener('submit', event => {
    event.preventDefault();
    const value = atInput.value.trim();
    load(value === '' ? null : Number(value));
  });

  slot.replaceChildren(filterForm, body, csvSlot);
  await load(at);
}
