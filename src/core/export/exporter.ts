// 成片导出：WebCodecs 解码（mp4box 解封装 MP4 -> VideoDecoder/AudioDecoder）
// + Canvas 画面合成（按 EDL 在机位间切换、统一输出分辨率/帧率）
// + WebCodecs 编码（VideoEncoder H.264 / AudioEncoder AAC）
// + mp4-muxer 封装为 MP4。声音全程使用用户选定的“主声音机位”一台机子。
// 对无视频轨的音频/WAV/内置演示素材，画面退化为波形/标签 Canvas 动画，音频走 Web Audio 解码。

import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { createFile, type MP4BoxFile, type MP4Sample } from 'mp4box';
import type { AlignResult } from '../types';
import type { ClipRow, CutPoint, ExportSettings } from '../../app/state';
import { timelineMin, timelineMax } from '../edit/excitement';

export interface ExportHandlers {
  onLog: (msg: string) => void;
  onProgress: (frac: number) => void;
}

interface EdlSegment {
  outStart: number; // 输出时间轴秒
  outDur: number;
  group: string;
  row?: ClipRow;
  mediaIn: number;
  mediaOut: number;
}

const OUT_SR = 48000;

function assertWebCodecs(): void {
  const w = window as unknown as Record<string, unknown>;
  if (!('VideoEncoder' in w) || !('VideoDecoder' in w) || !('AudioEncoder' in w)) {
    throw new Error('当前浏览器不支持 WebCodecs（请使用最新版 Chrome/Edge，并通过 http://127.0.0.1 或 https 访问）');
  }
}

/** 依据切换点构造 EDL：相邻切换点之间为一段，机位取该区间内最近的已生效切换 */
export function buildEdl(rows: ClipRow[], result: AlignResult, cuts: CutPoint[]): { segments: EdlSegment[]; t0: number; t1: number } {
  const t0 = cuts.length ? Math.min(...cuts.map((c) => c.time)) : timelineMin(result);
  const t1 = cuts.length ? Math.max(...cuts.map((c) => c.time)) : timelineMax(result);
  const boundaries = [t0, ...cuts.map((c) => c.time).filter((t) => t > t0 && t < t1).sort((a, b) => a - b), t1];
  const clipById = new Map(rows.map((r) => [r.id, r]));
  const segments: EdlSegment[] = [];
  let outCursor = 0;
  for (let i = 0; i < boundaries.length - 1; i++) {
    const g0 = boundaries[i];
    const g1 = boundaries[i + 1];
    const mid = (g0 + g1) / 2;
    // 该区间生效机位 = 时间 <= mid 的最后一个切换点的机位；否则取第一个切换点机位
    const applicable = [...cuts].filter((c) => c.time <= mid).sort((a, b) => a.time - b.time);
    const group = applicable.length ? applicable[applicable.length - 1].cameraGroup : cuts[0]?.cameraGroup ?? rows[0]?.cameraGroup ?? '';
    const row = findCoveringRow(rows, result, group, mid);
    let mediaIn = 0, mediaOut = g1 - g0;
    if (row) {
      const p = result.placements[row.id];
      if (p) {
        mediaIn = Math.max(0, (g0 - p.origin) / p.rate);
        mediaOut = Math.min(row.durationSec || p.endGlobal - p.origin, (g1 - p.origin) / p.rate);
        if (mediaOut <= mediaIn) { mediaIn = 0; mediaOut = row.durationSec || g1 - g0; }
      }
    }
    const dur = Math.max(0.1, g1 - g0);
    segments.push({ outStart: outCursor, outDur: dur, group, row, mediaIn, mediaOut: Math.max(mediaIn + 0.1, mediaOut) });
    outCursor += dur;
  }
  return { segments, t0, t1 };
}

function findCoveringRow(rows: ClipRow[], result: AlignResult, group: string, globalT: number): ClipRow | undefined {
  const candidates = rows.filter((r) => r.cameraGroup === group && result.placements[r.id]);
  let best: ClipRow | undefined;
  let bestOverlap = -1;
  for (const r of candidates) {
    const p = result.placements[r.id];
    if (globalT >= Math.min(p.startGlobal, p.origin) - 0.05 && globalT <= p.endGlobal + 0.05) {
      return r;
    }
    const ov = Math.min(p.endGlobal, globalT + 1) - Math.max(p.startGlobal, globalT - 1);
    if (ov > bestOverlap) { bestOverlap = ov; best = r; }
  }
  return best ?? candidates[0];
}

// ---------- mp4box 解封装 + WebCodecs 解码 ----------

