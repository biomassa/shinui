#!/usr/bin/env bash
#
# Builds CDP8 at one commit for a release (.github/workflows/release.yml), and runs here too:
#
#     scripts/build-cdp.sh COMMIT OUT_DIR [ARCH]
#
# OUT_DIR gets the CDP programs, a COMMIT file, and cdp8-COMMIT-source.tar.gz (the exact
# source, which the LGPL asks a release to offer). ARCH is a macOS architecture (arm64, x86_64)
# for a cross build. Built without CDP's play/record programs, which shinui does not use, so
# PortAudio is not needed.
set -euo pipefail
COMMIT="$1"; OUT="$2"; ARCH="${3:-}"
REPO="https://github.com/ComposersDesktop/CDP8.git"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
SRC="$TMP/CDP8"
git clone --quiet "$REPO" "$SRC"
git -C "$SRC" checkout --quiet "$COMMIT"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
git -C "$SRC" archive --format=tar.gz --prefix="CDP8-$COMMIT/" -o "$OUT/cdp8-$COMMIT-source.tar.gz" "$COMMIT"
# No CMAKE_BUILD_TYPE: CDP8 adds -stdlib=libc++ for Release, which GCC rejects; each program
# sets its own -O2/-O3.
args=(-DUSE_LOCAL_PORTAUDIO=OFF)
[ -n "$ARCH" ] && args+=("-DCMAKE_OSX_ARCHITECTURES=$ARCH")
cmake -S "$SRC" -B "$SRC/build" "${args[@]}" >/dev/null
make -C "$SRC/build" -j"$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu)" --quiet
mkdir -p "$OUT/cdp"
cp -f "$SRC"/NewRelease/* "$OUT/cdp/"
cp -f "$SRC/LICENSE" "$OUT/CDP-LICENSE.txt"
printf '%s\n' "$COMMIT" > "$OUT/cdp/COMMIT"
[ -x "$OUT/cdp/blur" ] && [ -x "$OUT/cdp/pvoc" ] || { echo "CDP build has no blur/pvoc" >&2; exit 1; }
echo "CDP8 $COMMIT built into $OUT/cdp"
