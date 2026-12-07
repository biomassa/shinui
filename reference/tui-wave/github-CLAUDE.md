# Notes for .github/

This file loads when Claude works under `.github/`. The root CLAUDE.md has the project-wide rules.

## Packaging

Five release artifacts (`.github/workflows/release.yml`): two macOS tarballs, `.deb`, `.rpm`, and
`setup-environment.sh` standalone. None of them includes a *separate* tool. Praat, CDP and the
praatAudioTools scripts are separate installs, and a package that claimed to include them would be
wrong. Airwindows is compiled *into* the binary, not shipped beside it. That is why
`THIRD_PARTY_NOTICES.md` has a "statically linked and redistributed" section that CDP and Praat do
not need.

Two consequences for the packages:
- The binary needs the **C++ runtime**. cargo-deb's `$auto` would find it, but the `depends` line
  names `libstdc++6` explicitly anyway (same reasoning as the ALSA alternation). cargo-generate-rpm
  resolves nothing by itself; without the entry, the package installs and then fails to start.
- CI checks out `submodules: true`, **not** `recursive`. airwin2rack has its own submodules that
  nothing here uses, and recursing would clone hundreds of megabytes in each of the five jobs.

A release takes about 25 minutes, not the 2-3 minutes before Airwindows. The cost is the C++ compile
in the two macOS jobs.

`setup-environment.sh` clones praatAudioTools at the commit the built-in catalog was generated from.
The pin matters: Praat fills a script's form by position, so a checkout at a different commit gives
plausible, wrong audio instead of an error.

**Linux and macOS only; Windows is not a target.** The Windows terminal cannot give this program the
graphics-protocol image output or the mouse reporting the editor depends on, and the waveform editor
is not useful without them. A Windows `.zip` (with the scripts next to `tui-wave.exe`, because
Windows has no bash for the setup script) shipped in 2.6.0–2.6.5 and was withdrawn. Nothing
platform-conditional is left: `config::config_home` uses `XDG_CONFIG_HOME`, then `$HOME/.config`;
`prepare_prefs_dir` creates a plain Unix symlink; and the CDP runner joins a bare `bin` name with no
extension logic.

`config::default_praat_audiotools_dir` walks up from the executable to find
`third_party/praat-audiotools`. This is how a `cargo run` build finds the scripts.
`a_checkout_beside_the_executable_validates` checks that walk, and checks that
`validate_audiotools_dir` needs only `Distortion/` and `Reverb/`, not every category directory.

**Four scripts collide on a case-insensitive filesystem** (APFS on a stock Mac). praatAudioTools has
four pairs in the same directory that differ only in case (`DYNAMIC_FORMANT_SWEEPER.praat` /
`Dynamic_Formant_Sweeper.praat`, `Stereo_Shimmer` / `stereo_shimmer`, `Paulstretch` / `paulstretch`,
`Recomposer` / `recomposer`), and such a volume keeps one of each. This is not caused by packaging:
`git clone` gives the same result, however the scripts arrive. Both members of every pair are live
catalog entries and lookup ignores case, so the four missing scripts resolve to their twin's file
and **run the wrong script** instead of failing. Praat fills a form by position, so the result is
plausible, wrong audio. Removing both members of each pair would give an honest "script not found"
instead, and was rejected: the four `(2)` entries that remain are real processes, and a
case-sensitive volume (or Linux) runs all eight correctly. The *Known issues* section of the README
names all four.
