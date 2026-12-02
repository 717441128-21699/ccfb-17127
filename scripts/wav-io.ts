// 极简 WAV 读写（16-bit PCM / 32-bit float），供 Node 合成脚本与验证脚本使用

import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function writeWav(path: string, pcm: Float32Array, sampleRate: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const channels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const dataSize = pcm.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  writeFileSync(path, buf);
}

export interface WavData {
  samples: Float32Array;
  sampleRate: number;
}

export function readWav(path: string): WavData {
  const buf = readFileSync(path);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`不是 WAV 文件: ${path}`);
  }
  let offset = 12;
  let audioFormat = 1;
  let channels = 1;
  let sampleRate = 8000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (chunkId === 'fmt ') {
      audioFormat = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bitsPerSample = buf.readUInt16LE(body + 14);
    } else if (chunkId === 'data') {
      dataOffset = body;
      dataSize = chunkSize;
      break;
    }
    offset = body + chunkSize + (chunkSize & 1); // chunk 偶数字节对齐
  }
  if (dataOffset < 0) throw new Error(`WAV 缺少 data 块: ${path}`);
  const frames = Math.floor(dataSize / (channels * (bitsPerSample / 8)));
  const samples = new Float32Array(frames);
  const bytesPerSample = bitsPerSample / 8;
  for (let i = 0; i < frames; i++) {
    let v = 0;
    const chOff = dataOffset + i * channels * bytesPerSample; // 取第一声道
    if (audioFormat === 1 && bitsPerSample === 16) {
      v = buf.readInt16LE(chOff) / 32768;
    } else if (audioFormat === 1 && bitsPerSample === 24) {
      const b0 = buf[chOff], b1 = buf[chOff + 1], b2 = buf[chOff + 2];
      let int24 = (b2 << 16) | (b1 << 8) | b0;
      if (int24 & 0x800000) int24 ^= 0xffffff;
      v = int24 / 8388608;
    } else if (audioFormat === 3 && bitsPerSample === 32) {
      v = buf.readFloatLE(chOff);
    } else if (audioFormat === 1 && bitsPerSample === 8) {
      v = (buf[chOff] - 128) / 128;
    }
    samples[i] = v;
  }
  return { samples, sampleRate };
}