interface DemuxedTracks {
  video?: { track: unknown; codec: string; description?: ArrayBuffer; samples: MP4Sample[] };
  audio?: { track: unknown; codec: string; sampleRate: number; channels: number; samples: MP4Sample[] };
}

async function demuxMp4(file: File): Promise<{ box: MP4BoxFile; tracks: DemuxedTracks }> {
  const buf = await file.arrayBuffer();
  const box = createFile();
  const tracks: DemuxedTracks = {};
  const ready = new Promise<void>((resolve, reject) => {
    box.onReady = (info) => {
      try {
        const v = info.tracks.find((t) => t.type === 'video');
        const a = info.tracks.find((t) => t.type === 'audio');
        if (v) {
          const entry = (box as unknown as { getTrackById: (id: number) => any }).getTrackById?.(v.id);
          const avcC = entry?.mdia?.minf?.stbl?.stsd?.entries?.[0]?.avcC;
          tracks.video = { track: v, codec: v.codec ?? 'avc1.42E01F', description: avcC ? avcC.slice?.(0) ?? avcC : undefined, samples: [] };
          box.setExtractionOptions(v.id, 'video', { nbSamples: 1 });
        }
        if (a) {
          tracks.audio = {
            track: a, codec: a.codec ?? 'mp4a.40.2',
            sampleRate: a.sample_rate ?? 48000, channels: a.channel_count ?? 1, samples: [],
          };
          box.setExtractionOptions(a.id, 'audio', { nbSamples: 1 });
        }
        box.onSamples = (_id, user, samples) => {
          const t = user === 'video' ? tracks.video : tracks.audio;
          t?.samples.push(...samples);
        };
        box.start();
        resolve();
      } catch (e) { reject(e); }
    };
    box.onError = (e) => reject(new Error(String(e)));
  });
  // mp4box 要求追加的 buffer 带 fileStart
  const ab = buf.slice(0) as ArrayBuffer & { fileStart?: number };
  ab.fileStart = 0;
  box.appendBuffer(ab);
  await ready;
  box.flush();
  // 给 onSamples 回调一点时间排空
  await new Promise((r) => setTimeout(r, 60));
  return { box, tracks };
}

/** 解码 MP4 视频区间并逐帧回调（帧时间为源媒体秒） */
async function decodeVideoRange(
  file: File, inSec: number, outSec: number,
  onFrame: (frame: VideoFrame, mediaSec: number) => void,
  onLog: (m: string) => void,
): Promise<void> {
  const { tracks } = await demuxMp4(file);
  const vt = tracks.video;
  if (!vt) throw new Error(`${file.name} 没有视频轨`);
  const decoder = new VideoDecoder({
    output: (frame) => {
      const sec = frame.timestamp / 1e6;
      if (sec >= inSec - 0.05 && sec <= outSec + 0.05) {
        try { onFrame(frame, sec); } finally { frame.close(); }
      } else { frame.close(); }
    },
    error: (e) => onLog(`VideoDecoder 错误: ${e.message}`),
  });
  const config: VideoDecoderConfig = { codec: vt.codec, codedWidth: 1280, codedHeight: 720 };
  if (vt.description) (config as unknown as { description: ArrayBuffer }).description = vt.description;
  try { await decoder.configure(config); } catch {
    // 用通用 AVC 编码串重试（不携带 description 时部分浏览器可自行解析）
    await decoder.configure({ codec: 'avc1.42E01F', codedWidth: 1280, codedHeight: 720 });
  }
  const timescale = (vt.track as { timescale?: number }).timescale ?? 30000;
  for (const s of vt.samples) {
    const sec = s.cts / timescale;
    if (sec < inSec - 0.5) continue; // 从区间前的关键帧附近开始
    if (sec > outSec + 0.1) break;
    const chunk = new EncodedVideoChunk({
      type: (s.is_sync || s.type === 'key') ? 'key' : 'delta',
      timestamp: Math.round(s.cts / timescale * 1e6),
      duration: Math.round((s.duration / timescale) * 1e6),
      data: s.data,
    });
    decoder.decode(chunk);
    if (decoder.decodeQueueSize > 30) await waitForDecoder(decoder);
  }
  await decoder.flush();
  decoder.close();
}

function waitForDecoder(dec: VideoDecoder): Promise<void> {
  return new Promise((resolve) => {
    const tick = () => (dec.decodeQueueSize <= 4 ? resolve() : setTimeout(tick, 8));
    tick();
  });
}

