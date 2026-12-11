# Notes for src/model/

This file loads when Claude works under `src/model/`. The root CLAUDE.md has the project-wide rules.

### Head/Tail marks: the second marker system (`model/headstails.rs`)

`Document.head_tail_marks: Vec<usize>` is a list separate from `markers`, for the CDP DISTMORE
family. It is **flat and alternating**: even index = Head, odd index = Tail. This is CDP's own
convention ("the first mark is assumed to be at a Head segment"). Marks store only a position. The
role and the label (`H1`/`T1`/`H2`/`T2`…) come from the index, so inserting a mark in the middle
renumbers the rest with no bookkeeping. Keys: `h` inserts at the cursor, `H` deletes the nearest.
Drag a mark with the mouse to move it. There is no rename (nothing to rename) and there are no jump
keys (`[`/`]` stay with ordinary markers). They render in `theme::HEAD_TAIL_MARKER` (orange) with a
dashed line and labels one row below ordinary marker labels. They differ in both line style and
position, so you can tell the two systems apart without color.

They are **not** saved in the WAV cue chunks. There, every other program, and this one on the next
load, could not tell them from ordinary markers. They are saved in a `<stem>.headstails` sidecar
next to the audio. `save_wav_with` writes it (so all five save paths do) and `load_wav` reads it. The
format is CDP's marklist format: one time in seconds per line. So `distmore` can use the file
directly, and you can edit it by hand. `SECONDS_PRECISION` is set so sample positions round-trip
exactly. Saving with no marks *removes* an existing sidecar (so clearing the marks is kept), but
does not create one when there were never marks. Renaming or deleting the audio also moves or
removes the sidecar (`headstails::rename_sidecar` / `remove_sidecar`, called from
`App::rename_buffer`, `rename_file` and `delete_file`). Before this, both operations changed only
the audio, and the marks were lost on the next load. Both calls are best-effort, like `save`: if the
rename of the audio succeeded, a sidecar failure must not report the rename as failed.

The thirteen DISTMORE processes (`distmore bright` 1-3, `segsbkwd` 1-9, `segszig` 1) declare
`needs_head_tail_marks = true` in the catalog instead of a `required_list` param. Typing times into
a dialog field was unusable for positions in the waveform you are looking at. The eight
per-segment/up-then-down modes of `scramble` (5-8, 11-14) get their "cuts" datafile the same way,
with `head_tail_marks_unpaired = true` added. The file format and argv slot are the same, but a cut
time is just a boundary: every mark counts by itself, one is enough, and Head/Tail roles do not
apply. In both cases no dialog field shows the data, so `App::cdp_params_blocker` shows the shortfall
inline when the dialog opens and dims Preview/Apply. Otherwise Apply would seem to do nothing.
`pipeline` writes the marklist datafile and puts its filename as the positional argument directly
after the outfile. It refuses a run with fewer than `MIN_HEAD_TAIL_PAIRS` (2), with a message that
names the `h` key. Marks arrive through `InputSpec.head_tail_marks`, already filtered to the
selection and rebased to its start (`App::head_tail_marks_within`). CDP gets a temp WAV of the
selection only, so an absolute position would point to the wrong place.

The range comes from `App::cdp_process_range`, **not** `operation_range`. With no selection it is
the whole document, as usual. But for a DISTMORE process whose selection holds fewer than
`MIN_HEAD_TAIL_PAIRS` complete pairs, it widens to the whole document instead of refusing. A
selection that small is almost always an accidental drag (the report: a one-column drag at 10164
samples/column), and a deliberate selection is made around the marks. Only processes that use the
marks get this; all other processes always use a small selection as given. The duration-scaled
defaults of the dialog read the same helper, so the displayed values match what runs.

## Multichannel (30+ channels is a primary case)

