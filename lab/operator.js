import assert from 'node:assert/strict';

export async function ready(page, heading) {
  await page.getByRole('heading', { name: heading, exact: true }).waitFor();
  await page.locator('#workspace[aria-busy="false"]').waitFor();
}

export async function enter(page, label, finish) {
  await page.getByLabel('货件名称').fill(label);
  if (finish) await page.getByLabel('最晚抵达').fill(finish);
  await page.getByRole('button', { name: '核对班次' }).click();
  await page.getByRole('heading', { name: '可办理方案' }).waitFor();
}

export function route(page, legs) {
  return page.locator('[data-legs="' + legs + '"]');
}

export async function booking(page, label, legs) {
  await route(page, legs).click();
  await ready(page, label);
  assert.equal(await page.locator('[data-state]').textContent(), '待交接');
  return page.url().split('/').at(-1);
}

export async function handoff(page, label, button, minute, evidence, state) {
  await page.getByLabel('实际时间').fill(String(minute));
  await page.getByLabel('交接凭证', { exact: true }).fill(evidence);
  await page.getByRole('button', { name: button, exact: true }).click();
  await page.locator('[data-state="' + state + '"]').waitFor();
  await ready(page, label);
}

export async function downloadCsv(page, label, id) {
  const expected = page.waitForEvent('download');
  await page.getByRole('link', { name: '下载交接证据 CSV' }).click();
  const download = await expected;
  assert.equal(download.suggestedFilename(), 'transfer-' + id + '.csv');
  const reader = await download.createReadStream();
  const chunks = [];
  for await (const chunk of reader) chunks.push(chunk);
  const data = Buffer.concat(chunks).toString();
  assert.ok(data.includes(label));
  // 派运编号与每次锁定生成的承诺编号都是合成随机标识，跨 split/single 两套服务需归一化后再比对业务链。
  return data.replaceAll(id, '<派运编号>').replace(/c[0-9a-f]{12}/g, '<承诺编号>');
}

// 详情首屏优先展示当前两岗办理台，完整台账与现场证据在“历史办理”折叠区内按需加载。
export async function openHistory(page) {
  const summary = page.locator('.history-details > summary', { hasText: '历史办理与时间核查' });
  if (await summary.count() && !(await page.locator('.history-details').evaluate(node => node.open))) {
    await summary.click();
  }
  await page.getByRole('table', { name: '班次及实际交接' }).waitFor();
  await page.getByRole('table', { name: '现场证据' }).waitFor();
}
