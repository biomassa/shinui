# shellcheck shell=bash
# Shared by install.sh (from source) and the release archive's install.sh (binaries). Sourced,
# not run. The caller sets ASSUME_YES, DRY_RUN, FAST, CONFIG_HOME, CONFIG and VENV first.

# --- Output and questions -----------------------------------------------------------------
if [ -t 1 ]; then
  BOLD=$(printf '\033[1m'); DIM=$(printf '\033[2m'); RED=$(printf '\033[31m')
  GREEN=$(printf '\033[32m'); YELLOW=$(printf '\033[33m'); BLUE=$(printf '\033[94m'); RESET=$(printf '\033[0m')
else
  BOLD=""; DIM=""; RED=""; GREEN=""; YELLOW=""; BLUE=""; RESET=""
fi
step()  { printf '\n%s==>%s %s%s%s\n' "$BOLD" "$RESET" "$BOLD" "$*" "$RESET"; }
info()  { printf '    %s\n' "$*"; }
ok()    { printf '    %s✓%s %s\n' "$GREEN" "$RESET" "$*"; }
warn()  { printf '    %s!%s %s\n' "$YELLOW" "$RESET" "$*"; }
die()   { printf '\n%serror:%s %s\n' "$RED" "$RESET" "$*" >&2; exit 1; }
have()  { command -v "$1" >/dev/null 2>&1; }

# Every command that changes something goes through run, so --dry-run is exact.
run() {
  if [ "$DRY_RUN" = 1 ]; then printf '    %s$ %s%s\n' "$DIM" "$*" "$RESET"; else "$@"; fi
}

# Yes/no. --yes and --dry-run answer yes; with no terminal and no --yes the answer is no, so a
# piped run never starts sudo unasked.
confirm() {
  [ "$ASSUME_YES" = 1 ] && return 0
  [ "$DRY_RUN" = 1 ] && return 0
  [ -t 0 ] || { warn "not interactive and --yes was not given; skipping"; return 1; }
  printf '    %s?%s %s [y/N] ' "$YELLOW" "$RESET" "$1"
  read -r reply
  case "$reply" in [yY]*) return 0 ;; *) return 1 ;; esac
}
# Like confirm, but --yes does not answer it: for a step that costs a lot on a wrong yes.
confirm_explicitly() {
  [ "$DRY_RUN" = 1 ] && return 1
  [ -t 0 ] || return 1
  printf '    %s?%s %s [y/N] ' "$YELLOW" "$RESET" "$1"
  read -r reply
  case "$reply" in [yY]*) return 0 ;; *) return 1 ;; esac
}
# A numbered choice; prints the number picked. $1 is the default for --yes / no terminal.
choose() {
  local default="$1"; shift
  local i=1
  # The options go to stderr: the caller captures stdout, which is only the number.
  for option in "$@"; do info "  $i) $option" >&2; i=$((i + 1)); done
  if [ "$ASSUME_YES" = 1 ] || [ "$DRY_RUN" = 1 ] || [ ! -t 0 ]; then echo "$default"; return; fi
  printf '    %s?%s choose 1-%s [%s] ' "$YELLOW" "$RESET" "$#" "$default" >&2
  read -r reply
  case "$reply" in ''|*[!0-9]*) echo "$default" ;; *) [ "$reply" -ge 1 ] && [ "$reply" -le "$#" ] && echo "$reply" || echo "$default" ;; esac
}

# --- Platform and package manager ---------------------------------------------------------
case "$(uname -s)" in
  Darwin) PLATFORM=macos ;;
  Linux)  PLATFORM=linux ;;
  *)      die "unsupported platform: $(uname -s) (this script covers macOS and Linux)" ;;
esac
PKG=""
if [ "$PLATFORM" = macos ]; then
  have brew && PKG=brew
else
  for candidate in pacman apt-get dnf zypper; do have "$candidate" && { PKG="$candidate"; break; }; done
