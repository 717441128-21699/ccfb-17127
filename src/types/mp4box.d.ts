declare module 'mp4box' {
  // mp4box 0.5.x 未随包提供类型，这里按实际使用的 API 给出宽松类型
  export interface MP4Sample {
    track_id: number;
    timescale: number;
    type: 'key' | 'sync' | 'delta' | number;
    is_sync: boolean;
    is_rap?: boolean;
    dts: number;
    cts: number;
    duration: number;
    size: number;
    data: ArrayBuffer;
    offset?: number;
    description?: unknown;
  }
  export interface MP4TrackInfo {
    id: number;
    type: 'video' | 'audio' | string;
    codec?: string;
    language?: string;
    timescale: number;
    duration: number;
    nb_samples: number;
    width?: number;
    height?: number;
    sample_rate?: number;
    channel_count?: number;
    [k: string]: unknown;
  }
  export interface MP4Info {
    duration: number;
    timescale: number;
    tracks: MP4TrackInfo[];
    [k: string]: unknown;
  }
  export interface MP4BoxFile {
    onReady?: (info: MP4Info) => void;
    onSamples?: (trackId: number, user: unknown, samples: MP4Sample[]) => void;
    onError?: (e: unknown) => void;
    appendBuffer(data: ArrayBuffer | Uint8Array): number;
    start(): void;
    flush(): void;
    stop(): void;
    seek(timeSec: number, useRap?: boolean): unknown;
    setExtractionOptions(trackId: number, user?: unknown, options?: { nbSamples?: number }): void;
    unsetExtractionOptions(trackId: number): void;
    getTrackById?(id: number): MP4TrackInfo | undefined;
  }
  export function createFile(): MP4BoxFile;
  const MP4Box: { createFile: () => MP4BoxFile };
  export default MP4Box;
}

declare module '*.wav' {
  const url: string;
  export default url;
}
