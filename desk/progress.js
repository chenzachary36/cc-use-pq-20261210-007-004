import { minuteLabel } from '../network/schedule.js';
import { commit, read } from './client.js';
import { nightDeskCard } from './night-card.js';
import { button, el, field, heading, link, notice, panel, status, withPending } from './ui.js';

function replanning(d, context, apply) {
  const region = el('div', { class: 'stack' });
  const feedback = el('div', { 'aria-live': 'polite' });
  const setup = button('检查可接续班次', { class: 'secondary' });
  setup.addEventListener('click', () => withPending(setup, async () => {
    region.replaceChildren(notice('正在核对可接续班次…'));
    feedback.replaceChildren();
    try {
      const preview = await read('preview', { signal: context.signal, payload: { id: d.id } });
      if (context.signal.aborted) return;
      if (preview.version !== d.version) {
        feedback.replaceChildren(notice('办理记录已经更新，请刷新后继续。', true));
        region.replaceChildren();
        return;
      }
      const layout = context.layout ?? await read('layout', { signal: context.signal });
      const { routeList } = await import('./route-cards.js');
      if (context.signal.aborted) return;
      region.replaceChildren(...routeList(preview, layout, async (route) => {
        await apply('rebook', { route: route.key }, feedback);
        region.replaceChildren();
      }, '确认接续'));
    } catch (error) {
      if (!context.signal.aborted) feedback.replaceChildren(notice(error.message, true));
      region.replaceChildren();
    }
  }));
  const missed = d.missed;
  const explanatory = d.state === 'needs_replan' && missed
    ? '本站换装完成时间为 ' + minuteLabel(missed.ready) + '，已超过原接货截止 ' + minuteLabel(missed.cutoff) + '。原后续舱位已释放。'
    : '调整方案时，原待装载舱位会在新方案锁定后释放；已入闸核对且仍有效的本站承诺按承诺编号保留。';
  return panel(el('h2', {}, '调整联运'), notice(explanatory), setup, feedback, region);
}

function cancellation(d, apply, messages) {
  const input = el('input', { name: 'reason', required: true, maxlength: '120' });
  const submit = button('释放待装舱位', { type: 'submit', class: 'secondary' });
  const form = el('form', {}, field('撤回说明', input), el('div', { class: 'form-actions' }, submit));
  form.addEventListener('submit', event => {
    event.preventDefault();
    withPending(submit, () => apply('cancel', { reason: input.value }, messages));
  });
  return panel(el('details', {}, el('summary', {}, '撤回此派运'), form), messages);
}

function historySection(id, eventCount, adjustments, { signal, autoOpen }) {
  const slot = el('div', { 'data-history-slot': '' });
  const details = el('details', { class: 'history-details' },
    el('summary', {}, '历史办理与时间核查（' + eventCount + ' 条事实 · ' + adjustments + ' 次调整）'),
    slot);
  let mounted = false;
  async function mount() {
    if (mounted) return;
    mounted = true;
    try {
      const { mountHistory } = await import('./history-panel.js');
      if (signal.aborted) return;
      await mountHistory(slot, id, { signal });
    } catch (error) {
      if (!signal.aborted) slot.replaceChildren(notice(error.message, true));
    }
  }
  details.addEventListener('toggle', () => {
    if (details.open) mount();
  });
  if (autoOpen) {
    details.open = true;
    queueMicrotask(mount);
  }
  return details;
}

export async function show(context) {
  const { id, signal, refresh } = context;
  const d = await read('journeys/' + id + '/desk', { signal });
  const messages = el('div', { 'aria-live': 'polite' });
  let locked = false;

  async function apply(command, body, channel) {
    if (locked) return;
    locked = true;
    try {
      await commit('journeys/' + id + '/' + command, { version: d.version, ...body });
      if (!signal.aborted) await refresh({ focus: true });
    } catch (error) {
      if (signal.aborted) return;
      const reload = button('读取当前状态', { class: 'secondary' });
      reload.addEventListener('click', () => refresh({ focus: true }));
      channel.replaceChildren(notice(error.message, true), reload);
    } finally {
      locked = false;
    }
  }

  const deliveredNotice = d.state === 'delivered' && d.delivery
    ? notice('实际送达 ' + minuteLabel(d.delivery.at) + (d.delivery.late ? '，已超最晚抵达时间。' : '，在要求时间内。')
      + ' 两岗已生效事实与原舱位保留在历史和 CSV 中。')
    : null;

  const actions = [
    nightDeskCard(d, apply, messages, () => refresh({ focus: true })),
    ['booked', 'needs_replan'].includes(d.state) && replanning(d, context, apply),
    d.state === 'booked' && !d.hasReceived && cancellation(d, apply, el('div')),
  ].filter(Boolean);

  return [
    heading(d.label, status(d.state),
      d.originLabel + ' → ' + d.destinationLabel + ' · 最晚抵达 ' + minuteLabel(d.due)),
    ...(deliveredNotice ? [deliveredNotice] : []),
    ...actions,
    historySection(id, d.eventCount, d.adjustments, { signal, autoOpen: Boolean(context.history) }),
    el('div', { class: 'form-actions' },
      link('下载交接证据 CSV', '/api/journeys/' + id + '/evidence.csv', 'button secondary'),
      link('返回交接记录', '#')),
  ];
}