fi
pkg_install_cmd() {
  case "$PKG" in
    brew)    echo "brew install $*" ;;
    pacman)  echo "sudo pacman -S --needed $*" ;;
    apt-get) echo "sudo apt-get install -y $*" ;;
    dnf)     echo "sudo dnf install -y $*" ;;
    zypper)  echo "sudo zypper install -y $*" ;;
    *)       echo "" ;;
  esac
}
# Show the command and ask first; most managers need sudo.
install_packages() {
  local what="$1"; shift
  local cmd; cmd="$(pkg_install_cmd "$@")"
  [ -n "$cmd" ] || { warn "no known package manager; install $* yourself"; return 1; }
  info "$what needs: $*"
  info "would run: $cmd"
  confirm "run that now?" || { warn "skipped"; return 1; }
  # shellcheck disable=SC2086
  run $cmd
}

CORES=$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 2)
JOBS=$(( CORES / 2 )); [ "$JOBS" -ge 1 ] || JOBS=1
[ "$FAST" = 1 ] && JOBS=$CORES

# Run a build gently unless --fast: low priority, half the cores, and on Linux with systemd a
# 6 GB memory cap with no swap, so a big link step cannot freeze the machine.
gentle() {
  if [ "$FAST" = 1 ]; then run env CARGO_BUILD_JOBS="$JOBS" "$@"; return; fi
  local prefix=()
  if [ "$PLATFORM" = linux ] && have systemd-run && systemd-run --user --scope -q true 2>/dev/null; then
    prefix=(systemd-run --user --scope -q -p MemoryMax=6G -p MemorySwapMax=0)
  fi
  local nicety=(nice -n 19)
  [ "$PLATFORM" = linux ] && have ionice && nicety+=(ionice -c3)
  # ${prefix[@]+...}: macOS bash 3.2 calls an empty array unbound under set -u.
  run env CARGO_BUILD_JOBS="$JOBS" ${prefix[@]+"${prefix[@]}"} "${nicety[@]}" "$@"
}

