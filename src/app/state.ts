// 全局会话状态（极简发布订阅 store）
import type { AlignProgress, AlignResult, GroundTruth } from '../core/types';

export interface ClipRow {
  id: string;
  name: string;
  /** 原始文件（导出/预览用；合成演示素材无 File） */
  file?: File;
  objectUrl?: string;
  /** 8kHz 单声道特征 PCM（对齐后会 transfer 给 Worker 而失效） */
  pcm?: Float32Array;
  sampleRate: number;
  durationSec: number;
  /** 用户/真值指派的机位组 id（对应 cameraGroup） */
  cameraGroup: string;
  cameraLabel: string;
  kind: 'video' | 'audio' | 'demo';
  width?: number;
  height?: number;
  thumbUrl?: string;
  decodeState: 'pending' | 'decoding' | 'ready' | 'error';
  error?: string;
  /** 关联合成真值段 id */
  truthId?: string;
  /** 设备自动聚类建议组 */
  suggestedGroup?: string;
}

export interface CutPoint {
  id: string;
  /** 主时间轴秒 */
  time: number;
  /** 该切换点之后采用的机位组 */
  cameraGroup: string;
  /** 建议来源片段 */
  clipId?: string;
  score: number;
  auto: boolean;
}

export interface ExportSettings {
  fps: number;
  width: number;
  height: number;
  videoBitrate: number;
  audioBitrate: number;
  /** 统一声音机位组（成片全程使用该机位声音） */
  masterAudioGroup: string;
}

export interface SessionState {
  clips: ClipRow[];
  result: AlignResult | null;
  aligning: boolean;
  progress: AlignProgress | null;
  cuts: CutPoint[];
  selectedCutId: string | null;
  settings: ExportSettings;
  exportedUrl: string | null;
  exporting: boolean;
  exportProgress: number;
  exportLog: string[];
  truth: GroundTruth | null;
  page: 'import' | 'align' | 'timeline' | 'export';
  /** 导入页提示 */
  notice: string | null;
}

type Listener = (s: SessionState) => void;

const initial: SessionState = {
  clips: [],
  result: null,
  aligning: false,
  progress: null,
  cuts: [],
  selectedCutId: null,
  settings: {
    fps: 30,
    width: 1280,
    height: 720,
    videoBitrate: 4_000_000,
    audioBitrate: 128_000,
    masterAudioGroup: 'CAM1',
  },
  exportedUrl: null,
  exporting: false,
  exportProgress: 0,
  exportLog: [],
  truth: null,
  page: 'import',
  notice: null,
};

class Store {
  private state: SessionState = initial;
  private listeners = new Set<Listener>();
  get(): SessionState { return this.state; }
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }
  set(patch: Partial<SessionState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l(this.state));
  }
  updateClip(id: string, patch: Partial<ClipRow>): void {
    this.set({ clips: this.state.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  }
}

export const store = new Store();

let idSeq = 0;
export function uid(prefix = 'id'): string {
  idSeq += 1;
  return `${prefix}_${Date.now().toString(36)}_${idSeq}`;
}