**Display.** `channel_pane_rects` shows a window of `viewport::VISIBLE_CHANNELS` (6) panes,
positioned by `Viewport.channel_scroll`, not all channels at once. An even split over 30 channels
gives each pane one row: no centre row for the zero line, and room for one dB mark. Past ~42
channels the panes have zero height. The function returns the *absolute* channel range of its panes,
and the render loop must index `channels`, `waveform_caches` and `graphics_protocols` by that range.
If the cached graphics image state is keyed by pane position, one channel's waveform is painted into
another pane. At six channels or fewer, the split is byte-identical to before and none of this has an
effect. You move the window with the mouse wheel over the waveform or with `,`/`.`/`<`/`>` (plain
keys, because terminals take every double-modifier+arrow).

**Cleanup.** Process ▸ Remove Empty Channels (`commands/remove_channels.rs`, `dsp::channels_below`)
removes channels whose *peak* is below a threshold, default -48 dBFS. It is measured over the whole
file, never the selection. It is one of the two operations that ignore `operation_range` (the other
is Remove DC Offset). `channels_below` compares in the **linear** domain: a silent channel peaks at
0.0, and `linear_to_db` clamps that to -120 dB, so a dB comparison would keep a silent channel
when the threshold is at or below -120 dB.
`RemoveChannelsCommand` is the first operation in the Command/History system that changes the
channel count (the others make a new buffer and so avoid undo). The audio engine, waveform caches
and graphics state already handle this, and `Viewport::clamp_channel_scroll` handles the channel
scroll.

**Splitting.** File ▸ Export Channels (`model/channel_export.rs`) takes a per-channel list of Mono /
Skip / Pair-with-next and writes WAVs named `<stem>_chN.wav` / `<stem>_chN-M.wav`. Numbers are
zero-padded to the source channel count, so a directory listing sorts by channel. Only the upper
channel of a pair stores a value. `is_consumed` derives the lower one, so the two halves cannot
disagree and pairs cannot chain. Markers and head/tail marks are copied unchanged (unlike Export
Regions, the timeline does not change). The dialog is one of two popups whose height is not fixed.
Its scroll position is derived from the selection by `ec_scroll_top` and never stored, so render and
click agree.

**Mixing down.** Process ▸ Mix Multichannel to Stereo (`model/stereo_mix.rs`) is the manual
counterpart of the playback fold. `dsp::Fold` decides automatically how 56 channels sound now. This
command takes a Left / Right / Both / Skip destination and a dB attenuation per channel, and makes a
document.
- Defaults: channel 1 left, channel 2 right, alternating. This is the interleave `Fold` uses, so the
  dialog opens on the routing the file already played through. -6 dB per channel, because unity on
  every channel of a mixdown always clips.
- `Both` costs another `BOTH_LEG_DB` (-3, the usual rounding of the -3.0103 dB half-power point) per
  leg, so centred material is not louder than panned material.
- The optional tanh limiter runs on the *summed* legs, not on each contribution. It is **on by
  default**. This costs a quiet mix nothing, because tanh has unity gain for small signals.
- Its ceiling is an editable field on the same row as the checkbox (the number matters only while
  the box is ticked). Default `dsp::PLAYBACK_CEILING_DB`, so the mix limits where the playback fold
  did.
- `parse_ceiling_db` falls back to that default, not to silence. This is the opposite of
  `parse_gain_db`: a gain is the *signal*, so a loud default would clip; a ceiling is the *bound*, so
  the default bound is the safe choice. Nothing is clamped; a ceiling above 0 dBFS is a deliberate
  "saturate, don't cap".
- Refused below `dsp::DOWNMIX_MIN_CHANNELS` (3). With fewer channels, every routing it can express is
  the identity or something Gain and Mix to Mono do more directly.

The summary line is a **partition** (`stereo_mix::tally`/`MixTally`): its four counts always sum to
the channel count. It first showed per-leg loads, which counted a `Both` channel in each leg. A
six-channel routing then read `L: 4 · R: 4 · 0 dropped`, which looked like a miscount (user report).
`Both` now has its own count. A silenced row counts as `dropped` whatever its destination, so
`dropped` means "silent in the output", not "says Skip".

