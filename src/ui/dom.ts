// 极简 DOM 构建辅助（无框架）
export type ElChild = Node | string | null | undefined | false | ElChild[];

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> | null = null,
  ...children: ElChild[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class' || k === 'className') el.className = String(v);
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'html') el.innerHTML = String(v);
      else if (k === 'ref' && typeof v === 'function') (v as (el: HTMLElement) => void)(el);
      else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'dataset' && typeof v === 'object') {
        Object.assign(el.dataset, v);
      } else if (k in el && k !== 'list') {
        try { (el as unknown as Record<string, unknown>)[k] = v; } catch { el.setAttribute(k, String(v)); }
      } else {
        el.setAttribute(k, String(v));
      }
    }
  }
  appendChildren(el, children);
  return el;
}

function appendChildren(el: HTMLElement, children: ElChild[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) { appendChildren(el, c); continue; }
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el: HTMLElement): void { while (el.firstChild) el.removeChild(el.firstChild); }

export function fmtTime(sec: number): string {
  if (!Number.isFinite(sec)) return '--:--';
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = Math.floor(s % 60);
  const ms = Math.floor((s % 1) * 100);
  const mm = String(m).padStart(2, '0');
  const rr = String(r).padStart(2, '0');
  if (h > 0) return `${h}:${mm}:${rr}`;
  return `${mm}:${rr}.${String(ms).padStart(2, '0')}`;
}

export function fmtDuration(sec: number): string {
  if (sec >= 3600) return `${(sec / 3600).toFixed(2)} 小时`;
  if (sec >= 60) return `${(sec / 60).toFixed(1)} 分钟`;
  return `${sec.toFixed(1)} 秒`;
}

export function clamp(v: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, v)); }

/** 机位配色（按组 id 哈希到稳定色板） */
const CAM_COLORS = ['#4cc2ff', '#ffd166', '#7be0a4', '#ff8fa3', '#c39bff', '#ffb26b', '#5eead4', '#f472b6', '#a3e635', '#93c5fd'];
export function groupColor(groupId: string): string {
  let hsh = 0;
  for (let i = 0; i < groupId.length; i++) hsh = (hsh * 31 + groupId.charCodeAt(i)) >>> 0;
  return CAM_COLORS[hsh % CAM_COLORS.length];
}
