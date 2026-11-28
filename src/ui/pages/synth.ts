// 合成与验证页：按机位远近/风噪生成带真值的多机位 WebM，并可一键导入走完整对齐流程
import { store, navigate } from '../store.js';
import { toast, fmtDuration, newClipId } from '../widgets.js';
import { synthesizeMulticam } from '../../synth/synthesizer.js';
import { decodeAudioData, buildDecodedAudio, attachDecoded } from '../../audio/decode.js';
import { registerFeatures } from '../../audio/energy.js';
import type { ClipMeta } from '../../types.js';

export function renderSynthPage(root: HTMLElement): void {
  root.innerHTML = `
    <div class="card">
      <h2>⑤ 合成与验证</h2>
      <p class="muted">没有真实素材时，按几种<strong>机位远近</strong>（距离增益）与<strong>风噪大小</strong>合成带真值的多机位冬捕素材：
      共享锣鼓/号子/马嘶/人群事件流，叠加各机独立风噪与身边说话声、手机时钟漂移，可选冻关机重启段与无关素材。
      每个 WebM 都带真值，可在对齐页核对亚帧级精度。</p>
      <div class="row" style="align-items:flex-end">
        <label class="field">事件流时长 (秒)<input type="number" id="duration" value="900" min="120" max="3600" style="width:100px"></label>
        <label class="field">机位数<input type="number" id="phones" value="5" min="2" max="8" style="width:80px"></label>
        <label class="field">随机种子<input type="number" id="seed" value="20261129" style="width:110px"></label>
        <label class="field"><input type="checkbox" id="restart" checked> 含冻关机重启段</label>
        <label class="field"><input type="checkbox" id="unrelated" checked> 含无关素材</label>
      </div>
      <div class="row" style="margin-top:14px">
        <button class="btn" id="gen">生成并导入素材</button>
        <span id="synth-status" class="muted"></span>
      </div>
      <div class="progress" style="margin-top:12px;display:none" id="prog-wrap"><div id="prog-bar" style="width:0%"></div></div>
    </div>
    <div class="card">
      <h3>合成参数说明（远近 × 风噪）</h3>
      <div class="scroll-x">
        <table>
          <thead><tr><th>机位</th><th>距离增益</th><th>风噪强度</th><th>含义</th></tr></thead>
          <tbody>
            <tr><td>机位 1</td><td class="mono">1.00</td><td class="mono">0.05</td><td>近景主机位，事件响亮、风噪小</td></tr>
            <tr><td>机位 2</td><td class="mono">0.65</td><td class="mono">0.12</td><td>中景，增益与风噪中等</td></tr>
            <tr><td>机位 3</td><td class="mono">0.40</td><td class="mono">0.22</td><td>远景，事件弱、风噪大（最难对齐）</td></tr>
            <tr><td>机位 4/5</td><td class="mono">0.85/0.50</td><td class="mono">0.08/0.16</td><td>补充视角，覆盖不同远近组合</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  `;

  const btn = root.querySelector('#gen') as HTMLButtonElement;
  btn.addEventListener('click', () => void generate());

  async function generate(): Promise<void> {
    const duration = Number((root.querySelector('#duration') as HTMLInputElement).value);
    const phoneCount = Number((root.querySelector('#phones') as HTMLInputElement).value);
    const seed = Number((root.querySelector('#seed') as HTMLInputElement).value);
    const includeRestart = (root.querySelector('#restart') as HTMLInputElement).checked;
    const includeUnrelated = (root.querySelector('#unrelated') as HTMLInputElement).checked;
    const status = root.querySelector('#synth-status') as HTMLElement;
    const progWrap = root.querySelector('#prog-wrap') as HTMLElement;
    progWrap.removeAttribute('style');
    btn.disabled = true;

    try {
      const result = await synthesizeMulticam({
        durationSeconds: duration,
        phoneCount,
        includeRestart,
        includeUnrelated,
        windSeed: seed,
        onProgress: (msg) => {
          status.textContent = msg;
        },
      });
      status.textContent = `生成 ${result.phones.length} 段，开始解码导入…`;
      // 逐段解码并导入，附真值
      for (let i = 0; i < result.phones.length; i++) {
        const item = result.phones[i];
        const file = new File([item.blob], `${item.spec.name}.webm`, { type: 'video/webm' });
        const id = newClipId();
        const meta: ClipMeta = {
          id,
          fileName: item.spec.name,
          duration: 0,
          sampleRate: 0,
          hasVideo: true,
          size: file.size,
          status: 'decoding',
          statusText: '解码中…',
          groundTruth: item.groundTruth,
        };
        store.update((d) => {
          d.clips.push(meta);
          d.blobs.set(id, file);
        });
        const buffer = await decodeAudioData(file);
        const decoded = buildDecodedAudio(buffer);
        registerFeatures(id, decoded.features);
        store.update((d) => {
          const idx = d.clips.findIndex((c) => c.id === id);
          if (idx >= 0) d.clips[idx] = attachDecoded(d.clips[idx], decoded);
        });
        (root.querySelector('#prog-bar') as HTMLElement).style.width = `${((i + 1) / result.phones.length) * 100}%`;
      }
      const totalMin = result.phones.reduce((s, p) => s + (p.groundTruth.globalEnd - p.groundTruth.globalStart), 0) / 60;
      toast(`已导入 ${result.phones.length} 段合成素材（合计约 ${totalMin.toFixed(1)} 分钟，含真值）`);
      status.textContent = '完成，可前往对齐页验证';
      setTimeout(() => navigate('align'), 600);
    } catch (err) {
      toast(`合成失败：${(err as Error).message}`, 'err', 8000);
      status.textContent = '合成失败（浏览器需支持 WebCodecs）';
    } finally {
      btn.disabled = false;
    }
  }
  void fmtDuration;
}