The dialog is built like Export Channels, not like Mix to Mono, although Mix to Mono is the closer
operation:
- The list **scrolls** (`ms_scroll_top`/`ms_visible_rows`, position derived from `selected`, never
  stored). 30+ channels is its main case, and the Mix to Mono popup, which grows a row per channel,
  runs off the screen long before that.
- **←/→ cycle the destination instead of moving the caret.** This is the one dialog with a
  `TextInput` where they do that. On a thirty-channel file you set the routing thirty times, and you
  type the attenuation beside it only rarely.
- The result is a **new buffer**, like Mix to Mono and Copy to New. The channel count changes, and
  `insert_range` fills any channel the data does not cover from channel 0, so a narrowing splice would
  copy channel 0 over the rest.
- A gain field that does not parse means silence, *not* unity as in Mix to Mono. Unity is the
  loudest value a field can mean, so a typo would be the one result that clips, and a bad row is easy
  to miss in a 56-row dialog.

**CDP's MULTICHANNEL family** (`ProcessDef.input_channels`/`output_channels`/`output_new_buffer`)
was excluded until this was built. The reason, repeated in `catalog_extra.toml`,
`CDP-Release8-TODO.md` and `group.rs`, was that the audio path was stereo-focused. Three things had to
exist first:
- **`input_channels`**: every binary in the family rejects the wrong input width, and neither value
  of `stereo_native` works. `false` splits lanes (it runs a mono→8-channel spatializer once per input
  channel, then reads channel 0 of each result). `true` passes the whole document, which the binary
  refuses.
- **`output_channels`**: OUTCHANS is a *parameter of the run*, so the width is neither the input
  width nor a constant, and `output_is_stereo: bool` could only say "2". Too small a `dest_channels`
  does not give an error; it drops every channel past the last entry.
- **`output_new_buffer`**: every one of these changes the channel count. A splice would rewrite the
  width of the *source* document, and a narrowing splice (`pairex`, 8 in and 2 out) would copy
  channel 0 over the rest (see `insert_range` above). A new buffer is the destination glob-output
  processes already use, reached here by declaration instead of by result count.

`cdp_params_blocker` shows an unsatisfiable width when the dialog opens and dims Apply, the same as
for the DISTMORE marklist. The width belongs to the *selection*, so no field in the dialog shows the
problem. The mono-input members set `requires_simple_wav_input`. The fault there is **one header
field**, not the extensible header: hound writes a mono WAVE_FORMAT_EXTENSIBLE file with
`dwChannelMask = 1` (SPEAKER_FRONT_LEFT), and the same file with mask 4 (FRONT_CENTER) runs without
error. The multichannel- and stereo-input members accept hound's float32 files and do not set it.

Mix to Mono still has no multichannel treatment: its popup grows a row per channel and runs off the
screen past about twenty. Mix Multichannel to Stereo (above) scrolls.

## Large files: RF64 and the streamed read-only mode

Real captures from these rigs are 20-30GB. Two separate things stopped them from opening:

**RF64.** A plain RIFF WAV cannot be larger than 4GB, because the size field is `u32`. Writers use
`RF64`/`BW64` (EBU Tech 3306) instead: the same chunk layout, the affected size fields set to
`0xFFFFFFFF`, and the real 64-bit values in a `ds64` chunk. A recorder reserves a 60-byte `JUNK`
chunk at offset 12 and converts it to `ds64` when the take passes 4GB. At 56ch/48kHz/f32 that is
6min 42s, so most real takes are RF64. `hound` cannot read one: it rejects any file that does not
start with `RIFF`, and its sizes are `u32`. So `model::wavread` replaces hound for **reading**, and
`model::wavwrite` writes RF64 when an output is larger than 4GB. Under 4GB, `save_wav_with` takes
its header from hound and encodes the data a block at a time (`wavwrite::write_hound_compatible`),
byte-identical to hound's own writer (`block_writes_are_byte_identical_to_hound_per_sample_writes`).
hound is also the reference that `wavread` is tested against (`matches_hound_on_every_fixture`).
Replacing a well-tested reader is the risk, and that test reduces it. `model::riff` is the shared
seek-based chunk walk. It never reads audio, and `read_body` refuses anything over 64MB, so no caller
can load a `data` chunk into memory.

