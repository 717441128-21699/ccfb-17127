// 声音对齐页：Worker 池跑两两匹配 -> 全局求解 -> 展示关系网、置信度、孤立素材
import { store, navigate } from '../store.js';
import { toast, fmtDuration } from '../widgets.js';
import { AlignmentPool } from '../../alignment/pool.js';
import { alignAll, toEdgeView, toPlacementView, type AlignmentInput } from '../../alignment/orchestrate.js';
import { solveTimeline } from '../../core/graph.js';
import type { PairMatch } from '../../core/matching.js';
import type { ClipMeta } from '../../types.js';

export function renderAlignPage(root: HTMLElement): void {
  const s = store.get();
  const readyClips = s.clips.filter((c) => c.status === 'ready');
  root.innerHTML = `
    <div class="card">
      <h2>② 声音对齐</h2>
      <p class="muted">对所有素材两两计算声音特征匹配（mel 频谱粗对齐 + 分段 GCC-PHAT 精对齐 + 时钟漂移拟合），
      再把匹配边拼成关系网，加权最小二乘解出每条素材在统一时间线上的起点与漂移率。</p>
      <div class="row">
        <button class="btn" id="run-align" ${s.aligning ? 'disabled' : ''}>${s.aligning ? '对齐中…' : `开始对齐（${readyClips.length} 段，${pairCount(readyClips.length)} 对）`}</button>
        <button class="btn secondary" id="single-thread" title="不使用 Worker，串行计算（调试用）">串行计算</button>
        <span id="align-status" class="muted"></span>
      </div>
      <div class="progress" style="margin-top:12px; display:none" id="prog-wrap"><div id="prog-bar" style="width:0%"></div></div>
    </div>

    <div class="card" id="isolated-card" style="display:none">
      <h2>无法挂接的素材</h2>
      <p class="muted">以下素材与任何其他素材都找不到可信声音重叠，已单独列出、未塞进时间线：</p>
      <div class="pill-row" id="isolated-list"></div>
    </div>

    <div class="card">
      <h2>匹配关系网（<span id="edge-count">0</span> 条边，<span id="ok-count">0</span> 条可信）</h2>
      <div class="scroll-x">
        <table>
          <thead><tr><th>素材 A</th><th>素材 B</th><th>状态</th><th>置信度</th><th>内点率</th><th>有效窗</th><th>漂移斜率</th><th>原因</th></tr></thead>
          <tbody id="edge-rows"></tbody>
        </table>
      </div>
    </div>

    <div class="card" id="placement-card" style="display:none">
      <h2>全局时间线求解结果</h2>
      <div class="scroll-x">
        <table>
          <thead><tr><th>素材</th><th>全局起点 (s)</th><th>相对漂移率</th><th>连通分量</th><th>真值核对</th></tr></thead>
          <tbody id="place-rows"></tbody>
        </table>
      </div>
      <div class="row" style="margin-top:14px">
        <button class="btn" id="go-timeline">进入多机位时间线 →</button>
      </div>
    </div>
  `;

  root.querySelector('#run-align')!.addEventListener('click', () => void run(true));
  root.querySelector('#single-thread')!.addEventListener('click', () => void run(false));
  root.querySelector('#go-timeline')!.addEventListener('click', () => navigate('timeline'));

  function buildInputs(clips: ClipMeta[]): AlignmentInput[] {
    return clips.map((c) => ({
      clipId: c.id,
      // 特征对象在导入时注册到 energy 模块的 registry；这里通过闭包取回
      features: getFeatures(c.id),
      wave: c.analysisWave!,
      durationSeconds: c.duration,
    }));
  }

  async function run(useWorkers: boolean): Promise<void> {
    const clips = store.get().clips.filter((c) => c.status === 'ready');
    if (clips.length < 2) {
      toast('至少需要两段已就绪素材', 'err');
      return;
    }
    store.set({ aligning: true, alignProgress: { done: 0, total: pairCount(clips.length) } });
    (root.querySelector('#run-align') as HTMLButtonElement).disabled = true;
    root.querySelector('#prog-wrap')!.removeAttribute('style');
    root.querySelector('#align-status')!.textContent = useWorkers ? 'Worker 并行计算中…' : '串行计算中…';

    try {
      const inputs = buildInputs(clips);
      let edges: PairMatch[];
      if (useWorkers && typeof Worker !== 'undefined') {
        const pool = new AlignmentPool();
        const jobs = [];
        for (let i = 0; i < inputs.length; i++) {
          for (let j = i + 1; j < inputs.length; j++) jobs.push({ a: inputs[i], b: inputs[j] });
        }
        pool.setProgressHandler((p) => {
          store.set({ alignProgress: p });
          (root.querySelector('#prog-bar') as HTMLElement).style.width = `${(p.done / p.total) * 100}%`;
        });
        edges = await pool.run(jobs);
        pool.dispose();
      } else {
        edges = alignAll(inputs).edges;
      }
      const durations = new Map(clips.map((c) => [c.id, c.duration]));
      const solution = solveTimeline(
        clips.map((c) => c.id),
        edges,
        durations,
      );
      store.update((d) => {
        d.edges = edges.map(toEdgeView);
        d.placements = toPlacementView(solution);
        d.isolated = [...solution.isolated];
        d.globalStart = solution.globalStart;
        d.globalEnd = solution.globalEnd;
      });
      root.querySelector('#align-status')!.textContent = `完成：${edges.filter((e) => e.accepted).length}/${edges.length} 对匹配成功，${solution.isolated.length} 段孤立`;
      toast('对齐完成');
      renderResults(clips);
    } catch (err) {
      toast(`对齐失败：${(err as Error).message}`, 'err', 8000);
      root.querySelector('#align-status')!.textContent = '失败';
    } finally {
      store.set({ aligning: false });
      (root.querySelector('#run-align') as HTMLButtonElement).disabled = false;
    }
  }

  function renderResults(clips: ClipMeta[]): void {
    const st = store.get();
    root.querySelector('#edge-count')!.textContent = String(st.edges.length);
    root.querySelector('#ok-count')!.textContent = String(st.edges.filter((e) => e.accepted).length);
    const nameOf = (id: string) => clips.find((c) => c.id === id)?.fileName ?? id;
    const tbody = root.querySelector('#edge-rows') as HTMLElement;
    tbody.innerHTML = '';
    for (const e of [...st.edges].sort((a, b) => Number(b.accepted) - Number(a.accepted))) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${nameOf(e.aId)}</td>
        <td>${nameOf(e.bId)}</td>
        <td>${e.accepted ? '<span class="badge ok">可信</span>' : '<span class="badge warn">拒绝</span>'}</td>
        <td class="mono">${e.confidence.toFixed(3)}</td>
        <td class="mono">${e.inlierRatio.toFixed(2)}</td>
        <td class="mono">${e.goodSegments}</td>
        <td class="mono">${e.slope.toExponential(1)}</td>
        <td class="muted">${e.rejectReason ?? '—'}</td>`;
      tbody.appendChild(tr);
    }

    const isoCard = root.querySelector('#isolated-card') as HTMLElement;
    if (st.isolated.length) {
      isoCard.style.display = '';
      root.querySelector('#isolated-list')!.innerHTML = st.isolated
        .map((id) => `<span class="badge err">${nameOf(id)}</span>`)
        .join('');
    } else {
      isoCard.style.display = 'none';
    }

    const placeCard = root.querySelector('#placement-card') as HTMLElement;
    placeCard.style.display = '';
    const prows = root.querySelector('#place-rows') as HTMLElement;
    prows.innerHTML = '';
    for (const p of st.placements) {
      const clip = clips.find((c) => c.id === p.clipId);
      const gt = clip?.groundTruth;
      let verify = '<span class="muted">无真值</span>';
      if (gt) {
        // 真值核对：起点与漂移率（真值已在同一相对基准下由合成页标注 globalStart）
        const offsetErr = Math.abs(p.offset - gt.globalStart);
        const rateErr = Math.abs(p.rate - (gt.rate - 1));
        const ok = offsetErr < 1 / 30;
        verify = ok
          ? `<span class="badge ok">起点误差 ${offsetErr.toFixed(3)}s ✓</span>`
          : `<span class="badge err">起点误差 ${offsetErr.toFixed(3)}s</span>`;
        verify += ` <span class="muted mono">速率差 ${rateErr.toExponential(1)}</span>`;
      }
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${clip?.fileName ?? p.clipId}</td>
        <td class="mono">${p.offset.toFixed(3)}</td>
        <td class="mono">${p.rate.toExponential(2)}</td>
        <td class="mono">#${p.componentId}</td>
        <td>${verify}</td>`;
      prows.appendChild(tr);
    }
  }

  if (store.get().edges.length) renderResults(readyClips);
}

function pairCount(n: number): number {
  return (n * (n - 1)) / 2;
}

// 从 energy 模块的特征注册表取回（导入时注册）
import { getRegisteredFeatures } from '../../audio/energy.js';
function getFeatures(clipId: string) {
  const f = getRegisteredFeatures(clipId);
  if (!f) throw new Error(`素材 ${clipId} 特征缺失，请重新导入`);
  return f;
}
void fmtDuration;
