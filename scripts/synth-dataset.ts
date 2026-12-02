/**
 * 合成带真值的冬捕多机位素材数据集。
 * 产出 dataset/winter-fishing/
 *   clips/seg_XX.wav (+ .mp4，加 --mp4 时用 ffmpeg 生成波形画面视频)
 *   clips/orphan_*.wav
 *   ground-truth.json   —— 每段的机位、远近、风声、世界时间窗、漂移速率
 * 用法: tsx scripts/synth-dataset.ts [--no-mp4] [--out dataset/winter-fishing]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  CAMERAS,
  EVENT_DURATION_SEC,
  ORPHANS,
  SEGMENTS,
  SYNTH_SR,
  buildGroundTruth,
} from '../src/core/synth/dataset-spec';
import { ShotLibrary, buildEventSchedule } from '../src/core/synth/events';
import { renderOrphanPcm, renderSegmentPcm } from '../src/core/synth/render';
import { writeWav } from './wav-io';

const args = process.argv.slice(2);
const noMp4 = args.includes('--no-mp4');
const outArgIdx = args.indexOf('--out');
const OUT_DIR = resolve(outArgIdx >= 0 ? args[outArgIdx + 1] : 'dataset/winter-fishing');
const CLIPS_DIR = join(OUT_DIR, 'clips');

function log(msg: string) { console.log(`[synth] ${msg}`); }

function encodeMp4(wavPath: string, mp4Path: string, label: string): boolean {
  // showwaves 把声音波形画成画面（视觉热闹度与声音事件同源），叠加机位标签与时间码。
  // 两条滤镜链用 ';' 分隔：链1 asplit 分音频；链2 内各滤镜用 ',' 串联
  // （[aw]showwaves -> drawtext -> drawtext -> format -> [v]），并显式 map [v]/[aout]。
  const videoChain = [
    `[aw]showwaves=s=480x270:mode=cline:rate=15:colors=0x7fd4ff|0xffd27f`,
    `drawtext=fontfile='C\\:/Windows/Fonts/consola.ttf':text='${label}':fontcolor=white:fontsize=22:x=12:y=10:box=1:boxcolor=black@0.45:boxborderw=6`,
    `drawtext=text='%{pts\\:hms}':fontcolor=0xbfe9ff:fontsize=18:x=12:y=238:box=1:boxcolor=black@0.4:boxborderw=5`,
    'format=yuv420p[v]',
  ].join(',');
  const filter = `[0:a]asplit=2[aout][aw];${videoChain}`;
  const res = spawnSync(
    'ffmpeg',
    ['-y', '-i', wavPath, '-filter_complex', filter, '-map', '[v]', '-map', '[aout]',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '34', '-r', '15',
      '-c:a', 'aac', '-b:a', '64k', '-ar', String(SYNTH_SR), '-movflags', '+faststart', mp4Path],
    { encoding: 'utf8', maxBuffer: 1 << 20, timeout: 600_000 },
  );
  if (res.status !== 0) {
    log(`ffmpeg 失败 ${label}: ${(res.stderr || '').split('\n').slice(-6).join(' | ')}`);
    return false;
  }
  return true;
}

async function runPool<T>(items: T[], concurrency: number, worker: (item: T, i: number) => Promise<void> | void): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

async function main(): Promise<void> {
  mkdirSync(CLIPS_DIR, { recursive: true });
  log(`输出目录 ${OUT_DIR}`);

  const t0 = Date.now();
  const schedule = buildEventSchedule();
  log(`共享事件表 ${schedule.length} 个事件（锣鼓/大锣/号子/马嘶/欢呼/吱呀）`);
  const lib = new ShotLibrary();

  const truth = buildGroundTruth();
  const mp4Jobs: { wav: string; mp4: string; label: string; id: string }[] = [];

  // 20 段网络素材
  for (let i = 0; i < SEGMENTS.length; i++) {
    const spec = SEGMENTS[i];
    const cam = CAMERAS[spec.cameraId];
    const tS = Date.now();
    const pcm = renderSegmentPcm(spec, cam, schedule, lib);
    const wavPath = join(CLIPS_DIR, `${spec.id}.wav`);
    writeWav(wavPath, pcm, SYNTH_SR);
    const mp4Path = join(CLIPS_DIR, `${spec.id}.mp4`);
    mp4Jobs.push({ wav: wavPath, mp4: mp4Path, label: `${spec.cameraId} ${spec.id.toUpperCase()}` });
    log(`${spec.id} ${cam.cameraId} ${cam.label} 窗[${spec.worldStart}-${spec.worldEnd}]s drift=${spec.driftPpm}ppm ` +
      `${(pcm.length / SYNTH_SR).toFixed(1)}s ${(Date.now() - tS) / 1000 | 0}s`);
  }

  // 2 段孤儿
  const orphanTruth: GroundTruthOrphan[] = [];
  for (const o of ORPHANS) {
    const pcm = renderOrphanPcm(o.kind, o.durationSec, o.seed);
    const wavPath = join(CLIPS_DIR, o.file);
    writeWav(wavPath, pcm, SYNTH_SR);
    mp4Jobs.push({ wav: wavPath, mp4: join(CLIPS_DIR, o.file.replace('.wav', '.mp4')), label: o.id.toUpperCase() });
    orphanTruth.push({ id: o.id, file: o.file, kind: o.kind, durationSec: o.durationSec });
    log(`${o.id} 孤儿素材 ${o.durationSec}s（${o.kind}）`);
  }

  const gt = {
    title: '北方湖区冬捕节多机位合成真值素材',
    frameRate: 30,
    eventDurationSec: EVENT_DURATION_SEC,
    featureSr: SYNTH_SR,
    generatedAt: new Date(0).toISOString(), // 确定性，不写真实时间
    segments: truth,
    orphans: orphanTruth,
    cameras: Object.values(CAMERAS),
  };
  writeFileSync(join(OUT_DIR, 'ground-truth.json'), JSON.stringify(gt, null, 2), 'utf8');
  log(`ground-truth.json 已写入；音频合成耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  if (!noMp4) {
    if (!existsSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'Fonts', 'consola.ttf'))) {
      // 字体存在性仅提示
    }
    log(`开始 ffmpeg 编码 MP4（${mp4Jobs.length} 个，并发 3）…`);
    let ok = 0, fail = 0;
    await runPool(mp4Jobs, 3, (job) => {
      const success = encodeMp4(job.wav, job.mp4, job.label);
      if (success) { ok++; log(`MP4 完成 ${job.id} (${ok}/${mp4Jobs.length})`); }
      else fail++;
    });
    log(`MP4 编码结束：成功 ${ok}，失败 ${fail}`);
  } else {
    log('跳过 MP4 编码（--no-mp4）。需要视频可运行: npm run synth -- --mp4');
  }

  // 清理可能的旧目录提示
  if (readdirSync(CLIPS_DIR).length === 0) rmSync(CLIPS_DIR, { recursive: true, force: true });
  log(`全部完成，总耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

interface GroundTruthOrphan { id: string; file: string; kind: string; durationSec: number }

main().catch((e) => { console.error(e); process.exit(1); });
