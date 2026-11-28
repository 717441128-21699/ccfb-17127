// 全局应用状态（轻量发布订阅 store）
import type { ClipMeta, CutPoint, PairEdgeView, PlacementView } from '../types.js';

export type PageId = 'import' | 'align' | 'timeline' | 'export' | 'synth';

export interface AppState {
  page: PageId;
  clips: ClipMeta[];
  /** 原始文件 Blob（合成或导入），按 clipId 索引 */
  blobs: Map<string, Blob>;
  edges: PairEdgeView[];
  placements: PlacementView[];
  isolated: string[];
  globalStart: number;
  globalEnd: number;
  cuts: CutPoint[];
  aligning: boolean;
  alignProgress: { done: number; total: number };
  /** 合成参数留存（验证页用） */
  lastSynth?: { generatedAt: string };
}

type Listener = (state: AppState) => void;

const initialState: AppState = {
  page: 'import',
  clips: [],
  blobs: new Map(),
  edges: [],
  placements: [],
  isolated: [],
  globalStart: 0,
  globalEnd: 0,
  cuts: [],
  aligning: false,
  alignProgress: { done: 0, total: 0 },
};

class Store {
  private state: AppState = initialState;
  private listeners = new Set<Listener>();

  get(): AppState {
    return this.state;
  }

  set(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  /** 以更新函数方式修改嵌套结构（clips 等），自动浅拷贝触发更新 */
  update(fn: (draft: AppState) => void): void {
    const draft: AppState = {
      ...this.state,
      clips: [...this.state.clips],
      edges: [...this.state.edges],
      placements: [...this.state.placements],
      isolated: [...this.state.isolated],
      cuts: [...this.state.cuts],
      blobs: this.state.blobs,
      alignProgress: { ...this.state.alignProgress },
    };
    fn(draft);
    this.state = draft;
    this.emit();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn(this.state);
  }
}

export const store = new Store();

export function navigate(page: PageId): void {
  location.hash = `#/${page}`;
}

export function currentPageFromHash(): PageId {
  const h = location.hash.replace(/^#\/?/, '') as PageId;
  const valid: PageId[] = ['import', 'align', 'timeline', 'export', 'synth'];
  return valid.includes(h) ? h : 'import';
}
