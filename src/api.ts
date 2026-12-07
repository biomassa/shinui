// Typed wrappers over the Tauri commands in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";

/** A buffer's session-wide ID (`BufferId` in shinui-core). Never reused after a close. */
export type BufferId = number;

export interface FileInfo {
  buffer: BufferId;
  name: string;
  path: string;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  frames: number;
  peaks: number[];
  playbackAvailable: boolean;
}

export interface Transport {
  playing: boolean;
  position: number;
}

export const openFile = (path: string) => invoke<FileInfo>("open_file", { path });
export const closeBuffer = (buffer: BufferId) => invoke<void>("close_buffer", { buffer });

/** Min/max pairs, one per column: [min0, max0, min1, max1, ...]. NaN past the end of the file. */
export async function peaks(buffer: BufferId, channel: number, start: number, framesPerColumn: number, columns: number) {
  const buf = await invoke<ArrayBuffer>("peaks", { buffer, channel, start, framesPerColumn, columns });
  return new Float32Array(buf);
}

export async function samples(buffer: BufferId, channel: number, start: number, count: number) {
  const buf = await invoke<ArrayBuffer>("samples", { buffer, channel, start, count });
  return new Float32Array(buf);
}

export const play = (buffer: BufferId, from: number, end: number | null) => invoke<void>("play", { buffer, from, end });
export const halt = (buffer: BufferId) => invoke<void>("halt", { buffer });
export const transport = (buffer: BufferId) => invoke<Transport>("transport", { buffer });
