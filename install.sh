#!/usr/bin/env bash
#
# shinui install for macOS and Linux. Run it from the shinui checkout:
#
#     ./install.sh               # interactive: asks before each step that installs something
#     ./install.sh --yes         # answer yes to every question (the 2.5 GB Python tier excepted)
#     ./install.sh --dry-run     # print every command, change nothing
#     ./install.sh --no-build    # set up the environment only; leave the app as it is
#     ./install.sh --rebuild     # build again even if the installed app is up to date
#     ./install.sh --fast        # build at full speed (default: low priority, half the cores)
#     ./install.sh --uninstall   # remove the app and its menu entry; keep settings, Python
#                                # environment and CDP
#
# What it does, in order:
#
#   1. The two submodules: praatAudioTools (the Praat scripts) and airwin2rack (the Airwindows
#      effects). Nothing recursive: airwin2rack's own submodules are not needed.
#   2. The build tools: Rust, a C/C++ compiler, the system libraries Tauri needs on Linux
#      (WebKitGTK and friends) or the Xcode command line tools on macOS, and Bun or npm for the
#      frontend.
#   3. Praat, which runs the praatAudioTools processes.
#   4. CDP, which runs the CDP processes: build it from source into ~/cdp, use a folder you
#      already have, or skip.
#   5. A Python environment of shinui's own for the 'py' process group, with optional tiers.
#   6. The app: built, then linked into ~/.local/bin with a menu entry (Linux), or copied to
#      ~/Applications as shinui.app (macOS). All questions come before the build, so you can
#      leave while it runs.
#
# Run it again after each update: it skips what is already in place.
#
# It does not change your system Python (packages go in a virtual environment shinui owns) and
# does not write to your Praat preferences folder.
#
# ## The commit pin
#
# The process catalog compiled into shinui comes from one praatAudioTools commit. Praat fills a
# script's form by position, so scripts at another commit give plausible, wrong audio rather
# than an error. scripts/update-upstream.sh keeps PINNED_COMMIT in step with the catalog.

set -euo pipefail

PINNED_COMMIT=f09e8a83886fbfa926bb2835461d39e2ea6d0051
PRAAT_SUB=third_party/praat-audiotools
AIRWIN_SUB=third_party/airwin2rack
CDP_REPO="https://github.com/ComposersDesktop/CDP8.git"

# Where shinui keeps its state. These must match config_home() in crates/shinui-core/src/config.rs
# (XDG on every platform, macOS included) and praat::runner::state_dir().
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
CONFIG="$CONFIG_HOME/shinui/config.toml"
VENV="$CONFIG_HOME/shinui/praat/pyenv"
CACHE_HOME="${XDG_CACHE_HOME:-$HOME/.cache}/shinui"
STAMP_FILE="$CACHE_HOME/installed-from"
CDP_DEFAULT="$HOME/cdp"

ASSUME_YES=0
DRY_RUN=0
WANT_BUILD=1
FORCE_BUILD=0
FAST=0
UNINSTALL=0

for arg in "$@"; do
  case "$arg" in
    -y|--yes)     ASSUME_YES=1 ;;
    --dry-run)    DRY_RUN=1 ;;
    --no-build)   WANT_BUILD=0 ;;
    --rebuild)    FORCE_BUILD=1 ;;
    --fast)       FAST=1 ;;
    --uninstall)  UNINSTALL=1 ;;
    -h|--help)
      awk 'NR > 1 && /^# ## The commit pin/ { exit } NR > 1 { sub(/^# ?/, ""); print }' "$0"
      exit 0 ;;
    *) echo "unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/install-common.sh
. "$HERE/scripts/install-common.sh"

cd "$HERE"
[ -f Cargo.toml ] && [ -d src-tauri ] || die "run this script from the shinui checkout"

LINK="$HOME/.local/bin/shinui"
DESKTOP="${XDG_DATA_HOME:-$HOME/.local/share}/applications/shinui.desktop"
MAC_APP="$HOME/Applications/shinui.app"

printf '%sshinui install%s  —  %s, %s\n' "$BOLD" "$RESET" "$PLATFORM" "${PKG:-no package manager found}"
[ "$DRY_RUN" = 1 ] && warn "dry run: nothing is changed"

# --- Uninstall ----------------------------------------------------------------------------
if [ "$UNINSTALL" = 1 ]; then
  step "Uninstall"
  if [ "$PLATFORM" = macos ]; then
    [ -e "$MAC_APP" ] && { run rm -rf "$MAC_APP"; ok "removed $MAC_APP"; } || info "no $MAC_APP"
  else
    [ -L "$LINK" ] || [ -e "$LINK" ] && { run rm -f "$LINK"; ok "removed $LINK"; } || info "no $LINK"
    [ -e "$DESKTOP" ] && { run rm -f "$DESKTOP"; ok "removed the menu entry"; } || info "no menu entry"
  fi
  [ -e "$STAMP_FILE" ] && run rm -f "$STAMP_FILE"
  info "kept: settings ($CONFIG_HOME/shinui), the Python environment, CDP and the cache"
  exit 0
