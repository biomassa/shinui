# CDP8 version and fixes

- `COMMIT`: the CDP8 commit that shinui builds, in releases (`scripts/build-cdp.sh`) and in `install.sh`.
- `cdp8-fixes.patch`: fixes to the CDP8 source by GnOhm-Labs, from
  [Spaghetti CDP](https://github.com/GnOhm-Labs/spaghetti-cdp) at commit
  `9db94b62d30bbcaa9c0595abe66facbc9fd50bef` (`docs/cdp8-fixes.patch`, unchanged). LGPL-2.1, as CDP8.
  Their list of changes: `docs/cdp-changes.md` in that repository.

The patch has LF line ends and CDP8 has CRLF, so it needs `git apply --ignore-whitespace`.
It fits this commit only: when `COMMIT` changes, check that the patch still applies.