/** 解码主声音机位的音频为 48k 单声道 PCM（按全局程序区间拼接各分段） */
async function buildMasterAudio(
  rows: ClipRow[], result: AlignResult, masterGroup: string, t0: number, t1: number,
  onLog: (m: string) => void,
): Promise<Float32Array> {
  const out = new Float32Array(Math.ceil((t1 - t0) * OUT_SR));
  const groupRows = rows.filter((r) => r.cameraGroup === masterGroup && result.placements[r.id]);
  let cursorGlobal = t0;
  // 按全局时间扫描，逐段把对应源音频拷进输出
  for (const row of groupRows) {
    const p = result.placements[row.id];
    const gStart = Math.min(p.startGlobal, p.origin);
    const gEnd = p.endGlobal;
    const overlap0 = Math.max(t0, gStart);
    const overlap1 = Math.min(t1, gEnd);
    if (overlap1 <= overlap0) continue;
    const m0 = (overlap0 - p.origin) / p.rate;
    const m1 = (overlap1 - p.origin) / p.rate;
    const pcm = await decodeRowAudio(row, onLog);
    if (!pcm) continue;
    const srcSr = pcm.sampleRate;
    const i0 = Math.max(0, Math.floor(m0 * srcSr));
    const i1 = Math.min(pcm.samples.length, Math.ceil(m1 * srcSr));
    const outPos = Math.floor((overlap0 - t0) * OUT_SR);
    const count = Math.min(out.length - outPos, Math.floor((overlap1 - overlap0) * OUT_SR));
    // 线性重采样到 48k 单声道
    const ratio = srcSr / OUT_SR;
    for (let i = 0; i < count; i++) {
      const sp = i0 + i * ratio;
      const a = Math.floor(sp);
      const frac = sp - a;
      const v0 = pcm.samples[Math.min(a, pcm.samples.length - 1)] ?? 0;
      const v1 = pcm.samples[Math.min(a + 1, pcm.samples.length - 1)] ?? v0;
      out[outPos + i] = v0 + (v1 - v0) * frac;
    }
    cursorGlobal = Math.max(cursorGlobal, overlap1);
  }
  if (cursorGlobal < t1 - 1) onLog(`主声音机位 ${masterGroup} 存在覆盖缺口，缺口处静音`);
  return out;
}

async function decodeRowAudio(row: ClipRow, onLog: (m: string) => void): Promise<{ samples: Float32Array; sampleRate: number } | null> {
  if (!row.file) {
    // 内置演示素材：PCM 已在对齐时 transfer，无法取回；用结果波形无法重建音频 → 静音占位
    onLog(`${row.name} 为内置演示片段，无原始音频文件，音频以静音占位（请用文件夹载入真实素材导出）`);
    return null;
  }
  const isMp4 = /\.mp4|m4a|mov|mkv|webm$/i.test(row.file.name) || row.file.type.includes('mp4');
  if (isMp4) {
    try {
      const { tracks } = await demuxMp4(row.file);
      const at = tracks.audio;
      if (!at) return await decodeAudioViaWebAudio(row.file);
      const chunks: Float32Array[] = [];
      let sr = at.sampleRate;
      const adec = new AudioDecoder({
        output: (data) => {
          sr = data.sampleRate;
          const ch = data.numberOfChannels;
          const len = data.numberOfFrames;
          const mono = new Float32Array(len);
          for (let c = 0; c < ch; c++) {
            const plane = new Float32Array(len);
            data.copyTo(plane, { planeIndex: c, format: 'f32' } as AudioDataCopyToOptions);
            for (let i = 0; i < len; i++) mono[i] += plane[i] / ch;
          }
          chunks.push(mono);
          data.close();
        },
        error: (e) => onLog(`AudioDecoder 错误(${row.name}): ${e.message}`),
      });
      await adec.configure({ codec: at.codec, sampleRate: at.sampleRate, numberOfChannels: at.channels } as AudioDecoderConfig);
      const timescale = (at.track as { timescale?: number }).timescale ?? at.sampleRate;
      for (const s of at.samples) {
        adec.decode(new EncodedAudioChunk({
          type: 'key', timestamp: Math.round((s.cts / timescale) * 1e6),
          duration: Math.round((s.duration / timescale) * 1e6), data: s.data,
        }));
        if (adec.decodeQueueSize > 60) await new Promise((r) => setTimeout(r, 8));
      }
      await adec.flush();
      adec.close();
      const total = chunks.reduce((a, c) => a + c.length, 0);
      const merged = new Float32Array(total);
      let off = 0; for (const c of chunks) { merged.set(c, off); off += c.length; }
      return { samples: merged, sampleRate: sr };
    } catch (e) {
      onLog(`WebCodecs 音频解码失败(${row.name})，回退 Web Audio: ${String(e)}`);
      return await decodeAudioViaWebAudio(row.file);
    }
  }
  return await decodeAudioViaWebAudio(row.file);
}

