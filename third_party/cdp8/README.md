# CDP8 version and fixes

- `COMMIT`: the CDP8 commit that shinui builds, in releases (`scripts/build-cdp.sh`) and in `install.sh`.
- `cdp8-fixes.patch`: fixes to the CDP8 source by GnOhm-Labs, from
  [Spaghetti CDP](https://github.com/GnOhm-Labs/spaghetti-cdp) at commit
  `9db94b62d30bbcaa9c0595abe66facbc9fd50bef` (`docs/cdp8-fixes.patch`, unchanged). LGPL-2.1, as CDP8.
  Their list of changes: `docs/cdp-changes.md` in that repository.
- `distwarp.patch`: builds the program `distwarp`, which CDP8 has the source of but leaves out of its build.

The patches have LF line ends and CDP8 has CRLF, so they need `git apply --ignore-whitespace`.
They fit this commit only: when `COMMIT` changes, check that both still apply.