**Size.** The working format is f32 for every source depth, so a 30GB f32 file is 30GB in memory.
Playback shares the document's samples instead of copying them (see the audio engine section),
and the pyramid adds ~1/30. `App::load_file` reads the header first (microseconds, no audio read). If
`WavInfo::resident_bytes` is larger than `Config.max_resident_mb` (default 4096, i.e. 4GB), it goes
to `load_file_streaming`: `Document.stream` is set, `channels` stays **empty**, and only the min/max
pyramid is in memory. The empty `channels` is a second safeguard: a code path that does not know
about streaming works on nothing instead of on wrong data.

A streamed buffer is **read-only except for Save As**. An allowlist in `App::handle_action` enforces
this. Every menu entry, toolbar button and key goes through that function, so one check covers all
three. It is an allowlist and not a blocklist, so a command added later is refused until someone
decides otherwise. Editing is refused because every `Command` stores whole sample copies for undo.
Markers and head/tail marks are refused because they would be lost. The refusal names the action
and the size of the buffer, and the waveform title shows `[streamed, read-only]`.

**Playback is on the allowlist.** It was first refused for the same reason as editing:
`AudioEngine::try_new` takes an owned `Vec<Vec<f32>>`, a second full copy. `try_new_streamed` reads
blocks from disk into a bounded ring instead (see the audio engine section). That removes the
memory objection, and the undo objection never applied: playing a file does not write to it.
`engine_for` is the single place where storage decides which engine is built, so no path can give
the empty `channels` of a streamed document to the resident engine (which would play silence).
`after_sample_mutation` skips `audio_changed` for a streamed document for the same reason: the next
read picks up a channel-map edit, and a reload would give the engine nothing.

The same allowlist controls two visible things:
- `Toolbar` shows a fourth command set (`streamed`) when a streamed buffer has waveform focus: Play,
  Save As, Remove Empty Channels, Export Channels. The last three are the only buttons in the app with
  no shortcut. The test `every_toolbar_button_shows_a_shortcut` exempts them, because here clicking
  is the main way to find them. Play keeps `Spc`, because users already know that key and would
  think the mode had removed it.
- `MenuBar.disabled_actions` is filled each frame from `action_allowed_on_streamed_buffer`, so a
  greyed entry and a refused key always agree. Greyed entries still dispatch: the grey says "this
  will not work", and the refusal dialog says why.

**Save As** (`io::save_streamed_wav`) is the exception, because it is the purpose of the mode:
removing 48 empty channels from a 30GB capture is useful only if you can keep the result. It streams
in one pass (`read_all_channels` in, `wavwrite::WavWriter` out), so it never holds the file. It uses
the ordinary depth and dither choice; re-quantizing is shared with `save_wav_with` through
`io::quantize`. Writing over the source is refused (`paths_point_at_the_same_file`): the read handle
is open for the session, so the write would truncate the file it reads from. After the save, the
buffer is bound to the new file by *reloading* it, not by editing `path`. That makes it a real Save
As. The reload goes through `load_file`, so a trimmed take that now fits the budget comes back fully
editable.

**Reads are always small.** `SampleSource` (`model::stream`) is the seam. `Resident` is a plain
subslice with no copy, so an ordinary file renders through the same code as before. `Streamed` reads
windows on demand.

Three things keep this bounded:
1. **A read returns whole interleaved frames.** 64 samples of one channel of a 56-channel file cost
   14KB, not 256 bytes. So the cache holds *raw bytes* per window and decodes lazily, per channel.
   Drawing six panes never pays for a 56-channel decode.
2. **The render walks the visible range once per pane.** A window that cannot span the view is
   loaded again for each pane. `WINDOW_FRAMES` (65536) is sized to span it, and `WINDOW_COUNT` (3)
   keeps a view across a window boundary from evicting its own windows.
