#!/usr/bin/env bash
#
# shinui install from a release archive, for macOS and Linux. Run it from the unpacked folder:
#
#     ./install.sh               # interactive: asks before each step that installs something
#     ./install.sh --yes         # answer yes to every question (the 2.5 GB Python tier excepted)
#     ./install.sh --dry-run     # print every command, change nothing
#     ./install.sh --appimage F  # Linux: install the AppImage F instead of this folder's binary
#     ./install.sh --uninstall   # remove the app, its menu entry, CDP and the scripts it put in
#                                # ~/.local/share/shinui; keep settings and the Python environment
#
# What it does, in order:
#
#   1. Linux: the system libraries the app needs (WebKitGTK and friends), unless it is an
#      AppImage, which has them inside.
#   2. The app: into ~/.local/share/shinui with a link in ~/.local/bin and a menu entry (Linux),
#      or into ~/Applications as shinui.app (macOS).
#   3. CDP, built by the release from CDP8 and included here, into ~/.local/share/shinui/cdp.
#   4. The praatAudioTools scripts at the commit this release's catalog was made from, into
#      ~/.local/share/shinui/praat-audiotools.
#   5. Praat, which runs the praatAudioTools processes.
#   6. A Python environment of shinui's own for the 'py' process group, with optional tiers.
#   7. The theme folder, and Noctalia's template if Noctalia is installed.
#
# Run it again from a newer release to update: it replaces the app, CDP and the scripts.
#
# ## The commit pin
#
# The process catalog compiled into shinui comes from one praatAudioTools commit. Praat fills a
# script's form by position, so scripts at another commit give plausible, wrong audio rather
# than an error. scripts/update-upstream.sh keeps PINNED_COMMIT in step with the catalog.

set -euo pipefail

PINNED_COMMIT=f09e8a83886fbfa926bb2835461d39e2ea6d0051
PRAAT_REPO="https://github.com/ShaiCohen-ops/Praat-plugin_AudioTools"

CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
CONFIG="$CONFIG_HOME/shinui/config.toml"
VENV="$CONFIG_HOME/shinui/praat/pyenv"
# Must match data_home() in crates/shinui-core/src/config.rs.
DATA="${XDG_DATA_HOME:-$HOME/.local/share}/shinui"

ASSUME_YES=0
DRY_RUN=0
FAST=0
UNINSTALL=0
APPIMAGE=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    -y|--yes)     ASSUME_YES=1 ;;
    --dry-run)    DRY_RUN=1 ;;
    --uninstall)  UNINSTALL=1 ;;
    --appimage)   shift; APPIMAGE="${1:-}"; [ -n "$APPIMAGE" ] || { echo "--appimage needs a file" >&2; exit 2; } ;;
    -h|--help)
      awk 'NR > 1 && /^# ## The commit pin/ { exit } NR > 1 { sub(/^# ?/, ""); print }' "$0"
      exit 0 ;;
    *) echo "unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
  shift
done

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/install-common.sh
. "$HERE/install-common.sh"
[ -f "$HERE/VERSION" ] || die "run this script from an unpacked shinui release"
VERSION="$(cat "$HERE/VERSION")"
[ -n "$APPIMAGE" ] && APPIMAGE="$(cd "$(dirname "$APPIMAGE")" && pwd)/$(basename "$APPIMAGE")"

LINK="$HOME/.local/bin/shinui"
DESKTOP="${XDG_DATA_HOME:-$HOME/.local/share}/applications/shinui.desktop"
MAC_APP="$HOME/Applications/shinui.app"

printf '%sshinui %s install%s  —  %s, %s\n' "$BOLD" "$VERSION" "$RESET" "$PLATFORM" "${PKG:-no package manager found}"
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
  for part in bin shinui.AppImage icon.png cdp praat-audiotools vector-chain-presets; do
    [ -e "$DATA/$part" ] && { run rm -rf "${DATA:?}/$part"; ok "removed $DATA/$part"; }
  done
  info "kept: settings and themes ($CONFIG_HOME/shinui) and the Python environment"
  exit 0
fi

run mkdir -p "$DATA"

# --- 1. System libraries (Linux) ----------------------------------------------------------
if [ "$PLATFORM" = linux ] && [ -z "$APPIMAGE" ]; then
  step "System libraries"
  missing="$(ldd "$HERE/shinui" 2>/dev/null | awk '/not found/ {print $1}' | tr '\n' ' ' || true)"
  if [ -z "$missing" ]; then
    ok "WebKitGTK, GTK, libsoup and ALSA found"
  else
    info "missing: $missing"
    case "$PKG" in
      pacman)  set -- webkit2gtk-4.1 gtk3 libsoup3 alsa-lib ;;
      apt-get) set -- libwebkit2gtk-4.1-0 libgtk-3-0 libsoup-3.0-0 libasound2 ;;
      dnf)     set -- webkit2gtk4.1 gtk3 libsoup3 alsa-lib ;;
      zypper)  set -- libwebkit2gtk-4_1-0 gtk3 libsoup-3_0-0 alsa ;;
      *)       set -- ;;
    esac
    if [ "$#" -gt 0 ]; then
      install_packages "shinui" "$@" || warn "shinui does not start without them (or use the AppImage)"
    else
      warn "install WebKitGTK 4.1, GTK 3, libsoup 3 and ALSA (or use the AppImage)"
    fi
  fi
fi