fi

# --- 1. Submodules ------------------------------------------------------------------------
step "Submodules"
have git || die "git is required. Install it and run this script again."
[ -e .git ] || die "this is not a git checkout. Clone the repository with git."
info "praatAudioTools by Shai Cohen (MIT): about 540 of the processes"
info "airwin2rack by baconpaul, Airwindows by Chris Johnson (MIT): about 500 effects"
for sub in "$PRAAT_SUB" "$AIRWIN_SUB"; do
  if [ -n "$(ls -A "$sub" 2>/dev/null)" ]; then
    ok "$sub present"
  else
    run git submodule update --init "$sub"
    ok "$sub fetched"
  fi
done
current="$(git -C "$PRAAT_SUB" rev-parse HEAD 2>/dev/null || echo unknown)"
if [ "$current" = "$PINNED_COMMIT" ]; then
  ok "praatAudioTools at ${PINNED_COMMIT:0:7}, the commit the catalog was made from"
else
  warn "praatAudioTools is at ${current:0:7}, but this build's catalog needs ${PINNED_COMMIT:0:7}"
  info "scripts at another commit give wrong audio without an error"
  if confirm "move it to ${PINNED_COMMIT:0:7}?"; then
    run git -C "$PRAAT_SUB" fetch --quiet origin || true
    run git -C "$PRAAT_SUB" checkout --quiet --detach "$PINNED_COMMIT" \
      || run git -C "$PRAAT_SUB" checkout --quiet --detach --force "$PINNED_COMMIT" \
      || die "could not move $PRAAT_SUB to $PINNED_COMMIT"
    ok "moved"
  else
    warn "left as it is"
  fi
fi

# --- 2. Build tools -----------------------------------------------------------------------
if [ "$WANT_BUILD" = 1 ]; then
  step "Rust"
  if have cargo; then
    ok "cargo $(cargo --version | awk '{print $2}')"
  else
    info "cargo not found. rustup is the supported way to install it."
    if confirm "install Rust with rustup.rs?"; then
      run sh -c "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y"
      # shellcheck disable=SC1091
      [ "$DRY_RUN" = 1 ] || . "$HOME/.cargo/env"
      have cargo || [ "$DRY_RUN" = 1 ] || die "rustup finished but cargo is not on PATH. Open a new shell and run this again."
      ok "cargo installed"
    else
      die "cargo is required to build shinui"
    fi
  fi

  step "System libraries"
  if [ "$PLATFORM" = macos ]; then
    if xcode-select -p >/dev/null 2>&1; then
      ok "Xcode command line tools found"
    else
      info "the Xcode command line tools provide the compiler and the macOS SDK"
      confirm "install them now (a system dialog opens)?" && run xcode-select --install \
        || die "the Xcode command line tools are required"
      info "finish the installation in the dialog, then run this script again"
      exit 0
    fi
  else
    # What Tauri (WebKitGTK webview) and the audio output (ALSA) need to build.
    missing=""
    for mod in webkit2gtk-4.1 gtk+-3.0 libsoup-3.0 librsvg-2.0 alsa openssl; do
      pkg-config --exists "$mod" 2>/dev/null || missing="$missing $mod"
    done
    have c++ || have g++ || have clang++ || missing="$missing c++"
    if [ -z "$missing" ]; then
      ok "WebKitGTK, GTK, libsoup, librsvg, ALSA, OpenSSL and a C++ compiler found"
    else
      info "missing:$missing"
      case "$PKG" in
        pacman)  set -- webkit2gtk-4.1 gtk3 libsoup3 librsvg alsa-lib openssl base-devel pkgconf ;;
        apt-get) set -- libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev libasound2-dev libssl-dev build-essential pkg-config ;;
        dnf)     set -- webkit2gtk4.1-devel gtk3-devel libsoup3-devel librsvg2-devel alsa-lib-devel openssl-devel gcc-c++ pkgconf-pkg-config ;;
        zypper)  set -- webkit2gtk3-soup2-devel gtk3-devel libsoup-devel librsvg-devel alsa-devel libopenssl-devel gcc-c++ pkg-config ;;
        *)       set -- ;;
      esac
      if [ "$#" -gt 0 ]; then
        install_packages "the build" "$@" || warn "the build fails without them"
      else
        warn "install the development packages for:$missing"
      fi
    fi
  fi

  step "Frontend tools"
  if have bun; then
    JS=bun; ok "bun $(bun --version)"
  elif have npm; then
    JS=npm; ok "npm $(npm --version) (bun is not installed; npm works too)"
  else
    info "the frontend needs Bun or Node.js (npm)"
    case "$PKG" in
      brew)    install_packages "the frontend" bun || true ;;
      pacman)  install_packages "the frontend" bun || install_packages "the frontend" nodejs npm || true ;;
      *)       install_packages "the frontend" nodejs npm || true ;;
    esac
    if have bun; then JS=bun; elif have npm; then JS=npm; elif [ "$DRY_RUN" = 1 ]; then JS=bun; else die "Bun or npm is required"; fi
  fi