3. `STREAMED_EXACT_SPAN` (512) limits the span for which raw samples are read only to make a binned
   answer exact. Those edge scans are `span` apart and stop sharing a window as you zoom out.

Together these reduced a redraw from **505MB to at most one window load**, and to *nothing* when the
view is not moving. The limit is not zero on purpose. Dropping edge scans completely made 11% of
screen cells differ from the same audio loaded resident, because at ~360 samples/column a bin is a
third of a column. With the limit, a streamed render is **cell-for-cell identical** to a resident
one at every zoom. `a_streamed_document_renders_essentially_the_same_as_a_resident_one` checks this,
and `one_streamed_frame_does_not_read_an_absurd_amount` limits the I/O in units of window loads.
Resident sources are never limited, so rendering of an ordinary file cannot change.

`min_max` picks the pyramid level that **minimizes total work** (`span/bin + 2*bin`, minimal near
`sqrt(span/2)`), not the coarsest level whose bins fit. The two costs pull in opposite directions,
and on a deep pyramid the edge scans dominate. At 450k samples per column, the coarsest fitting
level (262144) scans up to 262143 raw samples per edge, where level 1024 scans at most 1024. The
answer is the same for ~1% of the work, and ~100x less work for resident files too.

**Everything that walks the whole file must do it in one pass.** A read gets whole interleaved
frames from disk however many channels you want, so a per-channel loop reads the file once per
channel: 56 passes for 56 channels. The pyramid build (`App::build_streaming_caches`) and Export
Channels (`channel_export::export_streaming`) both walk the source once and feed every consumer from
each block. Export also opens all writers first; reading per output file would be 30GB × 28 pairs =
840GB. `read_all_channels` is the primitive, and there is no per-channel version on purpose. Both
storage modes share `export_streaming` and differ only in a block-reader closure, so the ordinary
Export Channels tests cover the streaming path without a large file.

Remove Empty Channels costs **no** extra I/O. `WaveformCache` records the peak of each channel while
it is built, and `dsp::channels_below_peaks` uses those. Applying it edits
`StreamedSamples.channel_map` (a `Vec<usize>` from logical channel to source channel) and rewrites
nothing; the file is open read-only. So undo is **free**: `RemoveStreamedChannelsCommand` snapshots
the map on execute and restores it on undo, and no sample data is copied. (`RemoveChannelsCommand`,
the resident path, must store the samples of every removed channel. That is a property of the
storage, not of the operation. It stays as is; its undo cost is limited by the resident budget.)
`Action::Undo`/`Redo` are therefore on the read-only allowlist. This is safe because a streamed
buffer's history can hold only that one command: the allowlist refuses every other, and
`load_file_streaming` starts the buffer with a new `History`.

This works because the pyramid covers every **source** channel and is *never* filtered. Everything
keyed by channel goes through `Document::source_channel` (the identity for a resident document). An
earlier version filtered the pyramid together with the map. The two structures then had to stay in
step, or every remaining channel would draw a different channel's waveform. Removing the coupling is
better than documenting it. Memory use is the same: the entries now kept are the ones that were
dropped before.

`rebuild_waveform_caches` **does nothing for a streamed document**, and this is necessary. Such a
document's `channels` is empty, so the rebuild in `after_sample_mutation` would replace a pyramid
that cost ~53s of disk reads with an empty one and blank the waveform. The path could not be reached
while every path to it was refused. Allowing undo made it reachable.

Opening is **synchronous, with a live progress panel** (`render_loading_panel`, driven from inside
the read loop through `pending_cache_build`, which exists because `App::run` owns the `Tui`). Input
is not polled during the build, so keys queue and are handled afterwards. The screen never looks
frozen. There is no peak cache, so this cost is paid on every open. Measured on 30GB/56ch: 53s,
peak RSS 1076MB, which is the size of the pyramid itself (`Builder::with_capacity` avoids two ~500MB
`Vec`s doubling, which costs half as much again). The build is limited by CPU, not I/O, which is why
`wavread::read_into` moves the format match out of its inner loop and iterates with `chunks_exact`.

