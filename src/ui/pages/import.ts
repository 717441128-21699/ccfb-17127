// 素材导入页：拖拽/选择文件 -> Web Audio 解码 -> 重采样/特征提取 -> 入 store
import { store, navigate } from '../store.js';
import { toast, fmtDuration, newClipId } from '../widgets.js';
import { decodeAudioData, buildDecodedAudio, attachDecoded } from '../../audio/decode.js';
import { registerFeatures } from '../../audio/energy.js';
import type { ClipMeta } from '../../types.js';

export function renderImportPage(root: HTMLElement): void {
  root.innerHTML = `
    <div class="card">
      <h2>① 素材导入</h2>
      <p class="muted">选择各台手机拍摄的视频/音频（支持 WebM、MP4、MOV、WAV 等浏览器可解码格式）。
      程序会用 Web Audio 解码音轨、重采样到 8kHz 并提取频谱特征，视频帧在导出阶段再解码。</p>
      <div id="dropzone" class="dropzone">
        拖拽文件到此处，或 <strong>点击选择</strong>
        <input id="file-input" type="file" accept="video/*,audio/*" multiple hidden />
      </div>
      <div class="row" style="margin-top:14px">
        <button class="btn ghost" id="go-synth">没有素材？打开合成与验证页生成带真值的多机位数据</button>
      </div>
    </div>
    <div class="card">
      <h2>已导入素材（<span id="clip-count">0</span>）</h2>
      <div class="scroll-x">
        <table>
          <thead><tr><th>名称</th><th>时长</th><th>采样率</th><th>视频</th><th>大小</th><th>状态</th><th>操作</th></tr></thead>
          <tbody id="clip-rows"></tbody>
        </table>
      </div>
      <div class="row" style="margin-top:14px">
        <button class="btn" id="go-align" disabled>进入声音对齐 →</button>
      </div>
    </div>
  `;

  const dz = root.querySelector('#dropzone') as HTMLDivElement;
  const input = root.querySelector('#file-input') as HTMLInputElement;
  dz.addEventListener('click', () => input.click());
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('drag');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('drag');
    if (e.dataTransfer?.files.length) void ingestFiles([...e.dataTransfer.files]);
  });
  input.addEventListener('change', () => {
    if (input.files?.length) void ingestFiles([...input.files]);
    input.value = '';
  });
  root.querySelector('#go-synth')!.addEventListener('click', () => navigate('synth'));
  root.querySelector('#go-align')!.addEventListener('click', () => navigate('align'));

  async function ingestFiles(files: File[]): Promise<void> {
    for (const file of files) {
      const id = newClipId();
      const meta: ClipMeta = {
        id,
        fileName: file.name,
        duration: 0,
        sampleRate: 0,
        hasVideo: file.type.startsWith('video/'),
        size: file.size,
        status: 'decoding',
        statusText: '解码中…',
      };
      store.update((d) => {
        d.clips.push(meta);
        d.blobs.set(id, file);
      });
      try {
        const buffer = await decodeAudioData(file);
        const decoded = buildDecodedAudio(buffer);
        registerFeatures(id, decoded.features);
        store.update((d) => {
          const idx = d.clips.findIndex((c) => c.id === id);
          if (idx >= 0) d.clips[idx] = attachDecoded(d.clips[idx], decoded);
        });
      } catch (err) {
        toast(`素材 ${file.name} 解码失败：${(err as Error).message}`, 'err', 6000);
        store.update((d) => {
          const idx = d.clips.findIndex((c) => c.id === id);
          if (idx >= 0) d.clips[idx] = { ...d.clips[idx], status: 'error', statusText: '解码失败' };
        });
      }
    }
    renderRows();
  }

  function renderRows(): void {
    const s = store.get();
    root.querySelector('#clip-count')!.textContent = String(s.clips.length);
    const tbody = root.querySelector('#clip-rows') as HTMLElement;
    tbody.innerHTML = '';
    for (const clip of s.clips) {
      const tr = document.createElement('tr');
      const statusBadge =
        clip.status === 'ready'
          ? '<span class="badge ok">就绪</span>'
          : clip.status === 'error'
            ? '<span class="badge err">失败</span>'
            : `<span class="badge info">${clip.statusText ?? clip.status}</span>`;
      tr.innerHTML = `
        <td>${clip.fileName}</td>
        <td class="mono">${clip.duration ? fmtDuration(clip.duration) : '—'}</td>
        <td class="mono">${clip.sampleRate || '—'}</td>
        <td>${clip.hasVideo ? '有' : '仅音频'}</td>
        <td class="muted">${(clip.size / 1e6).toFixed(1)} MB</td>
        <td>${statusBadge}</td>
        <td><button class="btn small danger" data-id="${clip.id}">移除</button></td>`;
      tr.querySelector('button')!.addEventListener('click', () => {
        store.update((d) => {
          d.clips = d.clips.filter((c) => c.id !== clip.id);
          d.blobs.delete(clip.id);
        });
        renderRows();
      });
      tbody.appendChild(tr);
    }
    const readyCount = s.clips.filter((c) => c.status === 'ready').length;
    (root.querySelector('#go-align') as HTMLButtonElement).disabled = readyCount < 2;
  }
  renderRows();
}