fi

# --- 3. Praat -----------------------------------------------------------------------------
step_praat

# --- 4. CDP -------------------------------------------------------------------------------
step "CDP"
cdp_ok() { [ -x "$1/blur" ] && [ -x "$1/pvoc" ]; }
CDP_DIR="$(get_config cdp_dir)"; CDP_DIR="${CDP_DIR:-$CDP_DEFAULT}"
pick=0
if cdp_ok "$CDP_DIR"; then
  ok "CDP programs found in $CDP_DIR"
  # distwarp comes only with the CDP of third_party/cdp8, so its absence means an older one.
  if [ ! -x "$CDP_DIR/distwarp" ] && confirm "The CDP in $CDP_DIR is older, and 8 processes need a newer one. Build it now? It takes a few minutes and replaces the programs in $CDP_DIR."; then
    CDP_DEFAULT="$CDP_DIR"
    pick=1
  fi
else
  info "CDP's ~220 programs run about 400 of the processes. shinui looks for them in $CDP_DIR."
  pick=$(choose 3 "build CDP8 from source into $CDP_DEFAULT (needs cmake and a C compiler; a few minutes)" \
                  "use a folder that already has the CDP programs" \
                  "skip (set the folder in shinui later)")
fi
if [ "$pick" != 0 ]; then
  case "$pick" in
    1)
      have cmake || install_packages "building CDP" cmake || true
      have cmake || [ "$DRY_RUN" = 1 ] || die "cmake is required to build CDP"
      SRC="$CACHE_HOME/cdp8-src"
      # The commit and the fixes are in third_party/cdp8. The checkout undoes the fixes of an
      # earlier run; the patches have LF line ends, CDP8 has CRLF.
      CDP_COMMIT="$(cat "$HERE/third_party/cdp8/COMMIT")"
      if [ ! -d "$SRC/.git" ]; then
        run git init --quiet "$SRC"
        run git -C "$SRC" remote add origin "$CDP_REPO"
      fi
      git -C "$SRC" cat-file -e "$CDP_COMMIT^{commit}" 2>/dev/null || run git -C "$SRC" fetch --quiet --depth 1 origin "$CDP_COMMIT"
      run git -C "$SRC" -c advice.detachedHead=false checkout --quiet --force "$CDP_COMMIT"
      run git -C "$SRC" apply --ignore-whitespace --whitespace=nowarn "$HERE/third_party/cdp8/cdp8-fixes.patch" "$HERE/third_party/cdp8/distwarp.patch"
      info "CDP8 by the Composers Desktop Project (LGPL): $CDP_REPO"
      info "built without its play/record programs, which shinui does not use (no PortAudio needed)"
      run mkdir -p "$SRC/build"
      # No CMAKE_BUILD_TYPE: CDP8 adds -stdlib=libc++ for Release, which GCC rejects.
      gentle cmake -S "$SRC" -B "$SRC/build" -DUSE_LOCAL_PORTAUDIO=OFF >/dev/null
      gentle make -C "$SRC/build" -j"$JOBS" --quiet
      run mkdir -p "$CDP_DEFAULT"
      run sh -c "cp -f '$SRC'/NewRelease/* '$CDP_DEFAULT'/"
      if [ "$DRY_RUN" = 1 ] || cdp_ok "$CDP_DEFAULT"; then ok "CDP built into $CDP_DEFAULT"; else die "the build finished but $CDP_DEFAULT has no CDP programs"; fi
      [ "$CDP_DIR" = "$CDP_DEFAULT" ] || set_config cdp_dir "$CDP_DEFAULT"
      ;;
    2)
      printf '    %s?%s folder: ' "$YELLOW" "$RESET"
      read -r folder
      folder="${folder/#\~/$HOME}"
      if cdp_ok "$folder"; then set_config cdp_dir "$folder"; ok "cdp_dir set to $folder"
      else warn "$folder has no CDP programs (looked for blur and pvoc); set the folder in shinui later"; fi
      ;;
    *) info "skipped. The CDP processes say so when you use them." ;;
  esac
