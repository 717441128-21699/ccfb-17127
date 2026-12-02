// 页面 3：多机位时间线
// - 按机位组划分泳道，片段按对齐放置（含漂移速率）落位，块内画起音波形
// - 播放头 + 监视器：跨切换点自动切换对应机位源并同步 currentTime
// - 热闹度建议切换点；可点标尺 seek、按钮/双击添加、拖拽移动、面板改机位/删除
import { h, clear, fmtTime, clamp, groupColor } from '../dom';
import { button, card, badge, select } from '../widgets';
import { store, uid, type CutPoint, type ClipRow } from '../../app/state';
import { suggestCuts, timelineMin, timelineMax } from '../../core/edit/excitement';
import type { AlignResult } from '../../core/types';

export function mountTimeline(root: HTMLElement): () => void {
  const host = h('div', {});
  root.append(host);
  const s0 = store.get();
  if (!s0.result) {
    host.append(card('③ 多机位时间线', h('div', { class: 'muted' }, '请先在“声音对齐”页完成对齐。'), {
      actions: [button('去对齐', () => store.set({ page: 'align' }), { primary: true })],
    }));
    return () => root.replaceChildren();
  }
  let view: TimelineView | null = null;
  const rebuild = (initPx?: number) => {
    view?.destroy();
    clear(host);
    view = new TimelineView(s0.result!, s0.clips, initPx);
    view.onRelayout = () => rebuild(view!.pxPerSec);
    host.append(view.el);
    view.mount();
  };
  rebuild();
  return () => { view?.destroy(); root.replaceChildren(); };
}

class TimelineView {
  el: HTMLElement;
  onRelayout: (() => void) | null = null;
  private result: AlignResult;
  private rows: ClipRow[];
  private rowById = new Map<string, ClipRow>();
  private groups: string[] = [];
  private tMin = 0;
  private tMax = 1;
  pxPerSec = 1;
  private contentW = 1600;
  private raf = 0;
  private playing = false;
  private curT = 0;
  private lastTs = 0;
  private video: HTMLVideoElement | null = null;
  private monitorCanvas: HTMLCanvasElement | null = null;
  private playheadLine: HTMLElement | null = null;
  private timeLabel: HTMLElement | null = null;
  private scrollEl: HTMLElement | null = null;
  private cutLayer: HTMLElement | null = null;
  private cutListWrap: HTMLElement | null = null;
  private dragCut: { id: string; pointerId: number } | null = null;
  private destroyed = false;

  constructor(result: AlignResult, rows: ClipRow[], initPx?: number) {
    this.result = result;
    this.rows = rows;
    for (const r of rows) this.rowById.set(r.id, r);
    this.tMin = timelineMin(result);
    this.tMax = timelineMax(result);
    if (this.tMax <= this.tMin) this.tMax = this.tMin + 1;
    // 机位泳道：以行的 cameraGroup 为准（含未匹配孤儿组也显示在底部）
    this.groups = [...new Set(rows.map((r) => r.cameraGroup))];
    this.pxPerSec = initPx ?? 1500 / (this.tMax - this.tMin);
    this.contentW = Math.max(1200, (this.tMax - this.tMin) * this.pxPerSec + 120);
    this.curT = this.tMin;
    this.el = this.build();
  }

  private x(t: number): number { return 70 + (t - this.tMin) * this.pxPerSec; }
  private tFromX(px: number): number { return this.tMin + (px - 70) / this.pxPerSec; }
  private laneY(g: string): number { return 78 + this.groups.indexOf(g) * 76; }
  private contentH(): number { return 90 + this.groups.length * 76 + 30; }

