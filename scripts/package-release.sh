#!/usr/bin/env bash
#
# Makes one release archive (.github/workflows/release.yml), and runs here too:
#
#     scripts/package-release.sh VERSION PLATFORM APP CDP_OUT OUT_DIR
#
# APP is the built binary (Linux) or shinui.app (macOS); CDP_OUT is scripts/build-cdp.sh's
# folder. Writes OUT_DIR/shinui-VERSION-PLATFORM.tar.gz, which unpacks to a folder with the app,
# CDP, install.sh (scripts/install-release.sh), the themes, the Vector Chain presets, the
# licenses and SOURCE.md.
set -euo pipefail
VERSION="$1"; PLATFORM="$2"; APP="$3"; CDP_OUT="$4"; OUT="$5"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NAME="shinui-$VERSION-$PLATFORM"
mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"
STAGE="$(mktemp -d)/$NAME"
mkdir -p "$STAGE/licenses" "$STAGE/themes"

if [ -d "$APP" ]; then cp -R "$APP" "$STAGE/shinui.app"; else cp "$APP" "$STAGE/shinui"; chmod +x "$STAGE/shinui"; fi
cp "$ROOT/src-tauri/icons/icon.png" "$STAGE/icon.png"
printf '%s\n' "$VERSION" > "$STAGE/VERSION"
cp "$ROOT/scripts/install-release.sh" "$STAGE/install.sh"
cp "$ROOT/scripts/install-common.sh" "$STAGE/install-common.sh"
chmod +x "$STAGE/install.sh"
cp "$ROOT"/docs/themes/*.toml "$STAGE/themes/"
cp -R "$ROOT/docs/vector-chain-presets" "$STAGE/vector-chain-presets"
cp -R "$CDP_OUT/cdp" "$STAGE/cdp"
cp "$ROOT/README.md" "$ROOT/LICENSE" "$ROOT/THIRD_PARTY_NOTICES.md" "$ROOT/docs/THEMES.md" "$STAGE/"

# Licenses of what is compiled in or included: CDP (LGPL), LAME (LGPL, linked statically).
cp "$CDP_OUT/CDP-LICENSE.txt" "$STAGE/licenses/CDP8-LGPL.txt"
LAME_VER="$(awk '/^name = "mp3lame-sys"/ {getline; gsub(/[^0-9.]/, ""); print; exit}' "$ROOT/Cargo.lock")"
LAME_COPYING="$(find "${CARGO_HOME:-$HOME/.cargo}/registry/src" -path "*/mp3lame-sys-$LAME_VER/*" -name COPYING 2>/dev/null | head -1)"
[ -n "$LAME_COPYING" ] || { echo "LAME's COPYING (mp3lame-sys $LAME_VER) not found; build first" >&2; exit 1; }
cp "$LAME_COPYING" "$STAGE/licenses/LAME-LGPL.txt"
cp "$ROOT/LICENSE" "$STAGE/licenses/shinui-MIT.txt"

CDP_COMMIT="$(cat "$CDP_OUT/cdp/COMMIT")"
cat > "$STAGE/SOURCE.md" <<MD
# Source code of this release

- shinui $VERSION: https://github.com/biomassa/shinui/tree/v$VERSION (MIT, see LICENSE).
- CDP8 at commit $CDP_COMMIT, with fixes by GnOhm-Labs
  (https://github.com/GnOhm-Labs/spaghetti-cdp), built into cdp/. The source with the fixes in:
  cdp8-$CDP_COMMIT-source.tar.gz on the same release page. The original source:
  https://github.com/ComposersDesktop/CDP8/tree/$CDP_COMMIT
  (LGPL-2.1 or later, see licenses/CDP8-LGPL.txt).
- LAME (mp3lame-sys $LAME_VER), linked into the shinui program: its source is in the
  mp3lame-sys crate on crates.io (LGPL-2.1 or later, see licenses/LAME-LGPL.txt). To link
  shinui with a changed LAME, build shinui from the source above with your LAME.

THIRD_PARTY_NOTICES.md lists every other component and its license.
MD

tar -C "$(dirname "$STAGE")" -czf "$OUT/$NAME.tar.gz" "$NAME"
echo "$OUT/$NAME.tar.gz"
