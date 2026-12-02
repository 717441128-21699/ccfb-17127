// 页面 2：声音对齐（Worker 运行核心；关系网络图；边诊断；孤儿清单；真值对照）
import { h, clear, fmtTime, groupColor } from '../dom';
import { button, card, badge, progressBar, stat, emptyState } from '../widgets';
import { store, type ClipRow } from '../../app/state';
import { runAlignment } from '../../app/run-alignment';
import { checkAgainstTruth } from '../../app/truth-check';
import type { AlignResult } from '../../core/types';

let started = false;

export function mountAlign(root: HTMLElement): () => void {
  const host = h('div', {});
  root.append(host);
  let autoStarted = false;

  async function start(): Promise<void> {
    const s = store.get();
    const ready = s.clips.filter((c) => c.decodeState === 'ready');
    if (ready.length < 2) { store.set({ notice: '至少需要 2 段已就绪素材' }); store.set({ page: 'import' }); return; }
    started = true;
    store.set({ aligning: true, progress: { stage: 'features', done: 0, total: ready.length, message: '启动对齐 Worker…' }, result: null, notice: null });
    try {
      const result = await runAlignment(ready, (p) => store.set({ progress: p }));
      store.set({ result, aligning: false, progress: null });
    } catch (e) {
      store.set({ aligning: false, progress: null, notice: `对齐失败：${e instanceof Error ? e.message : String(e)}` });
    }
  }

  function render(): void {
    clear(host);
    const s = store.get();
    if (s.aligning) {
      host.append(renderAligning(s.progress?.message ?? '准备中…', s.progress ? s.progress.done / Math.max(1, s.progress.total) : 0, s.progress?.stage));
      return;
    }
    if (!s.result) {
      // 未在运行且无结果：可能是首次进入或上次失败
      host.append(card('② 声音自动对齐', h('div', { class: 'align-running' },
        s.notice ? h('div', { class: 'notice notice-err' }, s.notice) : h('div', { class: 'muted' }, '准备开始对齐…'),
        h('div', { class: 'row gap' },
          button('开始对齐', () => void start(), { primary: true, icon: '🎯' }),
          button('返回导入', () => store.set({ page: 'import' })),
        ))));
      return;
    }
    host.append(renderResult(s.result));
  }

  function renderAligning(message: string, frac: number, stage?: string): HTMLElement {
    return card('② 声音自动对齐', h('div', { class: 'align-running' },
      h('div', { class: 'spinner' }),
      h('div', { class: 'align-msg' }, message),
      progressBar(frac, stage ? `阶段：${stage}` : undefined),
      h('div', { class: 'muted small' }, '特征提取 → 两两指纹/包络匹配 → 关系网漂移求解；20 段约 6 小时素材目标 3 分钟内完成'),
    ), { class: 'align-card' });
  }

  function renderResult(r: AlignResult): HTMLElement {
    const s = store.get();
    const readyRows = s.clips;
    const rowById = new Map(readyRows.map((c) => [c.id, c]));
    const truthReport = s.truth ? checkAgainstTruth(r, s.truth) : null;

    const stats = h('div', { class: 'stat-grid' },
      stat('素材段数', String(r.diagnostics.totalClips)),
      stat('入网时间线', String(Object.keys(r.placements).filter((id) => !r.unmatched.includes(id)).length), '#7be0a4'),
      stat('未匹配（单列）', String(r.unmatched.length), r.unmatched.length ? '#ff8fa3' : '#7be0a4'),
      stat('对齐边', `${r.diagnostics.acceptedEdgeCount}/${r.diagnostics.pairCount}`),
      stat('总耗时', `${(r.diagnostics.totalMs / 1000).toFixed(1)}s`),
      stat('最大 Pair 误差', truthReport ? `${truthReport.maxErrMs.toFixed(1)}ms` : '—', truthReport && truthReport.maxFrames <= 1 ? '#7be0a4' : '#ffd166'),
    );

    const truthCard = truthReport ? card('🎯 真值对照（ground-truth.json）', renderTruth(truthReport), {
      class: truthReport.passed === truthReport.pairCount && truthReport.orphanOk && truthReport.restartOk ? 'card-ok' : 'card-warn',
      actions: [badge(`${truthReport.passed}/${truthReport.pairCount} 对 ≤1帧`, truthReport.passed === truthReport.pairCount ? 'ok' : 'bad'),
        badge(`最大 ${truthReport.maxFrames.toFixed(2)} 帧`, truthReport.maxFrames <= 1 ? 'ok' : 'bad'),
        badge(truthReport.orphanOk ? '孤儿隔离✓' : '孤儿✗', truthReport.orphanOk ? 'ok' : 'bad'),
        badge(truthReport.restartOk ? '重启挂线✓' : '重启✗', truthReport.restartOk ? 'ok' : 'bad')],
    }) : null;

    const graphCard = card('关系网 · 多机位时间线落点', renderGraph(r, rowById), {
      hint: '横轴=主时间轴；纵泳道=机位组；连线=两两声音对齐边（颜色越深置信越高）',
      actions: [button('重新对齐', () => void start(), { small: true, icon: '↻' }),
        button('前往多机位时间线 →', () => store.set({ page: 'timeline' }), { primary: true, small: true, icon: '🎚️' })],
    });

    const unmatchedCard = r.unmatched.length
      ? card('⚠️ 与谁都对不上的素材（单独列出，未硬塞时间线）',
          h('div', { class: 'unmatched-list' }, ...r.unmatched.map((id) => {
            const row = rowById.get(id);
            return h('div', { class: 'unmatched-item' },
              h('span', { class: 'dot', style: `background:${groupColor(row?.cameraGroup ?? id)}` }),
              h('div', {}, h('div', { class: 'clip-name' }, row?.name ?? id), h('div', { class: 'clip-sub' }, row?.cameraLabel ?? '无足够相似的现场声音')),
              badge('未匹配', 'bad'));
          })), { class: 'card-warn' })
      : card('未匹配素材', h('div', { class: 'muted' }, '所有素材均已并入主时间线。'), { actions: [badge('0 段孤儿', 'ok')] });

    const edgeRows = r.edges
      .filter((e) => e.accepted)
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, 80);
    const edgeCard = card(`两两对齐边诊断（展示置信最高 ${edgeRows.length} 条 / 共 ${r.diagnostics.acceptedEdgeCount} 条接受）`,
      h('div', { class: 'table-wrap' },
        h('table', { class: 'data-table' },
          h('thead', {}, h('tr', {}, ...['素材 A', '素材 B', '重叠(s)', '截距 α(s)', '漂移 β(ppm)', '细化NCC', '块', '置信', '状态'].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...edgeRows.map((e) => h('tr', {},
            h('td', { class: 'mono' }, e.aId), h('td', { class: 'mono' }, e.bId),
            h('td', { class: 'num' }, e.overlapSec.toFixed(0)),
            h('td', { class: 'num' }, e.alpha.toFixed(2)),
            h('td', { class: 'num' }, ((e.beta - 1) * 1e6).toFixed(1)),
            h('td', { class: 'num' }, e.medianChunkNcc.toFixed(2)),
            h('td', { class: 'num' }, String(e.chunks)),
            h('td', { class: 'num' }, e.confidence.toFixed(2)),
            h('td', {}, e.droppedReason ? badge('剔除', 'bad') : badge('采用', 'ok')),
          ))),
        )),
      { hint: 'β 为两台手机时钟速率比；|β−1|×10⁶ 即漂移 ppm，全局求解据此校正头尾帧差' });

    const deviceCard = card('设备音色自动分组（建议；机位以导入页/时间线分组为准）',
      h('div', { class: 'device-groups' }, ...r.deviceGroups.map((g) =>
        h('div', { class: 'device-group' },
          h('div', { class: 'device-group-head' }, h('span', { class: 'dot', style: `background:${groupColor(g.groupId)}` }), g.label, h('span', { class: 'muted small' }, ` ${g.clipIds.length} 段`)),
          h('div', { class: 'chip-wrap' }, ...g.clipIds.map((id) => h('span', { class: 'chip' }, rowById.get(id)?.name ?? id))),
        ))));

    const notice = s.notice ? h('div', { class: 'notice notice-err' }, s.notice) : null;
    return h('div', { class: 'page-stack' }, notice, stats, truthCard, graphCard,
      h('div', { class: 'grid-2' }, unmatchedCard, deviceCard), edgeCard);
  }

  function renderTruth(report: ReturnType<typeof checkAgainstTruth>): HTMLElement {
    const worst = report.pairs.filter((p) => Number.isFinite(p.maxErrMs)).slice(0, 10);
    return h('div', {},
      h('div', { class: 'truth-summary' },
        `50 个真值重叠对中 ${report.passed} 对误差 ≤ 1 帧（33.3ms）；全局最大 ${report.maxErrMs.toFixed(2)}ms（${report.maxFrames.toFixed(3)} 帧）。`,
        h('div', { class: 'muted small' }, '验收口径与 scripts/verify-alignment.ts 一致：在真值重叠区间内 61 点密采样两两仿射误差。')),
      h('div', { class: 'table-wrap' },
        h('table', { class: 'data-table compact' },
          h('thead', {}, h('tr', {}, ...['片段对', '重叠(s)', '最大误差(ms)', '帧', '备注'].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...worst.map((p) => h('tr', { class: p.maxFrames <= 1 ? 'row-ok' : 'row-error' },
            h('td', { class: 'mono' }, `${p.a} ↔ ${p.b}`),
            h('td', { class: 'num' }, p.overlapSec.toFixed(0)),
            h('td', { class: 'num' }, Number.isFinite(p.maxErrMs) ? p.maxErrMs.toFixed(2) : '—'),
            h('td', { class: 'num' }, Number.isFinite(p.maxFrames) ? p.maxFrames.toFixed(3) : '—'),
            h('td', {}, p.note ? badge(p.note, 'warn') : (p.maxFrames <= 1 ? badge('≤1帧', 'ok') : badge('超差', 'bad'))),
          ))),
        )),
    );
  }

  function renderGraph(r: AlignResult, rowById: Map<string, ClipRow>): HTMLElement {
    const W = 1080, H = 460;
    const ids = Object.keys(r.placements);
    let tMin = Infinity, tMax = -Infinity;
    for (const id of ids) { const p = r.placements[id]; if (!p) continue; tMin = Math.min(tMin, p.startGlobal); tMax = Math.max(tMax, p.endGlobal); }
    if (!Number.isFinite(tMin)) tMin = 0; if (tMax <= tMin) tMax = tMin + 1;
    const x = (t: number) => 56 + ((t - tMin) / (tMax - tMin)) * (W - 112);
    // 泳道按机位组
    const groups = [...new Set(ids.map((id) => rowById.get(id)?.cameraGroup ?? id))];
    const laneOf = new Map(groups.map((g, i) => [g, i]));
    const laneH = 58;
    const H2 = Math.max(H, groups.length * laneH + 70);
    const y = (id: string) => 44 + (laneOf.get(rowById.get(id)?.cameraGroup ?? id) ?? 0) * laneH;

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H2}`);
    svg.setAttribute('class', 'graph-svg');

    // 泳道背景与标签
    groups.forEach((g, i) => {
      const yy = 30 + i * laneH;
      const rect = document.createElementNS(svgNS, 'rect');
      rect.setAttribute('x', '8'); rect.setAttribute('y', String(yy - 14)); rect.setAttribute('width', String(W - 16)); rect.setAttribute('height', String(laneH - 8));
      rect.setAttribute('rx', '10'); rect.setAttribute('fill', i % 2 ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.012)');
      svg.appendChild(rect);
      const txt = document.createElementNS(svgNS, 'text');
      txt.setAttribute('x', '16'); txt.setAttribute('y', String(yy + 6)); txt.setAttribute('class', 'lane-label');
      txt.setAttribute('fill', groupColor(g)); txt.textContent = g;
      svg.appendChild(txt);
    });
    // 时间刻度
    for (let k = 0; k <= 6; k++) {
      const t = tMin + ((tMax - tMin) * k) / 6;
      const xx = x(t);
      const line = document.createElementNS(svgNS, 'line');
      line.setAttribute('x1', String(xx)); line.setAttribute('x2', String(xx)); line.setAttribute('y1', '24'); line.setAttribute('y2', String(H2 - 12));
      line.setAttribute('stroke', 'rgba(255,255,255,0.07)');
      svg.appendChild(line);
      const tx = document.createElementNS(svgNS, 'text');
      tx.setAttribute('x', String(xx + 4)); tx.setAttribute('y', String(H2 - 18)); tx.setAttribute('class', 'tick-label');
      tx.textContent = fmtTime(t);
      svg.appendChild(tx);
    }
    // 边
    const edgeLayer = document.createElementNS(svgNS, 'g');
    for (const e of r.edges) {
      if (!e.accepted) continue;
      const ya = y(e.aId), yb = y(e.bId);
      const xa = x(r.placements[e.aId]?.startGlobal ?? 0) + 10;
      const xb = x(r.placements[e.bId]?.startGlobal ?? 0) + 10;
      const path = document.createElementNS(svgNS, 'path');
      const mx = (xa + xb) / 2;
      path.setAttribute('d', `M ${xa} ${ya} C ${mx} ${ya}, ${mx} ${yb}, ${xb} ${yb}`);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', '#5ad1ff');
      path.setAttribute('stroke-width', String(0.6 + e.confidence * 1.6));
      path.setAttribute('stroke-opacity', String(0.08 + e.confidence * 0.28));
      const title = document.createElementNS(svgNS, 'title');
      title.textContent = `${e.aId} ↔ ${e.bId}｜重叠 ${e.overlapSec.toFixed(0)}s｜NCC ${e.medianChunkNcc.toFixed(2)}｜漂移 ${((e.beta - 1) * 1e6).toFixed(1)}ppm`;
      path.appendChild(title);
      edgeLayer.appendChild(path);
    }
    svg.appendChild(edgeLayer);
    // 节点（片段块）
    for (const id of ids) {
      const p = r.placements[id];
      const row = rowById.get(id);
      const g = row?.cameraGroup ?? id;
      const color = groupColor(g);
      const nx = x(p.startGlobal);
      const nw = Math.max(26, Math.min(150, x(p.endGlobal) - x(p.startGlobal)));
      const ny = y(id) - 12;
      const rect = document.createElementNS(svgNS, 'rect');
      rect.setAttribute('x', String(nx)); rect.setAttribute('y', String(ny)); rect.setAttribute('width', String(nw)); rect.setAttribute('height', '24');
      rect.setAttribute('rx', '6'); rect.setAttribute('fill', color); rect.setAttribute('fill-opacity', '0.85');
      rect.setAttribute('stroke', '#0b1020'); rect.setAttribute('stroke-width', '1.5');
      const title = document.createElementNS(svgNS, 'title');
      title.textContent = `${row?.name ?? id}\n${g}｜主时间线 ${fmtTime(p.startGlobal)}–${fmtTime(p.endGlobal)}｜漂移 ${p.driftPpm.toFixed(1)}ppm`;
      rect.appendChild(title);
      svg.appendChild(rect);
      if (nw >= 64) {
        const txt = document.createElementNS(svgNS, 'text');
        txt.setAttribute('x', String(nx + 6)); txt.setAttribute('y', String(ny + 16)); txt.setAttribute('class', 'node-label');
        txt.textContent = id.length > 12 ? id.slice(0, 11) + '…' : id;
        svg.appendChild(txt);
      }
    }
    return h('div', { class: 'graph-scroll' }, svg);
  }

  const unsub = store.subscribe(() => {
    // 仅在对齐状态/结果变化时重建；进度高频更新也重建进度卡（aligning 视图很轻）
    render();
  });
  render();
  // 挂载后自动开始（每次进入页面且尚无结果时；失败后可点按钮重试）
  const st0 = store.get();
  if (!autoStarted && !st0.result && !st0.aligning && st0.clips.some((c) => c.decodeState === 'ready')) {
    autoStarted = true;
    void start();
  }
  return () => { unsub(); root.replaceChildren(); };
}
