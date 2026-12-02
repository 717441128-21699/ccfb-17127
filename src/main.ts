// 冬捕多机位声画对齐工作台 —— 应用入口与哈希无关的页面路由
import './styles.css';
import { h } from './ui/dom';
import { store } from './app/state';
import { mountImport } from './ui/pages/ImportPage';
import { mountAlign } from './ui/pages/AlignPage';
import { mountTimeline } from './ui/pages/TimelinePage';
import { mountExport } from './ui/pages/ExportPage';

type PageKey = 'import' | 'align' | 'timeline' | 'export';
const TABS: { key: PageKey; label: string; icon: string; step: string }[] = [
  { key: 'import', label: '素材导入', icon: '📥', step: '1' },
  { key: 'align', label: '声音对齐', icon: '🎯', step: '2' },
  { key: 'timeline', label: '多机位时间线', icon: '🎚️', step: '3' },
  { key: 'export', label: '成片导出', icon: '🎞️', step: '4' },
];

const app = document.getElementById('app')!;

const nav = h('nav', { class: 'topnav' },
  h('div', { class: 'brand' },
    h('span', { class: 'brand-mark' }, '🐟'),
    h('div', {},
      h('div', { class: 'brand-title' }, '冬捕多机位声画对齐工作台'),
      h('div', { class: 'brand-sub' }, '北方湖区冬捕节 · 声音指纹对齐 · WebCodecs 剪辑导出'),
    ),
  ),
  h('div', { class: 'nav-tabs', id: 'nav-tabs' }),
  h('div', { class: 'nav-status', id: 'nav-status' }),
);

const pageHost = h('main', { id: 'page-host' });
app.append(nav, pageHost);

const tabsEl = document.getElementById('nav-tabs')!;
function renderTabs(): void {
  const page = store.get().page;
  tabsEl.replaceChildren(...TABS.map((t) => h('button', {
    class: `nav-tab ${page === t.key ? 'active' : ''}`,
    onclick: () => store.set({ page: t.key }),
  }, h('span', { class: 'nav-step' }, t.step), h('span', { class: 'nav-icon' }, t.icon), t.label)));
}

let cleanupPage: (() => void) | null = null;
function mountPage(): void {
  cleanupPage?.();
  pageHost.replaceChildren();
  const page = store.get().page;
  if (page === 'import') cleanupPage = mountImport(pageHost);
  else if (page === 'align') cleanupPage = mountAlign(pageHost);
  else if (page === 'timeline') cleanupPage = mountTimeline(pageHost);
  else cleanupPage = mountExport(pageHost);
  renderTabs();
  renderNavStatus();
  pageHost.scrollTop = 0;
  window.scrollTo(0, 0);
}

function renderNavStatus(): void {
  const el = document.getElementById('nav-status');
  if (!el) return;
  const s = store.get();
  const ready = s.clips.filter((c) => c.decodeState === 'ready').length;
  el.textContent = s.clips.length ? `素材 ${s.clips.length} 段 · 就绪 ${ready}${s.result ? ' · 已对齐' : ''}` : '未导入素材';
}

store.subscribe(() => {
  renderTabs();
  renderNavStatus();
});
// page 变化需要重新挂载页面；用订阅比较 page
let lastPage = store.get().page;
store.subscribe((s) => {
  if (s.page !== lastPage) { lastPage = s.page; mountPage(); }
});

renderTabs();
mountPage();
renderNavStatus();

// 调试/自动化冒烟句柄（不影响正常使用）
declare global { interface Window { __winterApp?: { store: typeof store } } }
window.__winterApp = { store };