A file given on the command line is *queued* (`App::queue_open`), not decoded in `main`, so it goes
through the same size check. When `main` decoded it directly, the command line (the main way a
large take is opened) skipped the check. `tools/make_rf64_fixture.py` generates test files
(`--channels`, `--gb`). Its signal varies on a 20-second cycle, so a zoomed-out view has visible
structure, and most of its channels are empty, so Remove Empty Channels has something to find.

## Import and export formats

`io::load_audio` dispatches on extension: `.wav` to `load_wav`, `.flac`/`.aif`/`.aiff` to
symphonia. This routing matters: `load_wav` is the only reader that reads BWF `cue `/`adtl` markers
and `bext`. symphonia is **0.6** (bumped
2026-12-11 with rodio 0.23). rodio is built without its decoders, so shinui has one copy of
symphonia; check `cargo tree -d` if that changes. MP3 is export-only and not in `IMPORT_EXTENSIONS`. The CDP runner still calls `load_wav`
directly.

`App::wav_save_path` gates all three in-place save paths. A buffer loaded from `.flac`/`.aif` has no
path this app can write to, because every save path writes WAV bytes. Save and the Buffers panel
redirect to Save As. Save All skips the buffer and leaves it dirty.

File ▸ Export (`model/export.rs`) writes FLAC (`flacenc`) or CBR MP3 (`mp3lame-encoder`,
**LGPL-2.1+, statically linked**; see `THIRD_PARTY_NOTICES.md`). It is mono/stereo only, and it
blocks a multichannel buffer or a sample rate MP3 does not allow inline, like `cdp_params_blocker`.
`normalize_fixed_blocksize_streaminfo` patches STREAMINFO so that `min_blocksize == max_blocksize`.
flacenc reports the short *final* block as the minimum, and readers use that equality to detect the
blocking strategy. Without the patch, symphonia rejects every frame header, and the app could not
open its own exports unless the length was an exact multiple of the block size. `io::quantize` is
shared by the WAV writer and the FLAC encoder, so they cannot differ.

## Save formats (`model/io.rs`)

`save_wav` writes 32-bit float (the lossless working format, used by quick Save). Save As uses
`save_wav_with`, where the user picks 16/24-bit int (re-quantized, optional TPDF dither,
`DitherRng`) or 32-bit float. Tab cycles the depth and Ctrl+D toggles dither. Resample
(`commands/resample.rs`) is a whole-file windowed-sinc conversion. Changing the rate rebuilds the
audio engine, because the engine captures the rate at construction (`App::after_sample_mutation`
rebuilds instead of reloading when the rate changed).

**Every write is staged (`model/atomic.rs`).** `write_atomically` runs the caller's write against a
staging file next to the target (`.<name>.tui-wave-tmp-<pid>`) and renames it over the target only
when it is complete. It is a sibling file, not in `$TMPDIR`, because `rename` is atomic only within
one filesystem. Before this, `save_wav_with` opened the user's file with `O_TRUNC` and filled it
sample by sample. Quick Save destroyed the original *before* writing the new one, so a full disk or
a crash left a truncated file and nothing to recover.
- The staging file is `sync_all`'d before the rename. Otherwise the rename can reach the disk first
  and publish contents that were never written.
- The permissions of the target are copied, so replacing a 0640 file does not widen it to the umask.
- The staging file is removed on every failure path.
- Marker chunks are appended *inside* the staging window, because `bwf::append_aux_chunks` reopens
  the file it just wrote.

`save_wav_with`, `save_streamed_wav`, both `export.rs` encoders and `Config::save` all use it. Two
results: a cancelled streamed Save As no longer deletes what was already at the target (it deletes
the staging file), and an interrupted `Config::save` can no longer leave a truncated TOML. Before,
`Config::load` silently replaced such a file with defaults and every setting was lost.
`channel_export` is the one writer that still writes final paths directly: it opens N writers at
once, and renaming N files is not atomic anyway, so its remove-on-abort cleanup stays.
