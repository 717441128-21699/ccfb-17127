// 浏览器一键演示：用与 Node 真值数据集相同的合成引擎，在页面内生成一套精简冬捕多机位素材
// （含冻关机重启段、10 秒短段、强风远机、人群说话声与 1 段无关孤儿），无需外部文件即可走通全流程。
import { SYNTH_SR, CAMERAS, type SegmentSpec } from './dataset-spec';
import { ShotLibrary, buildEventSchedule } from './events';
import { renderOrphanPcm, renderSegmentPcm } from './render';

export interface DemoClipPcm {
  id: string;
  name: string;
  samples: Float32Array;
  sampleRate: number;
  cameraGroup: string;
  cameraLabel: string;
  durationSec: number;
  isOrphan?: boolean;
}

const DEMO_SEGMENTS: SegmentSpec[] = [
  { id: 'demo_c1a', cameraId: 'CAM1', worldStart: 0, worldEnd: 180, driftPpm: 8, note: '主机位' },
  { id: 'demo_c1b', cameraId: 'CAM1', worldStart: 240, worldEnd: 420, driftPpm: -10, note: '冻关机重启续拍' },
  { id: 'demo_c2', cameraId: 'CAM2', worldStart: 30, worldEnd: 240, driftPpm: 12 },
  { id: 'demo_c3', cameraId: 'CAM3', worldStart: 0, worldEnd: 480, driftPpm: 15, note: '远景强风骨干' },
  { id: 'demo_c5a', cameraId: 'CAM5', worldStart: 0, worldEnd: 150, driftPpm: 18 },
  { id: 'demo_c5b', cameraId: 'CAM5', worldStart: 200, worldEnd: 360, driftPpm: -12, note: '人群手持停开' },
  { id: 'demo_short', cameraId: 'CAM7', worldStart: 300, worldEnd: 310, driftPpm: 0, note: '10秒短段' },
];

export async function generateBrowserDemo(onLog?: (m: string) => void): Promise<DemoClipPcm[]> {
  onLog?.('生成共享锣鼓/号子/马嘶事件表…');
  const schedule = buildEventSchedule();
  const lib = new ShotLibrary();
  const out: DemoClipPcm[] = [];
  for (let i = 0; i < DEMO_SEGMENTS.length; i++) {
    const spec = DEMO_SEGMENTS[i];
    const cam = CAMERAS[spec.cameraId];
    onLog?.(`合成 ${spec.id}（${cam.label}）…`);
    // 让出主线程以便日志刷新
    await new Promise((r) => setTimeout(r, 0));
    const samples = renderSegmentPcm(spec, cam, schedule, lib);
    out.push({
      id: spec.id,
      name: `${spec.id}.wav`,
      samples,
      sampleRate: SYNTH_SR,
      cameraGroup: spec.cameraId,
      cameraLabel: cam.label,
      durationSec: samples.length / SYNTH_SR,
    });
  }
  onLog?.('合成无关孤儿素材（办公室）…');
  const orphan = renderOrphanPcm('office', 30, 9001);
  out.push({
    id: 'demo_orphan', name: 'demo_orphan_office.wav', samples: orphan, sampleRate: SYNTH_SR,
    cameraGroup: 'ORPHAN', cameraLabel: '办公室孤儿素材', durationSec: 30, isOrphan: true,
  });
  return out;
}
