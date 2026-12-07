// Typed wrappers over the Tauri commands in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** A buffer's session-wide ID (`BufferId` in shinui-core). Never reused after a close. */
export type BufferId = number;

export interface BufferInfo {
  buffer: BufferId;
  name: string;
  /** The file it came from or was saved to; null for a result not saved yet. */
  path: string | null;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  frames: number;
  peaks: number[];
  dirty: boolean;
  generation: number;
  canUndo: boolean;
  canRedo: boolean;
  playbackAvailable: boolean;
}

export interface Transport {
  playing: boolean;
  position: number;
}

export type EngineEvent =
  | { kind: "bufferOpened"; buffer: BufferId }
  | { kind: "bufferChanged"; buffer: BufferId; generation: number };

export const openFile = (path: string) => invoke<BufferInfo>("open_file", { path });
export const listBuffers = () => invoke<BufferInfo[]>("list_buffers");
export const bufferInfo = (buffer: BufferId) => invoke<BufferInfo>("buffer_info", { buffer });
export const closeBuffer = (buffer: BufferId) => invoke<void>("close_buffer", { buffer });
export const undo = (buffer: BufferId) => invoke<BufferInfo>("undo", { buffer });
export const redo = (buffer: BufferId) => invoke<BufferInfo>("redo", { buffer });
export const setSelection = (buffer: BufferId, cursor: number, start: number | null, end: number | null) =>
  invoke<void>("set_selection", { buffer, cursor, start, end });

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

export const onEngineEvent = (handler: (e: EngineEvent) => void): Promise<UnlistenFn> =>
  listen<EngineEvent>("engine", (ev) => handler(ev.payload));
