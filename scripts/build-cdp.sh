#!/usr/bin/env bash
#
# Builds CDP8 for a release (.github/workflows/release.yml), and runs here too. The commit and
# the fixes come from third_party/cdp8:
#
#     scripts/build-cdp.sh OUT_DIR [ARCH]
#
# OUT_DIR gets the CDP programs, a COMMIT file, and cdp8-COMMIT-source.tar.gz (the exact
# source with the fixes in, which the LGPL asks a release to offer). ARCH is a macOS architecture (arm64, x86_64)
# for a cross build. Built without CDP's play/record programs, which shinui does not use, so
# PortAudio is not needed.
set -euo pipefail
OUT="$1"; ARCH="${2:-}"
CDP8="$(cd "$(dirname "${BASH_SOURCE[0]}")/../third_party/cdp8" && pwd)"
COMMIT="$(cat "$CDP8/COMMIT")"
REPO="https://github.com/ComposersDesktop/CDP8.git"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
SRC="$TMP/CDP8"
git clone --quiet "$REPO" "$SRC"
git -C "$SRC" checkout --quiet "$COMMIT"
# The patches have LF line ends, CDP8 has CRLF.
git -C "$SRC" apply --index --ignore-whitespace --whitespace=nowarn "$CDP8/cdp8-fixes.patch" "$CDP8/distwarp.patch"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
git -C "$SRC" archive --format=tar.gz --prefix="CDP8-$COMMIT/" -o "$OUT/cdp8-$COMMIT-source.tar.gz" "$(git -C "$SRC" write-tree)"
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
[ -x "$OUT/cdp/blur" ] && [ -x "$OUT/cdp/pvoc" ] && [ -x "$OUT/cdp/distwarp" ] || { echo "CDP build has no blur/pvoc/distwarp" >&2; exit 1; }
echo "CDP8 $COMMIT built into $OUT/cdp"
