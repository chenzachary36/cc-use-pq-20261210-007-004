import { minuteLabel } from '../network/schedule.js';
import { button, el, field, notice, withPending } from './ui.js';

// 装船席/签收席表单。默认时间由服务端按上一段实收与换装时长算好，
// 提交时携带当前承诺 cid；页面刷新后只认当前凭据，旧承诺的填写不会被复用。
export function handoffForm(current, apply, messages) {
  const unloading = current.status === 'in_transit';
  const at = el('input', {
    name: 'minute', type: 'number', value: current.suggestedAt,
    min: 420, max: 2879, required: true, 'aria-label': '实际时间（从当日零时起的分钟数）',
  });
  const evidence = el('input', {
    name: 'evidence', maxlength: '120', required: true,
    placeholder: unloading ? '实际签收凭证编号或摘要' : '装船实际装载凭证编号或摘要',
  });
  const submit = button(unloading ? '登记签收' : '登记装载', { type: 'submit' });
  const stamp = el('output', {}, minuteLabel(Number(at.value)));
  at.addEventListener('input', () => {
    stamp.textContent = at.value ? minuteLabel(Number(at.value)) : '—';
  });
  const form = el('form', { class: 'handoff-form' },
    el('div', { class: 'form-grid' },
      field('实际时间（从当日零时起的分钟数）', at),
      field('交接凭证', evidence)),
    el('div', { class: 'form-actions' }, submit, stamp));
  form.addEventListener('submit', event => {
    event.preventDefault();
    withPending(submit, () => apply('handover', {
      leg: current.leg.id, cid: current.cid,
      kind: unloading ? 'receive' : 'load',
      at: Number(at.value), evidence: evidence.value,
    }, messages));
  });
  return form;
}

export function loadFactCard(current) {
  if (!current.load) return null;
  const fact = current.load;
  return el('div', { class: 'fact-card', 'data-load-fact': fact.sequence },
    el('p', { class: 'fact-title' }, '装船席已登记 · 事实 #' + fact.sequence),
    el('p', {}, '凭证：' + fact.evidence),
    el('p', { class: 'subtle' }, minuteLabel(fact.at) + ' · 绑定承诺 ' + current.cidShort
      + (fact.gateSequence ? ' · 对应入闸核对 #' + fact.gateSequence : '')));
}

export function gateForm(current, apply, messages) {
  const at = el('input', {
    name: 'gate-minute', type: 'number', value: current.suggestedAt,
    min: 420, max: 2879, required: true, 'aria-label': '入闸核对时间（分钟）',
  });
  const evidence = el('input', {
    name: 'gate-evidence', maxlength: '120', required: true,
    placeholder: '纸面入闸凭证编号，如 RZ-OUT-S32-03',
  });
  const submit = button('确认入闸核对', { type: 'submit', class: 'gate-submit' });
  const stamp = el('output', {}, minuteLabel(Number(at.value)));
  at.addEventListener('input', () => {
    stamp.textContent = at.value ? minuteLabel(Number(at.value)) : '—';
  });
  const form = el('form', { class: 'gate-form' },
    el('div', { class: 'form-grid' },
      field('入闸核对时间（从当日零时起的分钟数）', at),
      field('纸面入闸凭证', evidence)),
    el('div', { class: 'form-actions' }, submit, stamp));
  form.addEventListener('submit', event => {
    event.preventDefault();
    withPending(submit, () => apply('gate', {
      leg: current.leg.id, cid: current.cid, at: Number(at.value), evidence: evidence.value,
    }, messages));
  });
  return form;
}

export function credentialBanner(current) {
  if (current.gate) {
    const gate = current.gate;
    return el('div', {
      class: 'credential credential-valid', 'data-gate-credential': gate.sequence,
      'data-credential-cid': gate.cid,
    },
      el('p', { class: 'cred-title' }, '入闸席已核对 · 凭据对本段有效'),
      el('p', { 'data-credential-text': '' }, '纸面凭证：' + gate.evidence),
      el('p', { class: 'subtle' }, minuteLabel(gate.at) + ' 核对 · 班次 ' + current.leg.id
        + '（' + current.fromLabel + ' → ' + current.toLabel + '）· 舱位承诺 ' + gate.cidShort),
    );
  }
  if (current.staleGate) {
    const stale = current.staleGate;
    return el('div', { class: 'credential credential-stale', 'data-gate-stale': stale.sequence },
      el('p', { class: 'cred-title' }, '同名班次已换过承诺，旧入闸核对不能沿用'),
      el('p', {}, '旧核对：' + stale.evidence + '（' + minuteLabel(stale.at) + ' · 旧承诺 ' + stale.cidShort + ' 已解除）'),
      el('p', { class: 'subtle' }, '当前 ' + current.leg.id + ' 对应新承诺 ' + current.cidShort
        + '；现场须由入闸席按纸面凭证重新确认。'),
    );
  }
  return el('div', { class: 'credential credential-none' },
    el('p', { class: 'cred-title' }, '本段尚无入闸核对记录'),
    el('p', { class: 'subtle' }, '请先核对纸面入闸凭证与当前舱位承诺 ' + current.cidShort + '，再由装船席登记装载。'));
}

export function adjustmentNote(desk) {
  const change = desk.latestAdjustment;
  if (!change || change.scope !== 'suffix') return null;
  const retained = change.anchorLeg ? '锚点段 ' + change.anchorLeg + ' 及其后段已调整' : '后段已调整';
  return notice('后程调整：' + retained + '（新段 ' + change.legs.join(' / ') + '，释放 '
    + (change.released.join(' / ') || '—') + '）。此前本站已核对且仍有效的承诺按承诺编号继续有效。');
}
