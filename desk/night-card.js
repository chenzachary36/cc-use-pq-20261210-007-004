import { modes, minuteLabel } from '../network/schedule.js';
import { button, el, panel } from './ui.js';
import { adjustmentNote, credentialBanner, gateForm, handoffForm, loadFactCard } from './handoff-form.js';

// 派运详情首屏的“夜班办理台”：入闸席核对承诺、装船席登记装载，
// 两段确认各自留凭证，并显式说明当前凭据覆盖哪一段、对应哪份承诺。
export function nightDeskCard(d, apply, messages, onRefresh) {
  const current = d.current;
  const refresh = button('刷新当前状态', { type: 'button', class: 'secondary', 'data-refresh': '' });
  refresh.addEventListener('click', () => onRefresh());

  const head = el('div', { class: 'night-head' },
    el('div', {},
      el('h2', {}, current
        ? current.leg.id + ' · ' + (modes[current.leg.mode] ?? current.leg.mode) + ' · 当前办理段'
        : '当前没有待办路段'),
      current
        ? el('p', { class: 'subtle segment-line' },
          current.fromLabel + ' → ' + current.toLabel
          + ' · 接货截止 ' + minuteLabel(current.leg.cutoff)
          + ' · 计划 ' + minuteLabel(current.leg.depart) + '–' + minuteLabel(current.leg.arrive)
          + ' · 承诺编号 ' + current.cidShort)
        : el('p', { class: 'subtle' }, '所有路段均已有终态，历史与 CSV 保留全部凭据。')),
    refresh);

  const children = [head];
  const note = adjustmentNote(d);
  if (note) children.push(note);

  if (current) {
    children.push(el('section', { class: 'post-section', 'data-post': 'gate', 'aria-label': '入闸席核对' },
      el('h3', {}, '① 入闸席 · 纸面入闸凭证核对'),
      credentialBanner(current),
      current.gate ? null : gateForm(current, apply, messages)));

    children.push(el('section', { class: 'post-section', 'data-post': 'loading', 'aria-label': '装船席装载登记' },
      el('h3', {}, current.status === 'in_transit' ? '② 装船席 · 实际装载已登记，继续签收' : '② 装船席 · 登记实际装载'),
      loadFactCard(current),
      handoffForm(current, apply, messages)));
  }
  children.push(messages);

  return panel(el('div', { class: 'night-desk', 'data-night-desk': '', 'aria-label': '夜班两岗办理台' }, ...children));
}