# Set one key of shinui's config.toml, replacing it if present (a second copy of a key makes
# the file invalid, and shinui then falls back to defaults for everything).
set_config() {
  local key="$1" value="$2"
  if [ "$DRY_RUN" = 1 ]; then printf '    %s$ set %s = "%s" in %s%s\n' "$DIM" "$key" "$value" "$CONFIG" "$RESET"; return; fi
  mkdir -p "$(dirname "$CONFIG")"
  local escaped=${value//\\/\\\\}; escaped=${escaped//\"/\\\"}
  if grep -q "^${key}[[:space:]]*=" "$CONFIG" 2>/dev/null; then
    local tmp; tmp="$(mktemp)"
    awk -v k="$key" -v v="$escaped" 'BEGIN{re="^" k "[[:space:]]*="} $0 ~ re {print k " = \"" v "\""; next} {print}' "$CONFIG" > "$tmp"
    cat "$tmp" > "$CONFIG"; rm -f "$tmp"
  else
    printf '%s = "%s"\n' "$key" "$escaped" >> "$CONFIG"
  fi
}
get_config() { [ -f "$CONFIG" ] || return 0; sed -n "s/^${1}[[:space:]]*=[[:space:]]*\"\(.*\)\"/\1/p" "$CONFIG" | head -1; }

# --- Praat --------------------------------------------------------------------------------
step_praat() {
  step "Praat"
  PRAAT_MAC="/Applications/Praat.app/Contents/MacOS/Praat"
  if have praat; then
    ok "praat found: $(command -v praat)"
  elif [ "$PLATFORM" = macos ] && [ -x "$PRAAT_MAC" ]; then
    ok "Praat found: $PRAAT_MAC"
  else
    info "Praat runs about 540 of the processes. Without it, CDP, Airwindows and the built-ins still work."
    if [ "$PKG" = brew ]; then
      info "would run: brew install --cask praat"
      confirm "run that now?" && run brew install --cask praat || warn "install Praat from https://www.fon.hum.uva.nl/praat/"
    else
      install_packages "Praat" praat || warn "install Praat from https://www.fon.hum.uva.nl/praat/"
    fi
  fi
  # A macOS app opened from Finder does not see your shell's PATH (no /opt/homebrew/bin), so it
  # always gets Praat's full path, wherever Praat was found.
  if [ "$PLATFORM" = macos ] && [ -z "$(get_config praat_bin)" ]; then
    local where=""
    if [ -x "$PRAAT_MAC" ]; then where="$PRAAT_MAC"
    elif have praat; then where="$(command -v praat)"
    elif [ "$DRY_RUN" = 1 ]; then where="$PRAAT_MAC"
    fi
    if [ -n "$where" ]; then
      set_config praat_bin "$where"
      ok "praat_bin set in the config: $where"
    fi
  fi
}

# --- Python environment for the 'py' process group ----------------------------------------
missing_from_tier() {
  local missing="" spec pkg mod present=1
  [ -x "$VENV/bin/python3" ] || present=0
  for spec in "$@"; do
    pkg=${spec%%:*}; mod=${spec##*:}
    if [ "$present" = 0 ] || ! "$VENV/bin/python3" -c "import $mod" 2>/dev/null; then missing="$missing $pkg"; fi
  done
  printf '%s' "${missing# }"
}
# A long pip install with a live timer; the full output goes to a log shown only on failure.
LOGDIR=""
run_with_progress() {
  local label="$1"; shift
  if [ "$DRY_RUN" = 1 ]; then printf '    %s$ %s%s\n' "$DIM" "$*" "$RESET"; return 0; fi
  [ -n "$LOGDIR" ] || LOGDIR=$(mktemp -d)
  local esc; esc=$(printf '\033')
  local log; log="$LOGDIR/$(printf '%s' "$label" | sed "s/${esc}\[[0-9;]*m//g" | tr -c 'A-Za-z0-9' '_').log"
  "$@" >"$log" 2>&1 &
  local pid=$! start; start=$(date +%s)
  while kill -0 "$pid" 2>/dev/null; do
    local elapsed=$(( $(date +%s) - start ))
    [ -t 1 ] && printf '\r    %s …  [ %sm%02ds ]  ' "$label" "$(( elapsed / 60 ))" "$(( elapsed % 60 ))"
    sleep 1
  done
  local status=0; wait "$pid" || status=$?
  local elapsed=$(( $(date +%s) - start ))
  [ -t 1 ] && printf '\r%80s\r' ""
  if [ "$status" = 0 ]; then ok "$label (${elapsed}s)"; else warn "$label FAILED after ${elapsed}s — last 20 lines of $log:"; tail -20 "$log" | sed 's/^/      /'; fi
  return $status
}
# Newest Python that can make a venv and has tkinter; else the newest that can make a venv.
pick_python() {
  local fallback=""
  for candidate in python3.13 python3.12 python3.11 python3.10 python3 /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3; do
    "$candidate" -c 'import venv' >/dev/null 2>&1 || continue
    if "$candidate" -c 'import tkinter' >/dev/null 2>&1; then echo "$candidate"; return 0; fi
    [ -n "$fallback" ] || fallback="$candidate"
  done
  echo "${fallback:-python3}"
}

step_python() {
  step "Python (optional — the 'py' process group)"
  info "68 praatAudioTools scripts use a Python helper: they need ${BLUE}numpy, scipy${RESET} and ${BLUE}soundfile${RESET}."
  info "The packages go in a virtual environment of shinui's own: $VENV"
  info "Your system Python is not changed. Everything else in shinui works without them."
  if ! confirm "Install the Python packages for the praatAudioTools scripts?"; then
    info "skipped. The 'py' processes name the missing package when you use them; run this script again to add them."
  elif ! have python3; then
    warn "python3 not found; skipped. Install Python 3 and run this script again."
  else
    PYBIN=$(pick_python)
    info "interpreter: $PYBIN ($("$PYBIN" -V 2>&1))"
    if [ -x "$VENV/bin/python3" ]; then
      ok "environment already exists"
    else
      if ! "$PYBIN" -c 'import venv' 2>/dev/null && [ "$PKG" = apt-get ]; then
        install_packages "the Python environment" python3-venv || true
      fi
      run mkdir -p "$(dirname "$VENV")"
      run "$PYBIN" -m venv "$VENV"
      ok "environment created"
    fi
    PIP="$VENV/bin/pip"
    run_with_progress "upgrading pip" "$PIP" install --disable-pip-version-check --progress-bar off --upgrade pip || warn "could not upgrade pip; continuing"
    for pkg in numpy scipy soundfile; do
      run_with_progress "installing ${BLUE}$pkg${RESET}" "$PIP" install --disable-pip-version-check --progress-bar off "$pkg" \
        || die "${BLUE}$pkg${RESET} failed to install (see above). The 'py' group needs it."
    done
    for pkg in kymatio sounddevice pillow python-rtmidi; do
      run_with_progress "installing ${BLUE}$pkg${RESET}" "$PIP" install --disable-pip-version-check --progress-bar off "$pkg" \
        || warn "${BLUE}$pkg${RESET} failed; the few processes that need it say so when you use them"
    done
    if [ "$DRY_RUN" = 0 ] && ! "$VENV/bin/python3" -c 'import tkinter' 2>/dev/null; then
      warn "this Python has no ${BLUE}tkinter${RESET}: ${GREEN}Arranger, PerformanceLauncher, Spatial Panner,${RESET}"
      warn "  ${GREEN}Envelope Editor, SPEAR Fast Resynthesis, Spectral Eraser${RESET} won't open their windows"
      if [ "$PLATFORM" = macos ]; then info "Homebrew: brew install python-tk, then delete $VENV and run this again"
      else info "Debian/Ubuntu: python3-tk · Fedora: python3-tkinter · Arch: tk — then delete $VENV and run this again"; fi
    fi

    TORCH_INDEX=""
    [ "$PLATFORM" = linux ] && TORCH_INDEX="--index-url https://download.pytorch.org/whl/cpu"
    info ""
    ANALYSIS_TIER="librosa:librosa scikit-learn:sklearn nara-wpe:nara_wpe mido:mido stumpy:stumpy"
    # shellcheck disable=SC2086
    missing=$(missing_from_tier $ANALYSIS_TIER)
    if [ -z "$missing" ]; then
      ok "analysis libraries already installed"
    else
      info "Optional: analysis libraries (~270 MB) — ${BLUE}$missing${RESET}"
      info "  for ${GREEN}Conductor Mix, Dereverberation, IdentitySeparation, RF Concatenative, Recomposer,${RESET}"
      info "  ${GREEN}Semantic timbre retrieval, ThermodynamicTransform, Gestural Lineage Composer${RESET} and others"
      if confirm "Install the analysis libraries?"; then
        for pkg in $missing; do
          run_with_progress "installing ${BLUE}$pkg${RESET}" "$PIP" install --disable-pip-version-check --progress-bar off "$pkg" \
            || warn "${BLUE}$pkg${RESET} failed; the processes that need it say so"
        done
      else
        info "skipped"
      fi
    fi
    info ""
    QT_TIER="PySide6-Essentials:PySide6 pyqtgraph:pyqtgraph praat-parselmouth:parselmouth"
    # shellcheck disable=SC2086
    missing=$(missing_from_tier $QT_TIER)
    if [ -z "$missing" ]; then
      ok "Qt libraries already installed"
    else
      info "Optional: Qt libraries (~290 MB) — ${BLUE}$missing${RESET}"
      info "  for ${GREEN}Generative Exploration Map, Interactive Vocal Tract Lab${RESET} (they open their own windows)"
      if confirm "Install the Qt libraries?"; then
        for pkg in $missing; do
          run_with_progress "installing ${BLUE}$pkg${RESET}" "$PIP" install --disable-pip-version-check --progress-bar off "$pkg" \
            || warn "${BLUE}$pkg${RESET} failed; the processes that need it say so"
        done
      else
        info "skipped"
      fi
    fi
    info ""
    ML_TIER="torch:torch torchaudio:torchaudio encodec:encodec descript-audio-codec:dac"
    # shellcheck disable=SC2086
    missing=$(missing_from_tier $ML_TIER)
    if [ -z "$missing" ]; then
      ok "machine-learning libraries already installed"
    else
      info "Optional: machine-learning libraries (~2.5 GB) — ${BLUE}$missing${RESET}"
      info "  for ${GREEN}AcousticDNAResonator, HierarchicalRecomposition, IRCAM rave model, NeuralResynthesisVocoder${RESET}"
      [ -n "$TORCH_INDEX" ] && info "  CPU builds of ${BLUE}torch${RESET} — the CUDA builds add 2.7 GB nothing here uses"
      # --yes does not answer this one: 2.5 GB is too much for an unattended yes.
      if confirm_explicitly "Install the machine-learning libraries? (large download)"; then
        for pkg in $missing; do
          case "$pkg" in torch|torchaudio) index="$TORCH_INDEX" ;; *) index="" ;; esac
          # shellcheck disable=SC2086
          run_with_progress "installing ${BLUE}$pkg${RESET}" "$PIP" install --disable-pip-version-check --progress-bar off $index "$pkg" \
            || warn "${BLUE}$pkg${RESET} failed; the processes that need it say so"
        done
      else
        info "skipped"
      fi
    fi
  fi
}

# --- Themes -------------------------------------------------------------------------------
# The theme folder, with the example theme (docs/THEMES.md); a file already there stays. With
# Noctalia installed, its template for shinui, so shinui follows the wallpaper's colours.
# $1: the folder with everforest-dark.toml and noctalia.toml.
step_themes() {
  local examples="$1"
  step "Themes"
  THEMES="$CONFIG_HOME/shinui/themes"
  run mkdir -p "$THEMES"
  if [ -e "$THEMES/everforest-dark.toml" ]; then
    ok "theme folder: $THEMES"
  else
    run cp "$examples/everforest-dark.toml" "$THEMES/"
    ok "theme folder: $THEMES, with everforest-dark (View ▸ Theme)"
  fi
  NOCTALIA="$CONFIG_HOME/noctalia"
  if [ -d "$NOCTALIA" ]; then
    if [ -f "$NOCTALIA/config.toml" ] && grep -q '^\[theme\.templates\.user\.shinui\]' "$NOCTALIA/config.toml"; then
      ok "Noctalia template already set up"
    else
      info "Noctalia is installed: a template can write shinui's 'noctalia' theme from your wallpaper"
      if confirm "set up the Noctalia template?"; then
        run mkdir -p "$NOCTALIA/templates"
        [ -e "$NOCTALIA/templates/shinui.toml" ] || run cp "$examples/noctalia.toml" "$NOCTALIA/templates/shinui.toml"
        [ -f "$NOCTALIA/config.toml" ] && run cp "$NOCTALIA/config.toml" "$NOCTALIA/config.toml.bak-shinui"
        if [ "$DRY_RUN" = 1 ]; then
          info "would add [theme.templates.user.shinui] to $NOCTALIA/config.toml"
        else
          printf '\n[theme.templates.user.shinui]\ninput_path  = "templates/shinui.toml"\noutput_path = "%s"\n' "$THEMES/noctalia.toml" >>"$NOCTALIA/config.toml"
        fi
        # A config that the addition broke (its templates written another way) goes back as it was.
        if [ "$DRY_RUN" = 0 ] && have python3 && ! python3 -c 'import sys, tomllib; tomllib.load(open(sys.argv[1], "rb"))' "$NOCTALIA/config.toml" 2>/dev/null \
           && python3 -c 'import tomllib' 2>/dev/null; then
          cp "$NOCTALIA/config.toml.bak-shinui" "$NOCTALIA/config.toml"
          warn "Noctalia's config.toml didn't take the addition; it is back as it was. docs/THEMES.md says how to add it by hand."
        else
          ok "Noctalia template added (the old config is in config.toml.bak-shinui)"
          info "run ${BLUE}noctalia msg templates-apply${RESET} once, then pick noctalia in View ▸ Theme"
        fi
      else
        info "skipped. docs/THEMES.md says how to set it up later."
      fi
    fi
  fi
}
