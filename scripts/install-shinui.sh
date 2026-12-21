#!/usr/bin/env bash
#
# Installs the latest shinui release on macOS or Linux:
#
#     curl -fsSL https://github.com/biomassa/shinui/releases/latest/download/install-shinui.sh | bash
#
# It finds the archive for this computer on the latest release, unpacks it in a temporary
# folder and runs the install.sh inside, which asks before each step. On Linux it asks first
# whether to use the AppImage (WebKitGTK inside) or the plain program (uses the system's).
# Options after "bash -s --" go to that install.sh, e.g. "| bash -s -- --yes".
set -euo pipefail
REPO="biomassa/shinui"
say() { printf '    %s\n' "$*"; }
die() { printf '\nerror: %s\n' "$*" >&2; exit 1; }
command -v curl >/dev/null || die "curl is required"
command -v tar >/dev/null || die "tar is required"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)               PLATFORM=linux-x86_64 ;;
  Darwin-arm64)               PLATFORM=macos-arm64 ;;
  Darwin-x86_64)              PLATFORM=macos-x86_64 ;;
  *) die "no shinui release for $(uname -s) $(uname -m); build it from source: https://github.com/$REPO" ;;
esac

# Questions read the terminal: the script itself arrives on stdin.
TTY=/dev/null
if (exec </dev/tty) 2>/dev/null; then TTY=/dev/tty; fi

say "finding the latest shinui release"
JSON="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest")" || die "could not read the releases of $REPO"
urls="$(printf '%s' "$JSON" | grep -o '"browser_download_url": *"[^"]*"' | sed 's/.*"\(https[^"]*\)"/\1/')"
TARBALL="$(printf '%s\n' "$urls" | grep -- "-$PLATFORM\.tar\.gz$" | head -1 || true)"
[ -n "$TARBALL" ] || die "the latest release has no archive for $PLATFORM"

USE_APPIMAGE=0
if [ "$PLATFORM" = linux-x86_64 ] && [ "$TTY" = /dev/tty ]; then
  APPIMAGE_URL="$(printf '%s\n' "$urls" | grep '\.AppImage$' | head -1 || true)"
  if [ -n "$APPIMAGE_URL" ]; then
    say "1) the program, using the system's WebKitGTK (smaller; the installer adds the libraries)"
    say "2) the AppImage, with WebKitGTK inside (no system libraries needed)"
    printf '    ? choose 1-2 [1] '
    read -r reply <"$TTY" || reply=""
    [ "$reply" = 2 ] && USE_APPIMAGE=1
  fi
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
say "downloading $(basename "$TARBALL")"
curl -fL --progress-bar "$TARBALL" -o "$TMP/shinui.tar.gz"
tar -xzf "$TMP/shinui.tar.gz" -C "$TMP"
DIR="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d -name 'shinui-*' | head -1)"
[ -n "$DIR" ] || die "the archive has no shinui folder"
extra=()
if [ "$USE_APPIMAGE" = 1 ]; then
  say "downloading $(basename "$APPIMAGE_URL")"
  curl -fL --progress-bar "$APPIMAGE_URL" -o "$TMP/shinui.AppImage"
  extra=(--appimage "$TMP/shinui.AppImage")
fi
bash "$DIR/install.sh" ${extra[@]+"${extra[@]}"} "$@" <"$TTY"