  private build(): HTMLElement {
    const s = store.get();
    // 监视器
    this.video = h('video', { class: 'monitor-video', playsinline: true, muted: false, style: 'display:none' }) as HTMLVideoElement;
    this.monitorCanvas = h('canvas', { class: 'monitor-canvas', width: 960, height: 540 }) as HTMLCanvasElement;
    const monitor = h('div', { class: 'monitor' }, this.video, this.monitorCanvas,
      h('div', { class: 'monitor-label', id: 'monitor-label' }, '监视器（按切换点联动机位）'));

    this.timeLabel = h('span', { class: 'time-label mono' }, fmtTime(this.curT));
    const playBtn = button('▶ 播放', () => this.togglePlay(), { primary: true });
    const stopBtn = button('■ 停止', () => this.stop());
    const zoomOut = button('－', () => this.zoom(0.7), { small: true });
    const zoomIn = button('＋', () => this.zoom(1.4), { small: true });
    const zoomFit = button('适应', () => this.zoomFit(), { small: true });
    const addCutBtn = button('＋ 在播放头添加切换点', () => this.addCutAt(this.curT), { small: true, icon: '✂' });
    const suggestBtn = button('✨ 按热闹程度生成建议切换点', () => this.generateCuts(), { primary: true, small: true });
    const exportBtn = button('去导出成片 →', () => store.set({ page: 'export' }), { primary: true });

    const toolbar = h('div', { class: 'timeline-toolbar' },
      playBtn, stopBtn, h('span', { class: 'time-label mono' }, this.timeLabel),
      h('span', { class: 'tool-sep' }), zoomOut, zoomIn, zoomFit,
      h('span', { class: 'tool-sep' }), addCutBtn, suggestBtn,
      h('span', { class: 'flex-spacer' }), exportBtn);

    // 时间线滚动区
    this.scrollEl = h('div', { class: 'timeline-scroll' });
    const content = h('div', { class: 'timeline-content', style: `width:${this.contentW}px;height:${this.contentH()}px` });
    // 标尺
    const ruler = h('div', { class: 'ruler' });
    const tickStep = this.pickTickStep();
    for (let t = Math.ceil(this.tMin / tickStep) * tickStep; t <= this.tMax; t += tickStep) {
      const xx = this.x(t);
      ruler.append(h('div', { class: 'tick', style: `left:${xx}px` }, h('span', {}, fmtTime(t))));
    }
    ruler.addEventListener('click', (e) => {
      const rect = ruler.getBoundingClientRect();
      const px = e.clientX - rect.left + this.scrollEl!.scrollLeft;
      this.seek(clamp(this.tFromX(px), this.tMin, this.tMax));
    });
    content.append(ruler);

    // 泳道
    for (const g of this.groups) {
      const y = this.laneY(g);
      const lane = h('div', { class: 'lane', style: `top:${y - 26}px;height:64px` },
        h('div', { class: 'lane-label', style: `color:${groupColor(g)}` }, g),
      );
      lane.addEventListener('click', (e) => {
        const rect = lane.getBoundingClientRect();
        const px = e.clientX - rect.left + this.scrollEl!.scrollLeft;
        this.seek(clamp(this.tFromX(px), this.tMin, this.tMax));
      });
      // 片段块
      for (const row of this.rows.filter((r) => r.cameraGroup === g)) {
        const p = this.result.placements[row.id];
        if (!p) continue;
        const bx = this.x(p.startGlobal);
        const bw = Math.max(6, this.x(p.endGlobal) - this.x(p.startGlobal));
        const wave = this.result.waves?.[row.id];
        const block = h('div', {
          class: 'clip-block',
          // 块是泳道（高 64px、自身已偏移到 y）的子元素，故在泳道内垂直居中(top=8)；
          // left 与内容坐标系一致（泳道 left:0、无内边距）
          style: `left:${bx}px;top:8px;width:${bw}px;height:48px;border-color:${groupColor(g)}`,
          title: `${row.name}\n${g}｜${fmtTime(p.startGlobal)}–${fmtTime(p.endGlobal)}｜漂移 ${p.driftPpm.toFixed(1)}ppm`,
          onclick: (ev: MouseEvent) => { ev.stopPropagation(); this.seek(p.startGlobal); },
        },
          h('canvas', { class: 'clip-wave', width: Math.max(20, Math.round(bw)), height: 40 }),
          h('div', { class: 'clip-block-name', style: bw < 70 ? 'display:none' : '' }, row.name.replace(/\.(wav|mp4)$/i, '')));
        lane.append(block);
        if (wave) {
          const cv = block.querySelector('canvas') as HTMLCanvasElement;
          drawWaveToCanvas(cv, wave, groupColor(g));
        }
      }
      content.append(lane);
    }

    // 切换点层 + 播放头（绝对定位在 content 内）
    this.cutLayer = h('div', { class: 'cut-layer' });
    this.playheadLine = h('div', { class: 'playhead', style: `left:${this.x(this.curT)}px` }, h('div', { class: 'playhead-handle' }));
    content.append(this.cutLayer, this.playheadLine);
    this.scrollEl.append(content);

    const layout = h('div', { class: 'timeline-layout' },
      h('div', { class: 'timeline-main' }, monitor, toolbar, this.scrollEl),
      h('aside', { class: 'cut-panel' },
        h('div', { class: 'cut-panel-head' }, '切换点（可拖动/改机位/删除）'),
        this.cutListWrap = h('div', { class: 'cut-list' }),
      ),
    );
    this.el = h('div', { class: 'page-stack' }, layout);
    return this.el;
  }

