// 多机位时间线页：轨道可视化 + 热闹度曲线 + 可编辑切换点 + 播放头预览
import { store, navigate } from '../store.js';
import { toast, fmtTime } from '../widgets.js';
import { computeEnergyCurve, suggestCutPoints } from '../../audio/energy.js';
import { localToGlobal } from '../../core/graph.js';
import type { CutPoint } from '../../types.js';

const HUES = [210, 140, 20, 280, 0, 170, 45, 320, 95, 250];

export function renderTimelinePage(root: HTMLElement): void {
  const s = store.get();
  if (s.placements.length === 0) {
    root.innerHTML = '<div class="card"><h2>多机位时间线</h2><p class="muted">尚未完成对齐，请先到声音对齐页运行。</p><button class="btn" id="back">去对齐</button></div>';
    root.querySelector('#back')!.addEventListener('click', () => navigate('align'));
    return;
  }

  const clips = s.clips.filter((c) => s.placements.some((p) => p.clipId === c.id));
  const placementMap = new Map(s.placements.map((p) => [p.clipId, p]));
  const gStart = s.globalStart;
  const gEnd = s.globalEnd;
  const span = Math.max(1, gEnd - gStart);

  root.innerHTML = `
    <div class="card">
      <h2>③ 多机位时间线</h2>
      <div class="row">
        <button class="btn" id="suggest">按热闹程度生成切换建议</button>
        <button class="btn secondary" id="clear-cuts">清空切换点</button>
        <label class="field">最短停留 (s)<input type="number" id="min-hold" value="4" min="1" max="60" style="width:70px"></label>
        <span class="muted" id="cut-summary"></span>
      </div>
      <div class="legend" style="margin-top:10px">
        <span><span class="dot" style="background:var(--warn)"></span>切换点（可拖动/删除）</span>
        <span><span class="dot" style="background:#fff"></span>播放头</span>
        <span class="muted">色块 = 各机位在全局时间线上的覆盖区间，亮度 = 热闹程度</span>
      </div>
    </div>
    <div class="card">
      <div class="ruler" id="ruler"></div>
      <div id="tracks"></div>
      <div class="row" style="margin-top:14px">
        <button class="btn ghost small" id="add-cut">在播放头处加切换点</button>
        <button class="btn" id="go-export">进入成片导出 →</button>
      </div>
    </div>
    <div class="card">
      <h3>切换点列表（可手动调整时间与目标机位）</h3>
      <div class="scroll-x"><table><thead><tr><th>时间</th><th>切到机位</th><th>热闹度</th><th>来源</th><th>操作</th></tr></thead><tbody id="cut-rows"></tbody></table></div>
    </div>
  `;

  let playhead = gStart;
  const tracksEl = root.querySelector('#tracks') as HTMLElement;
  const rulerEl = root.querySelector('#ruler') as HTMLElement;

  // 计算热闹度曲线（用于轨道着色与切换建议）
  const curves = clips.map((c) => computeEnergyCurve(c, placementMap.get(c.id)!, 0.5));
  const energyAt = (clipId: string, gSec: number): number => {
    const curve = curves.find((c) => c.clipId === clipId);
    if (!curve) return 0;
    let lo = 0;
    let hi = curve.times.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (curve.times[mid] < gSec) lo = mid + 1;
      else hi = mid;
    }
    return Math.abs(curve.times[lo] - gSec) <= 0.5 ? curve.energy[lo] : 0;
  };

  function drawRuler(): void {
    rulerEl.innerHTML = '';
    const tickCount = Math.min(12, Math.floor(span / 30) + 1);
    for (let i = 0; i <= tickCount; i++) {
      const t = gStart + (span * i) / tickCount;
      const span2 = document.createElement('span');
      span2.style.left = `${((t - gStart) / span) * 100}%`;
      span2.textContent = fmtTime(t);
      rulerEl.appendChild(span2);
    }
  }

  function drawTracks(): void {
    tracksEl.innerHTML = '';
    clips.forEach((clip, idx) => {
      const p = placementMap.get(clip.id)!;
      const track = document.createElement('div');
      track.className = 'track';
      const left = ((p.offset - gStart) / span) * 100;
      const width = ((clip.duration * (1 + p.rate)) / span) * 100;
      const hue = HUES[idx % HUES.length];
      const block = document.createElement('div');
      block.className = 'clip-block';
      block.style.left = `${left}%`;
      block.style.width = `${width}%`;
      block.style.background = `hsl(${hue},60%,38%)`;
      block.title = `${clip.fileName}｜起点 ${p.offset.toFixed(2)}s｜漂移 ${p.rate.toExponential(1)}`;
      // 用热闹度叠加亮带
      block.innerHTML = `<span>${clip.fileName}</span>`;
      track.appendChild(block);

      // 切换点标记（只在每条轨上画全局标记）
      for (const cut of store.get().cuts) {
        const marker = document.createElement('div');
        marker.className = 'cut-marker';
        marker.style.left = `${((cut.time - gStart) / span) * 100}%`;
        marker.title = `切换 @${fmtTime(cut.time)}`;
        track.appendChild(marker);
      }
      // 播放头
      const ph = document.createElement('div');
      ph.className = 'playhead';
      ph.style.left = `${((playhead - gStart) / span) * 100}%`;
      ph.dataset.role = 'playhead';
      track.appendChild(ph);

      // 点击轨道移动播放头并可加切换点
      track.addEventListener('click', (e) => {
        const rect = track.getBoundingClientRect();
        const ratio = (e.clientX - rect.left) / rect.width;
        playhead = gStart + ratio * span;
        drawTracks();
      });
      tracksEl.appendChild(track);
    });
  }

  function renderCutRows(): void {
    const st = store.get();
    root.querySelector('#cut-summary')!.textContent = `共 ${st.cuts.length} 个切换点`;
    const tbody = root.querySelector('#cut-rows') as HTMLElement;
    tbody.innerHTML = '';
    [...st.cuts].sort((a, b) => a.time - b.time).forEach((cut) => {
      const tr = document.createElement('tr');
      const options = clips.map((c) => `<option value="${c.id}" ${c.id === cut.toClipId ? 'selected' : ''}>${c.fileName}</option>`).join('');
      tr.innerHTML = `
        <td><input type="number" step="0.1" value="${cut.time.toFixed(2)}" class="cut-time mono" style="width:90px"></td>
        <td><select class="cut-target">${options}</select></td>
        <td class="mono">${cut.energy.toFixed(2)}</td>
        <td>${cut.auto ? '<span class="badge info">自动</span>' : '<span class="badge warn">手动</span>'}</td>
        <td><button class="btn small danger cut-del">删除</button></td>`;
      tr.querySelector<HTMLInputElement>('.cut-time')!.addEventListener('change', (e) => {
        const val = Number((e.target as HTMLInputElement).value);
        store.update((d) => {
          const target = d.cuts.find((c) => c.id === cut.id);
          if (target) target.time = Math.max(gStart, Math.min(gEnd, val));
          d.cuts = [...d.cuts].sort((a, b) => a.time - b.time);
        });
        drawTracks();
        renderCutRows();
      });
      tr.querySelector<HTMLSelectElement>('.cut-target')!.addEventListener('change', (e) => {
        const val = (e.target as HTMLSelectElement).value;
        store.update((d) => {
          const target = d.cuts.find((c) => c.id === cut.id);
          if (target) target.toClipId = val;
        });
      });
      tr.querySelector('.cut-del')!.addEventListener('click', () => {
        store.update((d) => {
          d.cuts = d.cuts.filter((c) => c.id !== cut.id);
        });
        drawTracks();
        renderCutRows();
      });
      tbody.appendChild(tr);
    });
  }

  root.querySelector('#suggest')!.addEventListener('click', () => {
    const minHold = Number((root.querySelector('#min-hold') as HTMLInputElement).value) || 4;
    const suggested = suggestCutPoints(curves, minHold);
    store.update((d) => {
      // 保留手动切换点，合并自动建议
      const manual = d.cuts.filter((c) => !c.auto);
      d.cuts = [...manual, ...suggested].sort((a, b) => a.time - b.time);
    });
    toast(`已生成 ${suggested.length} 个切换建议，可在下方手动调整`);
    drawTracks();
    renderCutRows();
  });

  root.querySelector('#clear-cuts')!.addEventListener('click', () => {
    store.update((d) => {
      d.cuts = [];
    });
    drawTracks();
    renderCutRows();
  });

  root.querySelector('#add-cut')!.addEventListener('click', () => {
    // 选播放头时刻最热闹的机位作为目标
    let bestId = clips[0].id;
    let bestE = -1;
    for (const c of clips) {
      const e = energyAt(c.id, playhead);
      if (e > bestE) {
        bestE = e;
        bestId = c.id;
      }
    }
    const cut: CutPoint = {
      id: `cut-manual-${Date.now()}`,
      time: playhead,
      toClipId: bestId,
      energy: bestE,
      auto: false,
    };
    store.update((d) => {
      d.cuts = [...d.cuts.filter((c) => Math.abs(c.time - cut.time) > 0.05), cut].sort((a, b) => a.time - b.time);
    });
    drawTracks();
    renderCutRows();
  });

  root.querySelector('#go-export')!.addEventListener('click', () => navigate('export'));

  drawRuler();
  drawTracks();
  renderCutRows();
  void localToGlobal;
}
