# shinui

shinui is a desktop audio editor with a node patcher. It runs the processes of three sound
tools: CDP, Praat (with the praatAudioTools scripts) and Airwindows. You get about 1,480
processes in one window, each with a form, a preview and undo.

shinui is the GUI successor to [tui-wave](https://github.com/biomassa/tui-wave), a terminal
audio editor by the same author.

![The editor](docs/images/editor.png)

## Features

**Editor**

- Open WAV, FLAC and AIFF files. Record from an input.
- Cut, copy, paste and undo. Markers, head and tail marks, transients, snap to zero crossings.
- Process a selection, or the whole file, from the Process menu. Each process has a form with
  the settings of its tool, a preview, and presets.
- Extract pitch curves and formant data, and give them to the processes that use them. You
  can edit a pitch curve.
- Export to WAV, FLAC or MP3, also by region or by channel.

**Node window** (Process ▸ Node window, Ctrl+Shift+N, or the Nodes button)

- Connect processes with cables. Connect a CDP process to a Praat script and an Airwindows
  effect in one patch.
- Spectral and audio parts connect without extra work: shinui adds the Analyse and
  Resynthesise steps.
- Drive a setting with an Envelope curve. Show Praat drawings in Picture nodes.
- Listen at any node. Render to a new file, over the selection, or to a file on disk.
- Results stay in a cache, so a change renders only the nodes after it.

**General**

- 20 color themes, and theme files that a desktop tool such as Noctalia can write.
- One keyboard-shortcut list, shown at the bottom of the window. Every key can be changed in
  Settings.

![The node window](docs/images/node-window.png)

## Installation

shinui runs on Linux (x86_64) and macOS (Apple Silicon and Intel). You can install a release,
or build shinui from source.

### From a release

Each [release](https://github.com/biomassa/shinui/releases) has a ready-made build of shinui for
each system, with CDP included. Install the latest release with this command:

```bash
curl -fsSL https://github.com/biomassa/shinui/releases/latest/download/install-shinui.sh | bash
```

The command gets the archive for your computer and runs its install script. On Linux, it asks
first if you want the AppImage, which has the WebKitGTK libraries inside.

You can also do the steps yourself:

1. Download the archive for your system from the release page.
2. Unpack the archive.
3. In the unpacked folder, run `./install.sh`.

The install script puts shinui, CDP and the praatAudioTools scripts in `~/.local/share/shinui`.
On Linux, it adds `shinui` to `~/.local/bin` and to the app menu. On macOS, it puts
`shinui.app` in `~/Applications`. Then it does the same Praat, Python and theme steps as the
source install. It asks before it installs something.

The macOS builds are not signed. The install script removes the quarantine flag, so macOS opens
the app. If you use the `.dmg` file instead, right-click `shinui.app` and choose Open the first
time.

To update, install the new release in the same way. To remove shinui, run
`./install.sh --uninstall` from the unpacked folder.

### From source

1. Get the source:

   ```bash
   git clone https://github.com/biomassa/shinui.git
   ```

2. Go into the folder:

   ```bash
   cd shinui
   ```

3. Start the install script:

   ```bash
   ./install.sh
   ```

The script does these steps:

- It gets the praatAudioTools and airwin2rack submodules.
- It installs Rust, the system libraries for the build, and Bun or npm.
- It installs Praat, and builds CDP into `~/cdp` (or uses a folder that you give).
- It makes a Python environment for the Praat scripts that use Python. The large libraries are
  optional.
- It makes the theme folder `~/.config/shinui/themes`.
- It builds shinui. On Linux, it adds `shinui` to `~/.local/bin` and to the app menu. On macOS,
  it puts `shinui.app` in `~/Applications`.

The build uses half of your processor cores. Use `--fast` to use all of them. Other options:
`--yes` (answer yes to each question), `--dry-run` (show the steps, change nothing),
`--no-build`, `--rebuild` and `--uninstall`. Run `./install.sh --help` for the full list.

To update shinui, get the new source with `git pull`, then run `./install.sh` again.

## Documentation

- [Themes and theme files](docs/THEMES.md)
- [All features, step by step](docs/TEST-CHECKLIST.md): the checklist that we use to test
  shinui. It also shows how each feature works.
- [Third-party notices](THIRD_PARTY_NOTICES.md): the full license texts.

## Credits

shinui runs the work of these people and projects. Thank you.

- **[CDP](https://www.composersdesktop.com)** (Composers Desktop Project), by Andrew Bentley,
  Archer Endrich, Richard Orton, Trevor Wishart and contributors. LGPL-2.1 or later.
- **[Spaghetti CDP](https://github.com/GnOhm-Labs/spaghetti-cdp)**, by GnOhm-Labs: fixes to the
  CDP programs. LGPL-2.1.
- **[Praat](https://www.praat.org)**, by Paul Boersma and David Weenink, University of
  Amsterdam. GPL-3.0 or later.
- **[praatAudioTools](https://github.com/ShaiCohen-ops/Praat-plugin_AudioTools)**, by Shai
  Cohen: the Praat scripts. MIT.
- **[Airwindows](https://www.airwindows.com)**, by Chris Johnson: the effects. MIT.
- **[airwin2rack](https://github.com/baconpaul/airwin2rack)** (Airwindows Consolidated), by
  Paul Walker: the Airwindows source that shinui compiles. MIT.
- **[SoundThread](https://github.com/j-p-higgins/SoundThread)**, by Jonathan Higgins: the CDP
  process descriptions, and the idea of a node patcher for CDP. MIT.
- **[LAME](https://lame.sourceforge.io)**: MP3 export. LGPL-2.1 or later.
- **[Symphonia](https://github.com/pdeljanov/Symphonia)** (MPL-2.0),
  **[flacenc](https://crates.io/crates/flacenc)** (Apache-2.0) and
  **[hound](https://github.com/ruuda/hound)** (Apache-2.0): audio file reading and writing.
- **[Tauri](https://tauri.app)** (MIT or Apache-2.0), **[SolidJS](https://www.solidjs.com)**
  (MIT) and **[Lucide](https://lucide.dev)** (ISC): the app frame, the interface and the icons.
- **[Catppuccin](https://catppuccin.com)** (MIT), **[tideui](https://github.com/allisonhere/tideui)**
  by Allie Bayless (MIT) and **[Everforest](https://github.com/sainnhe/everforest)** by sainnhe
  (MIT): the theme colors.

CDP and Praat are separate programs. shinui starts them, but does not include their code.

## License

shinui is free software under the [MIT license](LICENSE).
