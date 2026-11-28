// 轻量 toast 提示
let toastEl: HTMLDivElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

export function toast(message: string, kind: 'info' | 'err' = 'info', duration = 3500): void {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = message;
  toastEl.className = `toast ${kind === 'err' ? 'err' : ''}`;
  clearTimeout(timer);
  timer = setTimeout(() => {
    toastEl?.remove();
    toastEl = null;
  }, duration);
}

export function fmtTime(sec: number): string {
  if (!Number.isFinite(sec)) return '--:--';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function fmtDuration(sec: number): string {
  return `${sec.toFixed(1)}s`;
}

let clipSeq = 0;
export function newClipId(): string {
  clipSeq += 1;
  return `clip-${Date.now().toString(36)}-${clipSeq}`;
}