# --- 2. The app ---------------------------------------------------------------------------
step "shinui $VERSION"
if [ "$PLATFORM" = macos ]; then
  [ -d "$HERE/shinui.app" ] || die "no shinui.app in $HERE: this archive is not for macOS"
  run mkdir -p "$HOME/Applications"
  run rm -rf "$MAC_APP"
  run cp -R "$HERE/shinui.app" "$MAC_APP"
  # Not signed: without this, macOS refuses to open it.
  run xattr -dr com.apple.quarantine "$MAC_APP" 2>/dev/null || true
  ok "installed: $MAC_APP"
else
  if [ -n "$APPIMAGE" ]; then
    [ -f "$APPIMAGE" ] || die "no AppImage at $APPIMAGE"
    run rm -rf "$DATA/bin"
    run cp -f "$APPIMAGE" "$DATA/shinui.AppImage"
    run chmod +x "$DATA/shinui.AppImage"
    TARGET="$DATA/shinui.AppImage"
  else
    [ -x "$HERE/shinui" ] || die "no shinui binary in $HERE: this archive is not for Linux"
    run rm -f "$DATA/shinui.AppImage"
    run mkdir -p "$DATA/bin"
    run cp -f "$HERE/shinui" "$DATA/bin/shinui"
    TARGET="$DATA/bin/shinui"
  fi
  run cp -f "$HERE/icon.png" "$DATA/icon.png"
  run mkdir -p "$(dirname "$LINK")"
  run ln -sfn "$TARGET" "$LINK"
  ok "installed: $TARGET, linked as $LINK"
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
Icon=$DATA/icon.png
Terminal=false
Categories=AudioVideo;Audio;
EOF
  fi
  ok "menu entry: $DESKTOP"
  case ":$PATH:" in *":$(dirname "$LINK"):"*) ;; *) warn "$(dirname "$LINK") is not on your PATH; the menu entry works anyway" ;; esac
fi
run rm -rf "$DATA/vector-chain-presets"
run cp -R "$HERE/vector-chain-presets" "$DATA/vector-chain-presets"

# --- 3. CDP -------------------------------------------------------------------------------
step "CDP"
cdp_ok() { [ -x "$1/blur" ] && [ -x "$1/pvoc" ]; }
info "CDP8 by the Composers Desktop Project (LGPL), built for this release: $(cat "$HERE/cdp/COMMIT" 2>/dev/null || echo '?')"
run rm -rf "$DATA/cdp"
run cp -R "$HERE/cdp" "$DATA/cdp"
[ "$PLATFORM" = macos ] && { run xattr -dr com.apple.quarantine "$DATA/cdp" 2>/dev/null || true; }
ok "CDP programs in $DATA/cdp"
CURRENT="$(get_config cdp_dir)"
if [ -z "$CURRENT" ] || [ "$CURRENT" = "$DATA/cdp" ]; then
  set_config cdp_dir "$DATA/cdp"
elif ! cdp_ok "$CURRENT"; then
  info "the CDP folder in your settings ($CURRENT) has no CDP programs"
  set_config cdp_dir "$DATA/cdp"
  ok "cdp_dir set to $DATA/cdp"
else
  info "your settings use another CDP folder: $CURRENT"
  pick=$(choose 1 "use the CDP from this release ($DATA/cdp)" "keep $CURRENT")
  if [ "$pick" = 1 ]; then set_config cdp_dir "$DATA/cdp"; ok "cdp_dir set to $DATA/cdp"; else info "kept $CURRENT"; fi
fi

# --- 4. praatAudioTools -------------------------------------------------------------------
step "praatAudioTools scripts"
info "praatAudioTools by Shai Cohen (MIT): about 540 of the processes"
SCRIPTS="$DATA/praat-audiotools"
if [ "$(cat "$SCRIPTS/.shinui-commit" 2>/dev/null || true)" = "$PINNED_COMMIT" ]; then
  ok "scripts at ${PINNED_COMMIT:0:7}, the commit this release's catalog was made from"
else
  have curl || die "curl is required to get the scripts"
  URL="$PRAAT_REPO/archive/$PINNED_COMMIT.tar.gz"
  info "getting the scripts at ${PINNED_COMMIT:0:7} from $URL"
  if [ "$DRY_RUN" = 1 ]; then
    printf '    %s$ curl %s | tar -x into %s%s\n' "$DIM" "$URL" "$SCRIPTS" "$RESET"
  else
    tmp="$(mktemp -d)"
    curl -fsSL "$URL" | tar -xz -C "$tmp" || { rm -rf "$tmp"; die "could not get the scripts from $URL"; }
    rm -rf "$SCRIPTS"
    mv "$tmp"/* "$SCRIPTS"
    rm -rf "$tmp"
    printf '%s\n' "$PINNED_COMMIT" > "$SCRIPTS/.shinui-commit"
  fi
  ok "scripts in $SCRIPTS"
fi
# shinui finds them there when praat_audiotools_dir is empty; a folder that is gone is replaced.
CURRENT="$(get_config praat_audiotools_dir)"
if [ -n "$CURRENT" ] && [ ! -d "$CURRENT" ]; then
  set_config praat_audiotools_dir "$SCRIPTS"
  ok "praat_audiotools_dir set to $SCRIPTS"
elif [ -n "$CURRENT" ] && [ "$CURRENT" != "$SCRIPTS" ]; then
  info "your settings use other scripts: $CURRENT (kept; they must be at ${PINNED_COMMIT:0:7})"
fi

# --- 5–7. Praat, Python, themes -----------------------------------------------------------
step_praat
step_python
step_themes "$HERE/themes"

step "Done"
[ "$DRY_RUN" = 1 ] && { info "dry run — nothing was changed"; exit 0; }
if [ "$PLATFORM" = macos ]; then info "start shinui from ~/Applications or Launchpad"
else info "start shinui from your app menu, or run: shinui"; fi