async function decodeAudioViaWebAudio(file: File): Promise<{ samples: Float32Array; sampleRate: number }> {
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AC();
  try {
    const buf = await ctx.decodeAudioData((await file.arrayBuffer()).slice(0));
    const mono = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < mono.length; i++) mono[i] += ch[i] / buf.numberOfChannels;
    }
    return { samples: mono, sampleRate: buf.sampleRate };
  } finally { void ctx.close().catch(() => undefined); }
}

// ---------- 主导出流程 ----------

export async function exportFilm(
  rows: ClipRow[],
  result: AlignResult,
  cuts: CutPoint[],
  settings: ExportSettings,
  handlers: ExportHandlers,
): Promise<Blob> {
  assertWebCodecs();
  const { onLog, onProgress } = handlers;
  const { segments, t0, t1 } = buildEdl(rows, result, cuts);
  const totalOut = segments.reduce((a, s) => a + s.outDur, 0);
  onLog(`EDL：${segments.length} 个切换段，成片时长 ${totalOut.toFixed(1)}s，输出 ${settings.width}×${settings.height}@${settings.fps}`);

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: settings.width, height: settings.height, frameRate: settings.fps },
    audio: { codec: 'aac', numberOfChannels: 1, sampleRate: OUT_SR },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  // 视频编码器
  const vEnc = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => onLog(`VideoEncoder: ${e.message}`),
  });
  const vConfig: VideoEncoderConfig = {
    codec: 'avc1.4d401f', width: settings.width, height: settings.height,
    bitrate: settings.videoBitrate, framerate: settings.fps,
    avc: { format: 'avc' },
  };
  const supported = await VideoEncoder.isConfigSupported(vConfig).catch(() => ({ supported: false }));
  if (!supported.supported) {
    vConfig.codec = 'avc1.42E01F';
    const s2 = await VideoEncoder.isConfigSupported(vConfig).catch(() => ({ supported: false }));
    if (!s2.supported) throw new Error('H.264 编码配置不受支持');
  }
  await vEnc.configure(vConfig);

  // 音频编码器
  const aEnc = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (e) => onLog(`AudioEncoder: ${e.message}`),
  });
  await aEnc.configure({ codec: 'mp4a.40.2', sampleRate: OUT_SR, numberOfChannels: 1, bitrate: settings.audioBitrate } as AudioEncoderConfig);

  const canvas = document.createElement('canvas');
  canvas.width = settings.width; canvas.height = settings.height;
  const ctx2d = canvas.getContext('2d')!;
  const frameUs = Math.round(1e6 / settings.fps);
  let outFrameIndex = 0;
  let encodedVideoFrames = 0;

  const drawCover = (src: CanvasImageSource, sw: number, sh: number, label: string, groupColor: string) => {
    ctx2d.fillStyle = '#05070d';
    ctx2d.fillRect(0, 0, settings.width, settings.height);
    const scale = Math.max(settings.width / sw, settings.height / sh);
    const dw = sw * scale, dh = sh * scale;
    ctx2d.drawImage(src, (settings.width - dw) / 2, (settings.height - dh) / 2, dw, dh);
    drawOverlay(label, groupColor);
  };
  const drawOverlay = (label: string, color: string) => {
    ctx2d.fillStyle = 'rgba(0,0,0,0.45)';
    ctx2d.fillRect(0, settings.height - 54, settings.width, 54);
    ctx2d.fillStyle = color;
    ctx2d.fillRect(0, settings.height - 54, 6, 54);
    ctx2d.font = '600 22px system-ui, sans-serif';
    ctx2d.fillStyle = '#eaf2ff';
    ctx2d.textBaseline = 'middle';
    ctx2d.fillText(label, 22, settings.height - 27);
  };
  const drawWaveCanvas = (peaks: number[], tSec: number, dur: number, label: string, color: string) => {
    ctx2d.fillStyle = '#0a1020';
    ctx2d.fillRect(0, 0, settings.width, settings.height);
    const cx = settings.width / 2, cy = settings.height / 2;
    ctx2d.strokeStyle = color; ctx2d.lineWidth = 3; ctx2d.beginPath();
    const n = peaks.length;
    const progress = dur > 0 ? (tSec % dur) / dur : 0;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * settings.width;
      const h = 20 + peaks[i] * settings.height * 0.5;
      const played = i / n <= progress;
      ctx2d.strokeStyle = played ? color : 'rgba(255,255,255,0.25)';
      ctx2d.beginPath(); ctx2d.moveTo(x, cy - h / 2); ctx2d.lineTo(x, cy + h / 2); ctx2d.stroke();
    }
    ctx2d.fillStyle = 'rgba(255,255,255,0.92)';
    ctx2d.font = '700 40px system-ui, sans-serif';
    ctx2d.textAlign = 'center';
    ctx2d.fillText('冬捕多机位 · 合成演示画面', cx, cy - settings.height * 0.28);
    ctx2d.textAlign = 'left';
    drawOverlay(label, color);
  };

  // —— 视频段 ——
  for (let si = 0; si < segments.length; si++) {
    const seg = segments[si];
    const row = seg.row;
    const label = `${seg.group}${row ? ' · ' + row.name : ''}`;
    const color = groupColorLocal(seg.group);
    onLog(`[${si + 1}/${segments.length}] ${label} 源媒体 ${seg.mediaIn.toFixed(1)}–${seg.mediaOut.toFixed(1)}s`);
    const segStartOutUs = Math.round(seg.outStart * 1e6);
    let segFrameCount = 0;

    if (row?.file && /\.(mp4|m4v|mov|mkv|webm)$/i.test(row.file.name) && row.kind === 'video') {
      await decodeVideoRange(row.file, seg.mediaIn, seg.mediaOut, (frame) => {
        // frame.timestamp 是源时间；映射到输出时间轴
        const srcSec = frame.timestamp / 1e6;
        const outSec = seg.outStart + (srcSec - seg.mediaIn);
        const outUs = Math.round(outSec * 1e6);
        drawCover(frame, frame.displayWidth || settings.width, frame.displayHeight || settings.height, label, color);
        const vf = new VideoFrame(canvas, { timestamp: outUs, duration: frameUs });
        vEnc.encode(vf); vf.close();
        encodedVideoFrames++; segFrameCount++; outFrameIndex++;
        if (vEnc.encodeQueueSize > 24) { /* 背压在 decode 回调外难以 await；编码队列会自行排队 */ }
      }, onLog);
    } else {
      // 音频/演示来源：用波形 Canvas 生成该段画面（按 fps 出帧）
      const peaks = (row && result.waves?.[row.id]) || new Array(120).fill(0.2);
      const nFrames = Math.max(1, Math.round(seg.outDur * settings.fps));
      for (let f = 0; f < nFrames; f++) {
        const t = f / settings.fps;
        drawWaveCanvas(peaks, t, seg.outDur, label, color);
        const outUs = segStartOutUs + f * frameUs;
        const vf = new VideoFrame(canvas, { timestamp: outUs, duration: frameUs });
        vEnc.encode(vf); vf.close();
        encodedVideoFrames++; segFrameCount++; outFrameIndex++;
      }
    }
    onProgress(0.05 + 0.55 * ((si + 1) / segments.length));
    await new Promise((r) => setTimeout(r, 0));
  }
  onLog(`视频帧编码完成 ${encodedVideoFrames} 帧，flush 编码器…`);
  await vEnc.flush();
  vEnc.close();

  // —— 音频：统一主声音机位 ——
  onLog(`解码主声音机位「${settings.masterAudioGroup}」并编码 AAC…`);
  const pcm = await buildMasterAudio(rows, result, settings.masterAudioGroup, t0, t1, onLog);
  const chunkFrames = 1024;
  let aOutSamples = 0;
  for (let off = 0; off < pcm.length; off += chunkFrames) {
    const n = Math.min(chunkFrames, pcm.length - off);
    const chunk = new Float32Array(n);
    chunk.set(pcm.subarray(off, off + n));
    const ad = new AudioData({
      format: 'f32-planar', sampleRate: OUT_SR, numberOfFrames: n, numberOfChannels: 1,
      timestamp: Math.round((aOutSamples / OUT_SR) * 1e6),
      data: chunk,
    });
    aEnc.encode(ad); ad.close();
    aOutSamples += n;
    if (aEnc.encodeQueueSize > 60) await new Promise((r) => setTimeout(r, 10));
  }
  await aEnc.flush();
  aEnc.close();
  onProgress(0.95);

  muxer.finalize();
  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  onLog(`导出完成：MP4 ${(blob.size / 1024 / 1024).toFixed(1)} MB`);
  onProgress(1);
  return blob;
}

function groupColorLocal(group: string): string {
  let h = 0;
  for (let i = 0; i < group.length; i++) h = (h * 31 + group.charCodeAt(i)) >>> 0;
  const palette = ['#4cc2ff', '#ffd166', '#7be0a4', '#ff8fa3', '#c39bff', '#ffb26b', '#5eead4'];
  return palette[h % palette.length];
}
