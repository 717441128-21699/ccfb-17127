// 页面 4：成片导出（EDL 预览 + 编码设置 + WebCodecs 导出进度/日志 + 结果下载）
import { h, clear, fmtDuration } from '../dom';
import { button, card, badge, progressBar, select, logBox } from '../widgets';
import { store } from '../../app/state';
import { ensureCuts } from '../../app/cuts';
import { exportFilm, buildEdl } from '../../core/export/exporter';

export function mountExport(root: HTMLElement): () => void {
  const host = h('div', {});
  root.append(host);

  function render(): void {
    clear(host);
    const s = store.get();
    if (!s.result) {
      host.append(card('④ 成片导出', h('div', { class: 'muted' }, '请先完成声音对齐与切换点编辑。'), {
        actions: [button('去对齐', () => store.set({ page: 'align' }), { primary: true })],
      }));
      return;
    }
    const cuts = ensureCuts();
    const { segments, t0, t1 } = buildEdl(s.clips, s.result, cuts);
    const totalDur = segments.reduce((a, x) => a + x.outDur, 0);
    const groups = [...new Set(s.clips.map((c) => c.cameraGroup))];
    if (!groups.includes(s.settings.masterAudioGroup) && groups.length) {
      store.set({ settings: { ...s.settings, masterAudioGroup: groups[0] } });
    }
    const masterGroup = store.get().settings.masterAudioGroup;
    const webcodecsOk = typeof window !== 'undefined' && 'VideoEncoder' in window && 'AudioEncoder' in window;

    // 设置控件
    const fpsSel = select([{ value: '24', label: '24 fps' }, { value: '30', label: '30 fps' }, { value: '60', label: '60 fps' }],
      String(s.settings.fps), (v) => store.set({ settings: { ...store.get().settings, fps: parseInt(v, 10) } }));
    const resSel = select([
      { value: '1280x720', label: '1280 × 720' },
      { value: '1920x1080', label: '1920 × 1080' },
      { value: '854x480', label: '854 × 480（快速）' },
    ], `${s.settings.width}x${s.settings.height}`, (v) => {
      const [w, hh] = v.split('x').map(Number);
      store.set({ settings: { ...store.get().settings, width: w, height: hh } });
    });
    const audioGroupSel = select(groups.map((g) => ({ value: g, label: g })), masterGroup,
      (v) => store.set({ settings: { ...store.get().settings, masterAudioGroup: v } }));
    const vBitrate = h('input', { class: 'input', type: 'range', min: '1000000', max: '12000000', step: '500000', value: String(s.settings.videoBitrate),
      oninput: (e: Event) => { store.set({ settings: { ...store.get().settings, videoBitrate: parseInt((e.target as HTMLInputElement).value, 10) } }); vbLabel.textContent = `${(store.get().settings.videoBitrate / 1e6).toFixed(1)} Mbps`; } });
    const vbLabel = h('span', { class: 'mono small' }, `${(s.settings.videoBitrate / 1e6).toFixed(1)} Mbps`);

    const edlCard = card('剪辑决策表 EDL（画面按切换点换机；声音统一用一台机子）',
      h('div', { class: 'table-wrap' },
        h('table', { class: 'data-table compact' },
          h('thead', {}, h('tr', {}, ...['#', '输出时段', '时长', '画面机位', '源片段', '源媒体区间'].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...segments.map((seg, i) => h('tr', {},
            h('td', { class: 'num' }, String(i + 1)),
            h('td', { class: 'mono' }, `${fmt(seg.outStart)}–${fmt(seg.outStart + seg.outDur)}`),
            h('td', { class: 'num' }, `${seg.outDur.toFixed(1)}s`),
            h('td', {}, badge(seg.group, 'info')),
            h('td', { class: 'clip-name-cell', title: seg.row?.name ?? '' }, seg.row?.name ?? '—'),
            h('td', { class: 'mono small' }, `${seg.mediaIn.toFixed(1)}–${seg.mediaOut.toFixed(1)}s`),
          ))),
        )),
      { hint: `节目主时间 ${fmt(t0)}–${fmt(t1)}，成片约 ${fmtDuration(totalDur)}` });

    const settingsCard = card('导出设置（WebCodecs 编码 + MP4 封装）', h('div', { class: 'export-settings' },
      field('帧率', fpsSel),
      field('分辨率', resSel),
      field('视频码率', h('div', { class: 'range-row' }, vBitrate, vbLabel)),
      field('统一声音机位', audioGroupSel),
      h('div', { class: 'muted small' }, '导出时画面按 EDL 在多机位间切换；整条成片的声音只使用所选机位（含其重启分段对齐拼接，缺口静音）。解码/编码均走 WebCodecs，封装用 mp4-muxer。'),
      webcodecsOk ? badge('WebCodecs 可用', 'ok') : badge('当前浏览器无 WebCodecs，请用 Chrome/Edge', 'bad'),
    ));

    const progressWrap = h('div', { id: 'export-progress' });
    const logWrap = h('div', { id: 'export-log' });
    const resultWrap = h('div', { id: 'export-result' });

    const exportBtn = button(s.exporting ? '导出中…' : '🎞️ 开始导出 MP4', async () => {
      if (store.get().exporting) return;
      store.set({ exporting: true, exportProgress: 0, exportLog: [], exportedUrl: null });
      clear(resultWrap);
      const logLines: string[] = [];
      const logEl = logBox(logLines);
      logWrap.replaceChildren(logEl);
      const pb = progressBar(0, '准备…');
      progressWrap.replaceChildren(pb);
      try {
        const blob = await exportFilm(s.clips, s.result!, store.get().cuts, store.get().settings, {
          onLog: (m) => { logLines.push(`[${new Date().toLocaleTimeString()}] ${m}`); const nb = logBox(logLines); logWrap.replaceChildren(nb); },
          onProgress: (f) => { progressWrap.replaceChildren(progressBar(f, `${Math.round(f * 100)}%`)); store.set({ exportProgress: f }); },
        });
        const url = URL.createObjectURL(blob);
        store.set({ exporting: false, exportedUrl: url });
        resultWrap.replaceChildren(h('div', { class: 'export-done' },
          badge('导出完成', 'ok'),
          h('div', { class: 'muted' }, `MP4 大小 ${(blob.size / 1024 / 1024).toFixed(1)} MB`),
          h('video', { class: 'export-video', controls: true, src: url }),
          h('a', { class: 'btn btn-primary', href: url, download: `冬捕多机位宣传片_${Date.now()}.mp4` }, '⬇ 下载成片 MP4'),
        ));
      } catch (e) {
        store.set({ exporting: false });
        logLines.push(`✗ 导出失败：${e instanceof Error ? e.message : String(e)}`);
        logWrap.replaceChildren(logBox(logLines));
        resultWrap.replaceChildren(h('div', { class: 'notice notice-err' }, `导出失败：${e instanceof Error ? e.message : String(e)}`));
      }
    }, { primary: true });
    if (s.exporting) exportBtn.disabled = true;

    const actionCard = card('执行导出', h('div', { class: 'export-action' },
      exportBtn,
      h('div', { class: 'muted small' }, '首次导出会在本地完成解码与编码，素材不会上传；长片请耐心等待日志进度。'),
      progressWrap, logWrap, resultWrap,
    ));

    host.append(h('div', { class: 'page-stack' },
      h('div', { class: 'page-title-row' }, h('h1', {}, '成片导出'), badge('WebCodecs · mp4-muxer', 'info')),
      edlCard, settingsCard, actionCard));
  }

  // 本页采用“挂载一次 + 命令式更新状态区”的方式：导出日志/进度/结果直接写入稳定的
  // 容器，避免 store 高频更新触发整页重建而卸载正在播放的结果视频。设置控件直接写 store，
  // 导出时由 handler 读取最新 settings；离开页面由路由统一卸载。
  render();
  return () => { root.replaceChildren(); };
}

function field(label: string, control: HTMLElement): HTMLElement {
  return h('label', { class: 'setting-field' }, h('span', { class: 'field-label' }, label), control);
}
function fmt(sec: number): string {
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
