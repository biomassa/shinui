# Notes for src/audio/

This file loads when Claude works under `src/audio/`. The root CLAUDE.md has the project-wide rules.

### Audio engine (`audio/engine.rs`, `audio/source.rs`, `audio/stream_source.rs`)

A dedicated thread owns the rodio `Player`/mixer for the life of the engine. The UI thread only
sends fire-and-forget commands over a `crossbeam_channel` (`Play`/`Pause`/`Stop`/`Seek`/`Reload`).
Once per redraw tick it reads a lock-free `Arc<AtomicUsize>` for the playback position. Neither
side blocks the other. `DocumentSource::next()` increments that atomic for each sample it yields.
This gives sample-accurate playhead sync without a channel round-trip per frame. A source that is
already playing keeps the data it captured when it started.

**The document's engine holds the audio only while it plays** (`AudioEngine::try_new_lazy`,
built by `engine_for`). It used to hold a second full copy for its whole life and get a new one on
every edit, so a 4GB buffer cost 8GB with nothing playing. Now `handle_playback_action` calls
`load_if_needed` just before Play, and `after_sample_mutation` calls `audio_changed`: while
playing, that sends the new audio (so a Seek plays it); otherwise it drops the engine's handle.
Neither copies: `Document.channels` is a copy-on-write `Channels` (an `Arc`), and the engine gets
`Channels::shared`. An edit made while the engine holds the handle copies the document once,
inside `Arc::make_mut`. Pause clears the player and drops the handle too; every resume is a fresh
Play. When playback ends by itself, `App::run` calls `release_if_finished` each frame, which drops
the handle once it has seen
playback running and then stopped. The engine thread ignores a
drop while a source is still queued, because a Play sent just before an edit may not have been
handled yet. Preview and audition engines are built with their audio (`try_new`) and keep it.

`AudioEngine::try_new` probes the device and returns `None` on failure. Playback is optional; you
can view and edit a waveform without it. The probe turns off `log_on_drop` on the rodio sink.
Otherwise the dropped probe prints a warning to stderr and corrupts the raw-mode terminal.

**The stereo fold-down (`dsp::Fold`).** A document with 3 or more channels is not sent to the
device as-is. Different mixers do different things with 56 channels on a 2-channel device (drop,
wrap, refuse), so the fold happens here and gives the same result everywhere. Odd-numbered channels
(even *indices*) sum into the left leg and even-numbered channels into the right. Each leg is
scaled by `1/√n` and then goes through a **tanh soft limiter at -1 dBFS** (`dsp::tanh_limit`). The
gain is applied *before* the limiter, so the limiter is not over-driven and stays transparent.

**`n` counts channels that carry signal, not channel slots** (`Fold::from_peaks`, threshold
`FOLD_ACTIVE_PEAK_DB` = -48 dBFS, the same value Remove Empty Channels uses by default). These files
are mostly empty; a 56-channel rig often has 48 dead inputs. A divisor that counted slots would
attenuate every 56-channel take by 14.5 dB, whether it has 6 live channels or 56. The audio would
be almost inaudible, and the limiter would never engage. When the divisor counts contributors, a
sparse take stays at a usable level, and a dense take goes from ~18 dB into the limiter to ~6. The
divisor is √n, not n, because separately-miked sources are mostly uncorrelated and sum as √n.
Correlated material can go above that, and the limiter catches it.

1- and 2-channel documents are **not** folded, scaled or limited. Their playback path is
byte-identical to the path before the fold existed, so the fold cannot change how an ordinary file
sounds. `dsp::playback_channels` is the only place that states the threshold. Every source asks it
what to emit and what to announce to rodio, so a source cannot emit a channel count different from
the count it declared.

**Where the gains come from.** `App::active_document_fold` reads the peaks that `WaveformCache`
recorded when it built the pyramid. This costs **no** extra pass over the audio. Remove Empty
Channels uses the same data, which is why it works on a 30GB streamed file with no I/O. Peaks are
looked up through `Document::source_channel`, because the pyramid covers every *source* channel and
is never filtered. If you index it by screen position on a buffer with removed channels, a leg gets
weighted by peaks of channels that no longer play. `refresh_fold_gains` sends the gains to the
engine from the three places where peaks can change:
- `rebuild_waveform_caches` (every load and every edit end here),
- `build_streaming_caches` (the peaks of a streamed buffer exist only after its 53-second read, so
  the engine plays at unity until then and playback does not wait),
- `rebuild_audio`.

The audition and CDP-preview engines have no pyramid. They use `Fold::from_channels`, which measures
its own peaks in one pass. A source captures its fold at construction, the same as its sample data,
so a gain change does not alter a pass that is already playing.

**Streamed playback (`audio/stream_source.rs`).** A disk-backed document has no `Vec<Vec<f32>>` to
give the mixer. `AudioEngine::try_new_streamed` takes the `Arc<StreamedSamples>` handle, and each
`Play`/`Seek` starts a **reader thread**. The thread reads `BLOCK_FRAMES` at a time through
`read_all_channels`, folds each block with the same `dsp::playback_block` the resident path uses,
and pushes the result into a **bounded** ring (`RING_BLOCKS`, ~2s / ~786KB of folded stereo). The
mixer only moves samples out of memory. Both parts are necessary:
- A read inside `next()` would put a ~1.8MB blocking disk read on the audio callback, and would
  compete with the render path for the file handle on every frame.
- An unbounded queue would let a 30GB file slowly buffer itself into RAM. The ring size does not
  depend on file length or channel count.

Each block carries its own `start_frame`, so the playhead follows a loop wrap exactly without a
second copy of the wrap logic. The engine cancels the old reader *before* `player.clear()`
(`StreamedSource::stop_handle`). rodio decides when a cleared source is dropped, and until then the
old reader would compete for the same handle.
