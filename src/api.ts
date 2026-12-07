// Typed wrappers over the Tauri commands in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";

export interface FileInfo {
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

/** Min/max pairs, one per column: [min0, max0, min1, max1, ...]. NaN past the end of the file. */
export async function peaks(channel: number, start: number, framesPerColumn: number, columns: number) {
  const buf = await invoke<ArrayBuffer>("peaks", { channel, start, framesPerColumn, columns });
  return new Float32Array(buf);
}

export async function samples(channel: number, start: number, count: number) {
  const buf = await invoke<ArrayBuffer>("samples", { channel, start, count });
  return new Float32Array(buf);
}

export const play = (from: number, end: number | null) => invoke<void>("play", { from, end });
export const halt = () => invoke<void>("halt");
export const transport = () => invoke<Transport>("transport");
