#!/usr/bin/env bash
# Bring in new versions of praatAudioTools and Airwindows, and redo everything made from them.
#
#   scripts/update-upstream.sh              both
#   scripts/update-upstream.sh praat        only praatAudioTools
#   scripts/update-upstream.sh airwindows   only Airwindows
#
# praatAudioTools: moves the submodule to upstream main, sets PINNED_COMMIT in install.sh and
# scripts/install-release.sh, and regenerates the catalog, the lists of left-out and waiting
# scripts, and the Vector Chain presets. Airwindows: moves the submodule and regenerates its
# catalog. Scripts deleted upstream go away here too and are listed. A process that only gets another
# name is added to renamed.json, so patches saved with the old one still open.
#
# Then it runs the Rust tests, and runs every new or changed Praat script once through Praat at
# its default settings, silently. Scripts that open a window are only listed.
#
# It never commits. The end of the output says how to undo everything.
set -euo pipefail
cd "$(dirname "$0")/.."

PRAAT=third_party/praat-audiotools
AIRWIN=third_party/airwin2rack
CATALOGS=crates/shinui-core/src/model/cdp
PRESETS=docs/vector-chain-presets
# Everything this script rewrites.
OWN="$PRAAT $AIRWIN $CATALOGS/praat_catalog.toml $CATALOGS/airwindows_catalog.toml
  install.sh scripts/install-release.sh $PRESETS docs/vector-chain-stages.txt
  docs/praat-excluded-scripts.md docs/praat-review-queue.md $CATALOGS/renamed.json"

do_praat=1 do_airwindows=1
case "${1:-}" in
  "") ;;
  praat) do_airwindows=0 ;;
  airwindows) do_praat=0 ;;
  -h|--help) sed -n '2,/^set -/p' "$0" | sed -e '/^set -/d' -e 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "error: unknown argument '$1' (use praat, airwindows, or nothing for both)" >&2; exit 2 ;;
esac

# shellcheck disable=SC2086
if [ -n "$(git status --porcelain -- $OWN)" ]; then
  echo "error: these files have changes that are not committed, and this script rewrites them:" >&2
  # shellcheck disable=SC2086
  git status --short -- $OWN >&2
  exit 1
fi

WORK=$(mktemp -d)
SINK_MODULE=""
# shellcheck disable=SC2329
cleanup() {
  [ -z "$SINK_MODULE" ] || pactl unload-module "$SINK_MODULE" 2>/dev/null || true
  rm -rf "${WORK:?}"
}
trap cleanup EXIT

# Builds and tests stay inside limits, so the machine stays usable.
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}"
limited() {
  if command -v systemd-run >/dev/null && systemd-run --user --scope -q true 2>/dev/null; then
    systemd-run --user --scope -q -p MemoryMax=6G -p MemorySwapMax=0 -p CPUQuota=600% nice -n 19 "$@"
  else
    nice -n 19 "$@"
  fi
}

# Moves a submodule to the newest upstream commit and stages it (a test compares the staged
# commit with the catalog). Sets $old and $new.
move() {
  old=$(git -C "$1" rev-parse HEAD)
  git submodule update -q --remote "$1"
  new=$(git -C "$1" rev-parse HEAD)
  git add "$1"
  if [ "$old" = "$new" ]; then echo "== $2: already at the newest version (${new:0:7})"
  else echo "== $2: ${old:0:7} -> ${new:0:7}"; fi
}

