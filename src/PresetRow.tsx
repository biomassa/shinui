// The preset row shared by the editor's process panel and the node window (decided 2026-12-09):
// "Preset: Default" with Factory / Yours groups, Save, and for one of yours Rename and Delete.
// Saving over a name of yours asks "Replace “<name>”?" Replace / Cancel.
import { createSignal } from "solid-js";
import { Show } from "./Show";
import { ask } from "./dialog";
import ChoiceField from "./ChoiceField";

export interface PresetChoices {
  factory: { option: number; name: string }[];
  yours: string[];
}

/** The dropdown's options: "default", "f:<option>", "u:<name>". */
export function presetOptions(c: PresetChoices) {
  return [
    { value: "default", label: "Preset: Default" },
    ...c.factory.map((f) => ({ value: `f:${f.option}`, label: f.name, group: "Factory" })),
    ...c.yours.map((n) => ({ value: `u:${n}`, label: n, group: "Yours" })),
  ];
}

export default function PresetRow(props: {
  choices: PresetChoices;
  value: string | null;
  onChoose: (value: string) => void;
  onSave: (name: string) => Promise<void>;
  onRename: (from: string, to: string) => Promise<void>;
  onDelete: (name: string) => Promise<void>;
}) {
  // What the name field is for: a new preset, or renaming one of yours.
  const [naming, setNaming] = createSignal<{ mode: "save" } | { mode: "rename"; from: string } | null>(null);
  const [name, setName] = createSignal("");
  const mine = () => (props.value?.startsWith("u:") ? props.value.slice(2) : null);

  async function commit() {
    const n = name().trim();
    const what = naming();
    if (!n || !what) return;
    if (what.mode === "save") {
      if (props.choices.yours.includes(n) && !(await ask(`Replace “${n}”?`, { title: "Replace preset?", kind: "warning", okLabel: "Replace", cancelLabel: "Cancel" }))) return;
      await props.onSave(n);
    } else if (n !== what.from) {
      if (props.choices.yours.includes(n) && !(await ask(`Replace “${n}”?`, { title: "Replace preset?", kind: "warning", okLabel: "Replace", cancelLabel: "Cancel" }))) return;
      if (props.choices.yours.includes(n)) await props.onDelete(n);
      await props.onRename(what.from, n);
    }
    setNaming(null);
    setName("");
  }

  return (
    <>
      <div class="panel-row">
        <ChoiceField class="grow" label="Preset" options={presetOptions(props.choices)} value={props.value ?? "default"} onChange={props.onChoose} />
        <button class="btn" onClick={() => { setName(""); setNaming({ mode: "save" }); }}>
          Save
        </button>
        <Show when={mine()}>
          <button class="btn" onClick={() => { setName(mine()!); setNaming({ mode: "rename", from: mine()! }); }}>
            Rename
          </button>
          <button class="btn" onClick={() => void props.onDelete(mine()!)}>
            Delete
          </button>
        </Show>
      </div>
      <Show when={naming()}>
        <div class="panel-row">
          <input
            class="prm-text"
            type="text"
            aria-label="Preset name"
            placeholder="Preset name"
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") void commit();
              if (e.key === "Escape") setNaming(null);
            }}
            ref={(el) => setTimeout(() => { el.focus(); el.select(); })}
          />
          <button class="btn" onClick={() => void commit()}>
            {naming()?.mode === "rename" ? "Rename" : "Save"}
          </button>
          <button class="btn" onClick={() => setNaming(null)}>
            Cancel
          </button>
        </div>
      </Show>
    </>
  );
}
