// 成片导出页：选择统一声音来源与编码参数，调用 WebCodecs 导出 WebM
import { store, navigate } from '../store.js';
import { toast, fmtTime } from '../widgets.js';
import { exportProgram, type ExportProgress } from '../../export/exporter.js';
import type { ExportSettings } from '../../types.js';

export function renderExportPage(root: HTMLElement): void {
  const s = store.get();
  if (s.placements.length === 0) {
    root.innerHTML = '<div class="card"><h2>成片导出</h2><p class="muted">尚未完成对齐。</p><button class="btn" id="back">去对齐</button></div>';
    root.querySelector('#back')!.addEventListener('click', () => navigate('align'));
    return;
  }
  const clips = s.clips.filter((c) => s.placements.some((p) => p.clipId === c.id));
  const span = s.globalEnd - s.globalStart;

  root.innerHTML = `
    <div class="card">
      <h2>④ 成片导出</h2>
      <p class="muted">按时间线切换点拼接多机位画面，声音统一使用下面选定的一台机子（WebCodecs VP8 + Opus，封装 WebM）。</p>
      <div class="row" style="align-items:flex-end">
        <label class="field">统一声音来源
          <select id="audio-src">${clips.map((c, i) => `<option value="${c.id}" ${i === 0 ? 'selected' : ''}>${c.fileName}</option>`).join('')}</select>
        </label>
        <label class="field">分辨率
          <select id="resolution">
            <option value="640x360">640×360</option>
            <option value="960x540" selected>960×540</option>
            <option value="1280x720">1280×720</option>
          </select>
        </label>
        <label class="field">帧率<input type="number" id="fps" value="30" min="12" max="60" style="width:80px"></label>
        <label class="field">视频码率 (Mbps)<input type="number" id="vbit" value="2.5" step="0.5" min="0.5" style="width:90px"></label>
        <label class="field">音频码率 (kbps)<input type="number" id="abit" value="96" step="16" min="32" style="width:90px"></label>
      </div>
      <div class="row" style="margin-top:14px">
        <button class="btn" id="export-btn">导出成片</button>
        <span class="muted">时间线长度 ${fmtTime(span)}｜切换点 ${s.cuts.length} 个</span>
      </div>
      <div class="progress" style="margin-top:12px;display:none" id="prog-wrap"><div id="prog-bar" style="width:0%"></div></div>
      <p id="prog-text" class="muted" style="margin-top:8px"></p>
    </div>
    <div class="card" id="result-card" style="display:none">
      <h2>导出结果</h2>
      <div class="row">
        <a id="download-link" class="btn" download="dundong-multicam.webm">下载 WebM</a>
        <span id="result-meta" class="muted"></span>
      </div>
    </div>
  `;

  const btn = root.querySelector('#export-btn') as HTMLButtonElement;
  btn.addEventListener('click', () => void doExport());

  async function doExport(): Promise<void> {
    const [w, h] = (root.querySelector<HTMLSelectElement>('#resolution')!.value).split('x').map(Number);
    const settings: ExportSettings = {
      audioClipId: root.querySelector<HTMLSelectElement>('#audio-src')!.value,
      width: w,
      height: h,
      fps: Number(root.querySelector<HTMLInputElement>('#fps')!.value),
      videoBitrate: Number(root.querySelector<HTMLInputElement>('#vbit')!.value) * 1e6,
      audioBitrate: Number(root.querySelector<HTMLInputElement>('#abit')!.value) * 1e3,
      audioSampleRate: 48000,
    };
    if (s.cuts.length === 0) {
      toast('尚未设置任何切换点，将导出单一机位序列', 'info');
    }
    btn.disabled = true;
    root.querySelector('#prog-wrap')!.removeAttribute('style');
    const progBar = root.querySelector('#prog-bar') as HTMLElement;
    const progText = root.querySelector('#prog-text') as HTMLElement;

    try {
      const blob = await exportProgram({
        clips,
        placements: new Map(s.placements.map((p) => [p.clipId, p])),
        cuts: [...s.cuts].sort((a, b) => a.time - b.time),
        settings,
        blobs: s.blobs,
        onProgress: (p: ExportProgress) => {
          const pct = p.total ? (p.done / p.total) * 100 : 0;
          progBar.style.width = `${pct}%`;
          progText.textContent = `${p.phase === 'encode' ? '编码画面' : '封装'} ${p.done}/${p.total}`;
        },
      });
      const url = URL.createObjectURL(blob);
      const card = root.querySelector('#result-card') as HTMLElement;
      card.style.display = '';
      const link = root.querySelector('#download-link') as HTMLAnchorElement;
      link.href = url;
      root.querySelector('#result-meta')!.textContent = `大小 ${(blob.size / 1e6).toFixed(2)} MB｜${w}×${h} @${settings.fps}fps`;
      progText.textContent = '导出完成';
      toast('成片导出成功');
    } catch (err) {
      toast(`导出失败：${(err as Error).message}`, 'err', 8000);
      progText.textContent = '导出失败';
    } finally {
      btn.disabled = false;
    }
  }
}