if [ "$do_praat" = 1 ]; then
  move "$PRAAT" praatAudioTools
  praat_old=$old praat_new=$new
  for f in install.sh scripts/install-release.sh; do
    sed -i.bak "s/^PINNED_COMMIT=.*/PINNED_COMMIT=$new/" "$f" && rm "$f.bak"
  done
  # Regenerated even when nothing is new, so a change to the converter shows up too.
  python3 -W ignore scripts/convert_praat_audiotools.py > "$WORK/convert.log" 2>&1 || { cat "$WORK/convert.log" >&2; exit 1; }
  rm -f "${PRESETS:?}"/*.toml
  python3 -W ignore scripts/explicate_vector_chains.py --chains "$PRESETS" > "$WORK/chains.log" 2>&1 || { cat "$WORK/chains.log" >&2; exit 1; }
fi

if [ "$do_airwindows" = 1 ]; then
  move "$AIRWIN" Airwindows
  if [ "$old" != "$new" ]; then
    echo "   compiling Airwindows to read its effects (this takes some minutes)"
    limited cargo run -q -p shinui-core --bin dump-airwindows-catalog > "$WORK/airwindows.toml"
    cp "$WORK/airwindows.toml" "$CATALOGS/airwindows_catalog.toml"
  fi
fi

# shellcheck disable=SC2086
if [ -z "$(git status --porcelain -- $OWN)" ]; then
  echo
  echo "Nothing changed."
  exit 0
fi

echo
: > "$WORK/run" ; : > "$WORK/manual"
if [ "$do_praat" = 1 ]; then
  python3 scripts/upstream_changes.py praatAudioTools "$CATALOGS/praat_catalog.toml" \
    --submodule "$PRAAT" "$praat_old" "$praat_new" --run "$WORK/run" --manual "$WORK/manual"
  python3 scripts/renamed_processes.py "$CATALOGS/praat_catalog.toml" "$CATALOGS/renamed.json"
fi
if [ "$do_airwindows" = 1 ]; then
  python3 scripts/upstream_changes.py Airwindows "$CATALOGS/airwindows_catalog.toml"
fi

failed=0
echo "== Rust tests"
if limited cargo test -q -p shinui-core > "$WORK/tests.log" 2>&1; then
  grep -E '^test result:' "$WORK/tests.log" | head -1 | sed 's/^/   /'
else
  failed=1
  grep -E '^test result:|^error|panicked at|^    [a-z_:]+$' "$WORK/tests.log" | sort -u | sed 's/^/   /' || true
  cp "$WORK/tests.log" target/update-upstream-tests.log
  echo "   the full output is in target/update-upstream-tests.log"
fi

if [ -s "$WORK/run" ]; then
  echo "== Praat runs: $(wc -l < "$WORK/run" | tr -d ' ') new or changed scripts"
  # Some scripts play their result. On Linux it goes to a silent output; without one, no runs.
  silent=1
  if command -v pactl >/dev/null; then
    if ! grep -q shinui_test_null <<< "$(pactl list short sinks)"; then
      SINK_MODULE=$(pactl load-module module-null-sink sink_name=shinui_test_null sink_properties=device.description=shinui-tests) || silent=0
    fi
    export PIPEWIRE_NODE=shinui_test_null PULSE_SINK=shinui_test_null
    export PIPEWIRE_PROPS='{ target.object=shinui_test_null node.dont-fallback=true node.dont-reconnect=true }'
    export PULSE_PROP='node.dont-fallback=true node.dont-reconnect=true'
  elif [ "$(uname)" = Darwin ]; then
    echo "   some scripts play their result; turn the sound down if you don't want to hear them"
  else
    silent=0
  fi
  log=target/update-upstream-praat.log
  if [ "$silent" = 0 ]; then
    failed=1
    echo "   not run: no silent audio output could be made (pactl)"
  else
    : > "$log"
    echo "   follow them with: tail -f $log"
    SHINUI_PRAAT_SMOKE=1 SHINUI_PRAAT_SMOKE_LOG="$PWD/$log" SHINUI_PRAAT_SMOKE_FILTER="$(paste -sd, "$WORK/run")" \
      limited cargo test -q -p shinui-core praat_catalog_smoke_test > "$WORK/praat.log" 2>&1 || true
    if grep -q '^praat smoke:' "$log"; then
      sed -n '/^praat smoke:/,$p' "$log" | sed 's/^/   /'
      grep -q '^praat smoke: .* 0 failed' "$log" || failed=1
    else
      failed=1
      echo "   the runs did not finish:"
      tail -20 "$WORK/praat.log" | sed 's/^/   /'
    fi
  fi
fi

if [ -s "$WORK/manual" ]; then
  echo "== Try these yourself (they open a window)"
  sed 's/^/   /' "$WORK/manual"
fi

echo
if [ "$failed" = 1 ]; then echo "Updated, with the failures above. Nothing is committed."
else echo "Updated; all tests passed. Nothing is committed."; fi
echo "To undo everything:"
# shellcheck disable=SC2086,SC2116
echo "  git restore --staged --worktree -- $(echo $OWN) && git submodule update"
exit "$failed"
