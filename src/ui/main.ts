// 应用入口：哈希路由 + 页面挂载
import './styles.css';
import { store, currentPageFromHash, navigate, type PageId } from './store.js';
import { renderImportPage } from './pages/import.js';
import { renderAlignPage } from './pages/align.js';
import { renderTimelinePage } from './pages/timeline.js';
import { renderExportPage } from './pages/export.js';
import { renderSynthPage } from './pages/synth.js';

const root = document.getElementById('app')!;
const headerSteps: Array<{ id: PageId; label: string }> = [
  { id: 'import', label: '素材导入' },
  { id: 'align', label: '声音对齐' },
  { id: 'timeline', label: '多机位时间线' },
  { id: 'export', label: '成片导出' },
  { id: 'synth', label: '合成与验证' },
];

function renderHeader(): void {
  const page = store.get().page;
  const existing = document.querySelector('header.app-header');
  if (existing) existing.remove();
  const header = document.createElement('header');
  header.className = 'app-header';
  header.innerHTML = `<div class="brand">冬捕多机位<span>声音对齐</span>工作台</div>`;
  const nav = document.createElement('nav');
  nav.className = 'steps';
  for (const step of headerSteps) {
    const btn = document.createElement('button');
    btn.textContent = step.label;
    if (step.id === page) btn.className = 'active';
    btn.addEventListener('click', () => navigate(step.id));
    nav.appendChild(btn);
  }
  header.appendChild(nav);
  document.body.prepend(header);
}

function renderPage(): void {
  const page = store.get().page;
  switch (page) {
    case 'import':
      renderImportPage(root);
      break;
    case 'align':
      renderAlignPage(root);
      break;
    case 'timeline':
      renderTimelinePage(root);
      break;
    case 'export':
      renderExportPage(root);
      break;
    case 'synth':
      renderSynthPage(root);
      break;
  }
}

function applyRoute(): void {
  const page = currentPageFromHash();
  if (store.get().page !== page) store.set({ page });
  renderHeader();
  renderPage();
}

window.addEventListener('hashchange', applyRoute);
store.subscribe(() => {
  // 仅在页面切换时重挂载，数据更新由各页面自行局部刷新，避免打断交互
});

if (!location.hash) location.hash = '#/import';
applyRoute();