  private pickTickStep(): number {
    const span = this.tMax - this.tMin;
    const target = span / 10;
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800];
    return steps.find((s) => s >= target) ?? 1800;
  }

  mount(): void {
    this.renderCuts();
    this.syncPreview(true);
    // rAF 播放循环
    const loop = (ts: number) => {
      if (this.destroyed) return;
      const dt = this.lastTs ? (ts - this.lastTs) / 1000 : 0;
      this.lastTs = ts;
      if (this.playing) {
        this.curT += dt;
        if (this.curT >= this.tMax) { this.curT = this.tMax; this.pause(); }
        this.updatePlayhead();
        this.syncPreview();
      }
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.video?.pause();
  }

  private updatePlayhead(): void {
    if (this.playheadLine) this.playheadLine.style.left = `${this.x(this.curT)}px`;
    if (this.timeLabel) this.timeLabel.textContent = fmtTime(this.curT);
    // 自动滚动跟随
    if (this.scrollEl && this.playing) {
      const sx = this.x(this.curT);
      if (sx < this.scrollEl.scrollLeft + 80 || sx > this.scrollEl.scrollLeft + this.scrollEl.clientWidth - 80) {
        this.scrollEl.scrollLeft = sx - this.scrollEl.clientWidth * 0.4;
      }
    }
  }

  seek(t: number): void {
    this.curT = clamp(t, this.tMin, this.tMax);
    this.updatePlayhead();
    this.syncPreview(true);
  }

  togglePlay(): void {
    this.playing = !this.playing;
    const btn = this.el.querySelector('.timeline-toolbar .btn-primary');
    if (btn) btn.textContent = this.playing ? '⏸ 暂停' : '▶ 播放';
    if (this.playing) { this.lastTs = 0; this.syncPreview(true); }
    else this.video?.pause();
  }
  stop(): void { this.pause(); this.seek(this.tMin); }
  private pause(): void { this.playing = false; this.video?.pause(); const btn = this.el.querySelector('.timeline-toolbar .btn-primary'); if (btn) btn.textContent = '▶ 播放'; }

  zoom(f: number): void {
    this.pxPerSec = clamp(this.pxPerSec * f, 0.05, 60);
    this.onRelayout?.();
  }
  zoomFit(): void { this.pxPerSec = 1500 / (this.tMax - this.tMin); this.onRelayout?.(); }

  // ---- 预览联动 ----
  private activeGroupAt(t: number): string {
    const cuts = store.get().cuts;
    const applicable = cuts.filter((c) => c.time <= t).sort((a, b) => a.time - b.time);
    return applicable.length ? applicable[applicable.length - 1].cameraGroup : (this.groups[0] ?? '');
  }
  private coveringRow(group: string, t: number): ClipRow | undefined {
    const cands = this.rows.filter((r) => r.cameraGroup === group && this.result.placements[r.id]);
    for (const r of cands) {
      const p = this.result.placements[r.id];
      if (t >= p.startGlobal - 0.05 && t <= p.endGlobal + 0.05) return r;
    }
    return cands[0];
  }

  private syncPreview(force = false): void {
    const g = this.activeGroupAt(this.curT);
    const row = this.coveringRow(g, this.curT);
    const label = this.el.querySelector('#monitor-label');
    if (label) label.textContent = `监视器：${g}${row ? ' · ' + row.name : ''} ｜ ${fmtTime(this.curT)}`;
    if (!row) { this.drawMonitorFrame(this.curT); return; }
    const p = this.result.placements[row.id];
    const mediaT = clamp((this.curT - p.origin) / p.rate, 0, row.durationSec || 1);
    const hasFileVideo = row.file && row.objectUrl && row.kind === 'video';
    if (hasFileVideo && this.video) {
      this.monitorCanvas!.style.display = 'none';
      this.video.style.display = 'block';
      if (this.video.dataset.rowId !== row.id) {
        this.video.dataset.rowId = row.id;
        this.video.src = row.objectUrl!;
        this.video.currentTime = mediaT;
        if (this.playing) void this.video.play().catch(() => undefined);
      } else {
        if (force || Math.abs(this.video.currentTime - mediaT) > 0.25) this.video.currentTime = mediaT;
        if (this.playing && this.video.paused) void this.video.play().catch(() => undefined);
        if (!this.playing && !this.video.paused) this.video.pause();
      }
    } else {
      if (this.video) this.video.style.display = 'none';
      this.monitorCanvas!.style.display = 'block';
      this.drawMonitorFrame(mediaT, row);
    }
  }

  private drawMonitorFrame(mediaT: number, row?: ClipRow): void {
    const cv = this.monitorCanvas;
    if (!cv) return;
    const ctx = cv.getContext('2d')!;
    const W = cv.width, H = cv.height;
    ctx.fillStyle = '#070b16'; ctx.fillRect(0, 0, W, H);
    const peaks = (row && this.result.waves?.[row.id]) || this.result.waves?.[this.rows[0]?.id] || [];
    const color = groupColor(row?.cameraGroup ?? this.activeGroupAt(this.curT));
    if (peaks.length) {
      const cy = H / 2;
      for (let i = 0; i < peaks.length; i++) {
        const x = (i / (peaks.length - 1)) * W;
        const h = 24 + peaks[i] * H * 0.55;
        ctx.fillStyle = i / peaks.length <= (mediaT / (row?.durationSec || 1)) ? color : 'rgba(255,255,255,0.18)';
        ctx.fillRect(x, cy - h / 2, Math.max(1, W / peaks.length - 1), h);
      }
    }
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = '700 34px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(row ? row.name : '多机位时间线预览', W / 2, 70);
    ctx.font = '20px system-ui'; ctx.fillStyle = color;
    ctx.fillText(`${row?.cameraGroup ?? this.activeGroupAt(this.curT)} · ${fmtTime(this.curT)}`, W / 2, H - 28);
    ctx.textAlign = 'left';
  }

  // ---- 切换点 ----
  private generateCuts(): void {
    const sug = suggestCuts(this.result, { maxCuts: 16, minGapSec: 3 });
    const groupOf = new Map(this.rows.map((r) => [r.id, r.cameraGroup]));
    const cuts: CutPoint[] = sug.map((c) => ({
      id: uid('cut'), time: c.time,
      cameraGroup: (c.clipId && groupOf.get(c.clipId)) || this.groups[0] || '',
      clipId: c.clipId ?? undefined, score: c.score, auto: true,
    }));
    store.set({ cuts });
    this.renderCuts();
    this.renderCutMarkers();
  }

  addCutAt(t: number): void {
    const g = this.activeGroupAt(t);
    const row = this.coveringRow(g, t);
    const cut: CutPoint = { id: uid('cut'), time: clamp(t, this.tMin, this.tMax), cameraGroup: g, clipId: row?.id, score: 1, auto: false };
    store.set({ cuts: [...store.get().cuts, cut].sort((a, b) => a.time - b.time), selectedCutId: cut.id });
    this.renderCuts(); this.renderCutMarkers();
  }

  private deleteCut(id: string): void {
    store.set({ cuts: store.get().cuts.filter((c) => c.id !== id) });
    this.renderCuts(); this.renderCutMarkers();
  }
  private updateCut(id: string, patch: Partial<CutPoint>): void {
    store.set({ cuts: store.get().cuts.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
    this.renderCutMarkers();
  }

  private renderCutMarkers(): void {
    if (!this.cutLayer) return;
    clear(this.cutLayer);
    for (const c of store.get().cuts) {
      const xx = this.x(c.time);
      const marker = h('div', {
        class: `cut-marker ${store.get().selectedCutId === c.id ? 'selected' : ''}`,
        style: `left:${xx}px`,
        title: `${fmtTime(c.time)} · ${c.cameraGroup}`,
        onpointerdown: (e: PointerEvent) => this.startDragCut(e, c.id),
        onclick: (e: MouseEvent) => { e.stopPropagation(); store.set({ selectedCutId: c.id }); this.renderCuts(); this.renderCutMarkers(); },
      }, h('div', { class: 'cut-flag', style: `background:${groupColor(c.cameraGroup)}` }), h('div', { class: 'cut-line' }));
      this.cutLayer.append(marker);
    }
  }

  private startDragCut(e: PointerEvent, id: string): void {
    e.preventDefault(); e.stopPropagation();
    this.dragCut = { id, pointerId: e.pointerId };
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => {
      if (!this.dragCut || this.dragCut.id !== id) return;
      const content = this.scrollEl!.firstElementChild as HTMLElement;
      const rect = this.scrollEl!.getBoundingClientRect();
      const px = ev.clientX - rect.left + this.scrollEl!.scrollLeft;
      const t = clamp(this.tFromX(px), this.tMin, this.tMax);
      const marker = this.cutLayer?.querySelector(`.cut-marker`) as HTMLElement | null;
      void marker;
      // 直接移动对应 marker
      const markers = this.cutLayer!.querySelectorAll<HTMLElement>('.cut-marker');
      const idx = store.get().cuts.findIndex((c) => c.id === id);
      if (markers[idx]) markers[idx].style.left = `${this.x(t)}px`;
      this.curT = t; this.updatePlayhead();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (this.dragCut) {
        // 从 marker 当前位置反算时间
        const markers = this.cutLayer!.querySelectorAll<HTMLElement>('.cut-marker');
        const idx = store.get().cuts.findIndex((c) => c.id === id);
        const left = parseFloat(markers[idx]?.style.left ?? '');
        if (Number.isFinite(left)) this.updateCut(id, { time: clamp(this.tFromX(left), this.tMin, this.tMax) });
      }
      this.dragCut = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  private renderCuts(): void {
    const wrap = this.cutListWrap;
    if (!wrap) return;
    clear(wrap);
    const cuts = [...store.get().cuts].sort((a, b) => a.time - b.time);
    if (!cuts.length) {
      wrap.append(h('div', { class: 'muted small pad' }, '暂无切换点。点“按热闹程度生成建议”，或播放时“在播放头添加”，也可双击时间线。'));
      return;
    }
    const groupOptions = [...new Set(this.rows.map((r) => r.cameraGroup))].map((g) => ({ value: g, label: g }));
    cuts.forEach((c, i) => {
      const item = h('div', { class: `cut-item ${store.get().selectedCutId === c.id ? 'selected' : ''}` },
        h('div', { class: 'cut-item-top' },
          h('span', { class: 'cut-idx', style: `background:${groupColor(c.cameraGroup)}` }, String(i + 1)),
          h('span', { class: 'mono cut-time' }, fmtTime(c.time)),
          c.auto ? badge('建议', 'info') : badge('手动', 'muted'),
          h('span', { class: 'flex-spacer' }),
          button('×', () => this.deleteCut(c.id), { small: true, danger: true }),
        ),
        h('div', { class: 'cut-item-edit' },
          h('label', { class: 'field-label' }, '时间(秒)'),
          h('input', { class: 'input', type: 'number', step: '0.1', value: c.time.toFixed(2),
            onchange: (e: Event) => this.updateCut(c.id, { time: clamp(parseFloat((e.target as HTMLInputElement).value) || c.time, this.tMin, this.tMax) }) }),
          h('label', { class: 'field-label' }, '机位'),
          select(groupOptions, c.cameraGroup, (v) => this.updateCut(c.id, { cameraGroup: v }), { class: 'select small' }),
        ),
      );
      item.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button,input,select')) return;
        store.set({ selectedCutId: c.id }); this.seek(c.time); this.renderCuts(); this.renderCutMarkers();
      });
      wrap.append(item);
    });
  }
}

function drawWaveToCanvas(cv: HTMLCanvasElement, wave: number[], color: string): void {
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const n = wave.length;
  const bw = W / n;
  for (let i = 0; i < n; i++) {
    const h = Math.max(1, wave[i] * (H - 6));
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.35 + wave[i] * 0.65;
    ctx.fillRect(i * bw, (H - h) / 2, Math.max(1, bw - 0.5), h);
  }
  ctx.globalAlpha = 1;
}