fi

# --- 5. Python environment for the 'py' process group -------------------------------------
step_python

# --- 6. Themes ---------------------------------------------------------------------------
step_themes "$HERE/docs/themes"

# --- 7. Build and install the app ---------------------------------------------------------
hash_stdin() { if have sha256sum; then sha256sum | cut -d' ' -f1; else shasum -a 256 | cut -d' ' -f1; fi; }
# One checksum of the source here: commit, submodule commits, uncommitted changes, new files.
source_stamp() {
  {
    git rev-parse HEAD
    git submodule status
    git diff HEAD
    git ls-files --others --exclude-standard -z | while IFS= read -r -d '' file; do printf '%s\n' "$file"; cat "$file"; done
  } 2>/dev/null | hash_stdin
}

if [ "$WANT_BUILD" = 0 ]; then
  step "Build"
  info "--no-build: the app is left as it is"
else
  step "Build and install shinui"
  if [ "$PLATFORM" = macos ]; then INSTALLED="$MAC_APP"; else INSTALLED="$HERE/target/release/shinui"; fi
  STAMP="$(source_stamp || true)"
  if [ "$FORCE_BUILD" = 0 ] && [ -n "$STAMP" ] && [ -e "$INSTALLED" ] && [ "$(cat "$STAMP_FILE" 2>/dev/null || true)" = "$STAMP" ]; then
    ok "already up to date: built from exactly this source (use --rebuild to build again)"
  else
    [ "$DRY_RUN" = 1 ] || rm -f "$STAMP_FILE"
    if [ "$FAST" = 1 ]; then info "full speed (--fast), $JOBS jobs"
    else info "gently: low priority, $JOBS of $CORES cores$([ "$PLATFORM" = linux ] && have systemd-run && echo ', at most 6 GB of memory') — use --fast for full speed"; fi
    info "the first build takes a while (the Airwindows effects are ~1000 C++ files)"
    if [ "$JS" = bun ]; then run bun install --frozen-lockfile; else run npm install; fi
    # tauri.conf.json builds the frontend with bun; with npm the hook is swapped for npm's.
    TAURI=(npx tauri --config '{"build":{"beforeBuildCommand":"npm run build"}}')
    [ "$JS" = bun ] && TAURI=(bunx tauri)
    if [ "$PLATFORM" = macos ]; then
      gentle "${TAURI[@]}" build --bundles app
      BUILT="$HERE/target/release/bundle/macos/shinui.app"
      [ "$DRY_RUN" = 1 ] || [ -d "$BUILT" ] || die "the build did not produce $BUILT"
      run mkdir -p "$HOME/Applications"
      run rm -rf "$MAC_APP"
      run cp -R "$BUILT" "$MAC_APP"
      run xattr -dr com.apple.quarantine "$MAC_APP" 2>/dev/null || true
      ok "installed: $MAC_APP"
    else
      gentle "${TAURI[@]}" build --no-bundle
      [ "$DRY_RUN" = 1 ] || [ -x "$INSTALLED" ] || die "the build did not produce $INSTALLED"
      run mkdir -p "$(dirname "$LINK")"
      run ln -sfn "$INSTALLED" "$LINK"
      ok "linked: $LINK → $INSTALLED (each later build is live at once)"
      run mkdir -p "$(dirname "$DESKTOP")"
      if [ "$DRY_RUN" = 1 ]; then
        printf '    %s$ write %s%s\n' "$DIM" "$DESKTOP" "$RESET"
      else
        cat > "$DESKTOP" <<EOF
[Desktop Entry]
Type=Application
Name=shinui
Comment=Audio editor
Exec=$LINK
Icon=$HERE/src-tauri/icons/icon.png
Terminal=false
Categories=AudioVideo;Audio;
EOF
      fi
      ok "menu entry: $DESKTOP"
      case ":$PATH:" in *":$(dirname "$LINK"):"*) ;; *) warn "$(dirname "$LINK") is not on your PATH; the menu entry works anyway" ;; esac
    fi
    if [ "$DRY_RUN" = 0 ] && [ -n "$STAMP" ]; then mkdir -p "$CACHE_HOME" && printf '%s\n' "$STAMP" > "$STAMP_FILE"; fi
  fi
fi

step "Done"
[ "$DRY_RUN" = 1 ] && { info "dry run — nothing was changed"; exit 0; }
if [ "$PLATFORM" = macos ]; then info "start shinui from ~/Applications or Launchpad"
else info "start shinui from your app menu, or run: shinui"; fi
