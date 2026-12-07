// The Files sidebar: every open buffer, the current one highlighted. Wording from the mockup,
// agreed 2026-12-07 as the starting text.
import { For, Show } from "solid-js";
import { X } from "lucide-solid";
import type { BufferId, BufferInfo } from "./api";
import { duration } from "./format";

export default function Files(props: {
  buffers: BufferInfo[];
  active: BufferId | null;
  onSelect: (id: BufferId) => void;
  onClose: (id: BufferId) => void;
}) {
  const khz = (rate: number) => `${+(rate / 1000).toFixed(1)} kHz`;
  return (
    <aside class="files">
      <div class="files-head">
        <span>Files</span>
        <Show when={props.buffers.length > 0}>
          <span>{props.buffers.length} open</span>
        </Show>
      </div>
      <div class="files-list">
        <For each={props.buffers}>
          {(b) => (
            <div
              class="file-row"
              classList={{ active: b.buffer === props.active }}
              role="button"
              tabIndex={0}
              onClick={() => props.onSelect(b.buffer)}
              onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && props.onSelect(b.buffer)}
            >
              <div class="file-name">
                <span class="file-title">{b.name}</span>
                <Show when={b.dirty}>
                  <span class="dirty" title="Unsaved changes" />
                </Show>
                <button
                  class="file-close"
                  aria-label={`Close ${b.name}`}
                  title="Close (Ctrl+W)"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onClose(b.buffer);
                  }}
                >
                  <X size={14} />
                </button>
              </div>
              <div class="file-meta">
                {khz(b.sampleRate)} · {b.bitsPerSample}-bit · {b.channels} ch · {duration(b.frames, b.sampleRate)}
                {b.path === null ? " · not saved" : ""}
              </div>
            </div>
          )}
        </For>
      </div>
    </aside>
  );
}
