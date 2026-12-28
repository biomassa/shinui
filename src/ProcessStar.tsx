// The star of a process in both windows' lists (decided 2026-12-28): shown while the row is
// pointed at, filled when the process is a favourite.
import { Star } from "lucide-solid";
import { isFavourite, setFavourite } from "./processes";

export default function ProcessStar(props: { key: string }) {
  const on = () => isFavourite(props.key);
  const label = () => (on() ? "Remove from favourites" : "Add to favourites");
  return (
    <button
      class="proc-star"
      classList={{ on: on() }}
      aria-label={label()}
      title={label()}
      aria-pressed={on()}
      onClick={(e) => {
        e.stopPropagation();
        void setFavourite(props.key, !on());
      }}
    >
      <Star size={13} fill={on() ? "currentColor" : "none"} />
    </button>
  );
}

/** "By category" and "By engine", above both windows' lists. */
export function ViewSwitch(props: { byEngine: boolean; onChange: (byEngine: boolean) => void }) {
  return (
    <div class="seg view-switch" role="group" aria-label="Group processes">
      <button classList={{ on: !props.byEngine }} aria-pressed={!props.byEngine} onClick={() => props.onChange(false)}>
        By category
      </button>
      <button classList={{ on: props.byEngine }} aria-pressed={props.byEngine} onClick={() => props.onChange(true)}>
        By engine
      </button>
    </div>
  );
}
