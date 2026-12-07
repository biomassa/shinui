# Where shinui stands (paused 2026-12-01)

## Done
- Copied from tui-wave-experimental at its last commit (HEAD 252196b, no uncommitted changes):
  - core → `crates/shinui-core` (library)
  - `crates/airwindows-sys`
  - `docs/`, `scripts/`, `tools/`, test fixtures, `assets/praat`
  - terminal UI and the tui-wave notes → `reference/tui-wave/` (not compiled)
  - `cdp/` binaries
- New git repo with no commits yet. Submodules praat-audiotools (6e1dc09) and airwin2rack (91b3343) are recorded in the index.
- Core changes:
  - `REPO_ROOT` replaces `CARGO_MANIFEST_DIR` paths.
  - On-disk names and env vars renamed tui-wave → shinui. The Record catalog key is deliberately unchanged.
  - The setup.sh pin test is replaced by a submodule-pin test.
  - `waveform_cache` moved into `model/`.
  - A doc snippet is fenced as text.
- Tests: core 843 pass, Airwindows tests pass, doctests pass.
- Tauri 2 crate `src-tauri`:
  - Commands: `open_file`, `peaks`, `samples`, `play`, `halt`, `transport`.
  - It builds with no warnings. `icons/icon.png` is a PLACEHOLDER (plain dark square).
- SolidJS 1.9 frontend in `src/` (bun):
  - Toolbar, overview, time ruler, lanes with dB gutter and zero line, selection, transport, status bar.
  - `bun run build` passes.

## Next
1. `bun run tauri dev` launched and the user reported "it worked great" (2026-12-01). The
   `NeedDebuggerBreak trap` line printed when the window closed is WebKitGTK noise, not a crash.
   Still go through these by hand:
   - open with the dialog and by drag-drop
   - zoom and scroll
   - selection and cursor
   - Space, P and Stop
   - page-follow
   - 8+ channel lane scrolling
   - the error dialog
2. Ask the user:
   - the file-dialog filter name "Audio files" (I chose it without asking)
   - the placeholder icon
   - whether to keep `.gitignore`'s inherited `*.md` rule, which leaves the copied notes untracked
   - the first commit
3. Then plan the milestones: the patcher (offline graph), the Praat drawing scripts first, and streaming.
