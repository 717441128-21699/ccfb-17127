// 通用 UI 控件
import { h, type ElChild } from './dom';

export function button(label: string, onClick: (e: MouseEvent) => void, opts: { primary?: boolean; danger?: boolean; disabled?: boolean; small?: boolean; icon?: string } = {}) {
  return h('button', {
    class: `btn ${opts.primary ? 'btn-primary' : ''} ${opts.danger ? 'btn-danger' : ''} ${opts.small ? 'btn-sm' : ''}`,
    disabled: opts.disabled,
    onclick: onClick,
  }, opts.icon ? h('span', { class: 'btn-icon' }, opts.icon) : null, label);
}

export function card(title: string | null, body: ElChild | ElChild[], opts: { actions?: ElChild[]; class?: string; hint?: string } = {}) {
  return h('section', { class: `card ${opts.class ?? ''}` },
    title ? h('header', { class: 'card-head' },
      h('h2', {}, title),
      opts.hint ? h('span', { class: 'card-hint' }, opts.hint) : null,
      h('div', { class: 'card-actions' }, ...(opts.actions ?? []))) : null,
    h('div', { class: 'card-body' }, ...(Array.isArray(body) ? body : [body])),
  );
}

export function badge(text: string, tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted' = 'info') {
  return h('span', { class: `badge badge-${tone}` }, text);
}

export function progressBar(frac: number, label?: string) {
  return h('div', { class: 'progress-wrap' },
    h('div', { class: 'progress-track' }, h('div', { class: 'progress-fill', style: `width:${Math.round(clamp01(frac) * 100)}%` })),
    label ? h('div', { class: 'progress-label' }, label) : null);
}

export function clamp01(v: number): number { return Math.max(0, Math.min(1, v)); }

export function stat(label: string, value: string, tone?: string) {
  return h('div', { class: 'stat' },
    h('div', { class: 'stat-value', style: tone ? `color:${tone}` : undefined }, value),
    h('div', { class: 'stat-label' }, label));
}

export function emptyState(icon: string, title: string, desc: string, action?: ElChild) {
  return h('div', { class: 'empty' },
    h('div', { class: 'empty-icon' }, icon),
    h('div', { class: 'empty-title' }, title),
    h('div', { class: 'empty-desc' }, desc),
    action ? h('div', { class: 'empty-action' }, action) : null);
}

export function select(options: { value: string; label: string }[], value: string, onChange: (v: string) => void, attrs: Record<string, unknown> = {}) {
  const sel = h('select', {
    class: 'select',
    ...attrs,
    onchange: (e: Event) => onChange((e.target as HTMLSelectElement).value),
  }, ...options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
  // 同步选中（h 的 selected 属性已设置；保险）
  sel.value = value;
  return sel;
}

export function logBox(lines: string[], max = 200) {
  return h('div', { class: 'logbox', ref: (el: HTMLElement) => { el.scrollTop = el.scrollHeight; } },
    ...lines.slice(-max).map((l) => h('div', { class: 'log-line' }, l)));
}

export function toast(msg: string, kind: 'info' | 'ok' | 'err' = 'info') {
  const t = h('div', { class: `toast toast-${kind}` }, msg);
  document.body.appendChild(t);
  setTimeout(() => { t.classList.add('toast-out'); setTimeout(() => t.remove(), 400); }, 3200);
}
