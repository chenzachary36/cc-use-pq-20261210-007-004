import { board } from './board.js';
import { read } from './client.js';
import { notice } from './ui.js';

const loaders = {
  plan: () => import('./planning.js'),
  journey: () => import('./progress.js'),
  atlas: () => import('./atlas.js'),
};

const workspace = document.querySelector('#workspace');
let cachedLayout;
let active;

function locationRoute() {
  const hashParts = location.hash.slice(1).split('/');
  const [view, id, extra] = hashParts;
  if (view) {
    const valid = Object.hasOwn(loaders, view)
      && (view !== 'journey' || /^[a-f0-9-]{36}$/.test(id));
    if (!valid) return { view: 'board' };
    return { view, id, history: view === 'journey' && extra === 'history' };
  }
  // 路径式旧详情地址 /journey/<uuid> 同样直接打开派运详情。
  const pathMatch = location.pathname.match(/^\/journey\/([a-f0-9-]{36})$/);
  if (pathMatch) return { view: 'journey', id: pathMatch[1], history: false, path: true };
  return { view: 'board' };
}

async function navigate({ focus = false } = {}) {
  active?.abort();
  active = new AbortController();
  const { signal } = active;
  const route = locationRoute();
  const { view, id } = route;
  workspace.setAttribute('aria-busy', 'true');
  workspace.replaceChildren(notice('正在加载工作区…'));
  for (const item of document.querySelectorAll('[data-nav]')) {
    if (item.dataset.nav === (view === 'journey' ? 'board' : view)) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  try {
    // 派运详情首屏只依赖 /journeys/:id/desk 内联的站名与时间，
    // 布局表在新建/网络/看板页和详情内的接续调整时才需要。
    const layoutPromise = view === 'journey'
      ? Promise.resolve(cachedLayout ?? null)
      : (cachedLayout ?? read('layout', { signal }));
    const [layout, page] = await Promise.all([
      layoutPromise,
      view === 'board' ? { show: board } : loaders[view](),
    ]);
    if (signal.aborted) return;
    if (layout) cachedLayout = layout;
    const content = await page.show({ layout, id, signal, refresh: navigate, history: route.history });
    if (signal.aborted) return;
    workspace.replaceChildren(...content);
    if (focus) workspace.focus();
  } catch (error) {
    if (!signal.aborted) workspace.replaceChildren(notice(error.message, true));
  } finally {
    if (!signal.aborted) workspace.setAttribute('aria-busy', 'false');
  }
}

window.addEventListener('hashchange', () => navigate({ focus: true }));
navigate();
