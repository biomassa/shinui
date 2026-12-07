# Notes for src/ui/

This file loads when Claude works under `src/ui/`. The root CLAUDE.md has the project-wide rules.

### Waveform rendering, viewport, and the min/max cache

`Viewport` holds `samples_per_column`, `scroll_offset` and `amplitude_scale`. It is pure state with
no rendering dependency and is fully unit-testable. `Viewport::zoom` keeps a given sample at the
same terminal column across a zoom change (zoom-to-cursor) instead of re-centering. This keeps
zooming from being disorienting.

The waveform widget always draws the playhead as a bold vertical line
(`waveform::playhead_column`, `theme::PLAYHEAD`) on top of the waveform, at the column that
`document.playhead` maps to. Every code path that moves `playhead` (navigation, playback sync, mouse
seek) calls `viewport.ensure_visible` first, so the line stays on screen. Mouse seek is exempt,
because it computes its target from a visible column. `App::sync_playhead_from_audio` clamps the
position from the audio thread to `total_len - 1`. When a track finishes, the counter can be exactly
`total_len`, which would put the line one column past the right edge.

The top and bottom edges of a bar are almost always at fractional (sub-row) positions. The first
implementation rounded them to whole rows, which lost most of that precision. This matters most for
quiet signals or a zoomed-in bar only 1-2 rows tall. The widget now draws the edge row with a
lower-eighth-block glyph (`▁▂▃▄▅▆▇█`, `waveform::lower_eighth`) sized to the fractional coverage:
- Top edge: the glyph is used directly (a lower-N/8 glyph fills from the bottom up).
- Bottom edge: fg and bg are swapped on the complementary glyph, which fills from the top down.
  The upper-N/8 glyphs exist in Unicode but are in the Legacy Computing Supplement block, which
  many fonts do not have. The swap gives the same result with universal font support.

These are not Nerd Font glyphs. Nerd Font symbols are icons (file types, git status), not fill
levels. Eighth-blocks are standard Unicode and are what terminal sparkline and plot tools use.

**Graphics-mode pane images are cached** (`App.graphics_bases`, `PaneImageKey`). Rasterizing six
panes took 48ms a frame, and during playback the app redraws on every playhead move. So
`waveform_image::rasterize_waveform_base` draws everything except the playhead and marker labels
and is kept while its key is equal; `finish_waveform` draws the playhead and then the labels
(labels stay on top) onto a copy each frame, 0.38ms for six panes. The audio is identified by
`WaveformCache::id`, unique per build, so any edit invalidates the image with no list of edit
sites. Anything new the base draws must go into `PaneImageKey`, or a stale image stays on screen;
`the_pane_base_image_follows_every_change_it_shows` catches that. The `StatefulProtocol` is still
built fresh every frame (see the comment at the call site for the kitty overlay reason), so
encoding still costs ~9ms (kitty) to ~71ms (sixel) per frame.

### Theme (`ui/theme.rs`)

Catppuccin Mocha, limited to the colors in use, with semantic names (`theme::WAVEFORM`,
`theme::SHORTCUT`, etc.). To change a role's color, change it in one place. Keyboard shortcuts in the
menu and toolbar are always `theme::SHORTCUT` (peach) against the label's `theme::CHROME_FG` (text),
so a shortcut never blends into its label. The one exception is a *selected* menu entry: it uses one
highlight color for the whole row. Two light pastel accents together can give low contrast.

The waveform widget renders with min/max downsampling (one min/max pair per terminal column). It
does **not** scan raw samples for this. It reads a `WaveformCache` (`ui/waveform_cache.rs`): a
multi-resolution min/max pyramid (base bins of 64 samples, each higher level 16x smaller than the
one below). It is built once per channel whenever the sample data changes (load, cut, paste, undo,
redo; see `App::rebuild_waveform_caches`). Scanning raw samples on every frame made large files
unusably slow at zoomed-out views: for a multi-minute file, tens of millions of comparisons per
frame. With the cache, render cost is about the screen width, for any file length or zoom level.

Building the cache is a one-time O(n) cost. It is fast in a release build and slower in debug for
very large files (several seconds for a 10-minute stereo file). Use `cargo build --release` for
large files. After the cache exists, the per-keystroke render cost is the same in both profiles.

`Viewport.total_len` is set to the document's sample count every frame (`App::render`).
`ensure_visible` clamps `scroll_offset` so the visible window never goes past end-of-file. Without
this, some scroll/zoom combinations left a blank gap between the right edge of the waveform and the
window border. When the whole file fits in one window, `scroll_offset` is 0, because every nonzero
position would overhang.

### The zero line and the time ruler

Each channel pane draws an amplitude-zero axis (`theme::ZERO_LINE`) across its centre row. Without
it, you cannot see where a zero crossing is. It is a *background* element:
- The text renderer draws a `─` row (`waveform::ZERO_LINE_CHAR`, at `waveform::zero_row`) **before**
  the braille dots.
- The graphics renderer draws a 1px line at `mid_y` (`waveform_image::draw_zero_line`) after the
  selection fill and before the trace.

So the waveform always draws on top of it. A text cell holds only one glyph, so where the trace uses
the centre row, the waveform wins. In practice the axis is visible only in columns past
end-of-file. **Digital silence counts as trace**: a column whose min/max is exactly `(0, 0)` draws
the waveform's own flat line at zero. The original code skipped such columns, so the axis showed
through every silent stretch; on a file with 29.5% exact zeros that was most of it. The graphics
renderer never skipped them, so only text mode was wrong. A silent or empty channel still gets the
axis, because there is no trace to show the centre line.

The time ruler (`ui/widgets/time_ruler.rs`, `Action::ToggleTimeRuler`, View menu, no default key,
saved as `Config.time_ruler`, on by default) is the horizontal counterpart of the dB gutter. It is
one reserved row between the waveform panes and the status bar, inset by the same `DB_GUTTER_WIDTH`,
so a tick is under the column that holds that time. It takes a real row from the waveform height
instead of drawing over it. An overlay would hide a row of signal, or conflict with the graphics-mode
bitmap for that row (the same conflict the marker overlay works around). Tick spacing comes from
`TICK_STEPS_SECONDS`: the smallest round interval that is at least `MIN_TICK_SPACING` columns. So the
ruler steps through minutes, seconds and milliseconds as you zoom, and never uses an interval like
3.7s. Labels have only as many decimals as the interval needs. Ticks are on round *absolute* times,
so scrolling moves the ruler instead of renumbering it.

### Vertical zoom and the dB scale (`ui/widgets/db_scale.rs`)

`Viewport.auto_vertical_zoom` is off by default. Vertical zoom starts at 1.0 (literal amplitude) and
changes only with Shift+Up/Down, or with auto vertical zoom (`Action::ToggleAutoVerticalZoom`, key
`a`). Auto vertical zoom fits `amplitude_scale` to the document's peak (`App::waveform_peak`, from
the `WaveformCache`s) and fits again after every edit while it is on.

Each channel pane has a `DB_GUTTER_WIDTH`-column gutter on the left and right edge (`App::render`)
with a mirrored dB axis (0dB, -3, -6, -12, -18, -24). The marks use the same amplitude-to-row
mapping as the waveform, so they are at the rows where those levels render. The axis is **always
absolute dBFS**: 0dB is full scale (amplitude 1.0), and only `DbScaleWidget.amplitude_scale` places
the marks. When you zoom vertically (manually or with auto zoom on a quiet peak), 0dB goes off the
top, and the visible marks show the true level of the loudest sample on screen. A quiet file with a
-6 dBFS peak, auto-zoomed to fill the pane, shows -6 at the top and no 0dB. The axis is *not*
relative to the peak. `DB_MARKS` is ordered from most to least important. When the pane is too short
for every mark to get its own row, `claimed_rows` in `draw_label` gives the row to the first mark
that lands on it, so a less important mark does not overwrite it.

## The envelope editor's mouse, and the one destructive key

**Shift cannot be used for a mouse gesture here.** xterm and kitty treat Shift+click as a local
text-selection click and do not report it, so the app never gets the event. `Shift+click:delete` was
in the hints for months and never worked (user report). So removing a breakpoint is the *second*
meaning of double-click: on a point it removes the point, anywhere else it adds one
(`ENVELOPE_POINT_HIT_CELLS`, one Chebyshev cell; a breakpoint is drawn at a whole cell, and requiring
an exact hit on a 16-row grid would make removal a matter of luck). Removing the Shift arm from the
press handler also made `Shift+drag:fine move` work. Before, a Shift+press deleted instead of
starting a drag, so you could not start the gesture with Shift held. Shift+drag works only because
the terminal reports the *drag* once the button is down.

**`c` is the one key in this editor that asks first.** It discards the drawn shape and sets the
parameter back to one constant. Nothing can undo that: the editor has no history, and a `Number`
field cannot store a curve. `Confirm::RevertEnvelopeToConstant` was the first confirmation shown
over an open dialog, which needed two new things:
- `render_overlays` draws it **last**. When it was drawn first, the dialog under it painted over the
  question.
- `handle_mouse` returns early while it is shown, so a click cannot edit the points the modal offers
  to discard. `handle_key` already had the matching check.

The same change limited the `s`-means-yes shortcut to the three confirms whose text offers it.
Elsewhere it was a second, hidden yes that could delete a file.

The hint for `Enter` is **done**, not save: Enter writes into the field and closes, and `s` on the
same bar saves a named preset to disk.

## Parameter sliders (`ui/widgets/param_slider.rs`)

Every process parameter with a **closed** range (both bounds finite) has a 15-stop horizontal slider
to the left of its number field, in all three backends. Airwindows declares `[0-1]` on every
parameter and CDP declares real ranges on most of its own. Before sliders, you could reach those
values only by typing a number, after reading the useful range from the label. A parameter bounded
on only one side (Praat's `[>0]`, `[≥20]`, most of that catalog) gets **no** slider: a slider says
its two ends are the parameter's extremes, and there is no correct knob position when one end is
infinite.

It renders as a dotted track with a round knob (`·······●·······`), with the knob in `theme::FOCUS`
on the focused row. These are standard Unicode glyphs, not Nerd Font glyphs, for the same reason as
the waveform's eighth-blocks.

**The value is free; only the knob snaps.** `CELLS` limits what the arrow keys step through. It does
not quantize the parameter: a typed 0.4271 is submitted as 0.4271 and only *drawn* at the nearest
stop. An **integer** range with fewer than 15 values gets one stop per value (`[0-3]` → 4), so every
press changes the number. Stop spacing follows the catalog's `exponential` flag. 85 CDP params set
it, and nothing read it before sliders. Even stops on a 20-20000 Hz range would put thirteen of the
fifteen below 2 kHz.

**Three decimals, and a fixed value column.** A stop lands wherever the arithmetic puts it (one
fifteenth of `[0-1]` is 0.0714285714…), so `param_slider::DECIMALS` rounds it to 3. Three is enough
for every parameter in all three catalogs: the narrowest declared range still has adjacent stops
more than 0.001 apart, so no two stops round to the same number
(`rounding_never_collapses_two_adjacent_stops`). The value column is padded to a reserved width.
Otherwise whatever follows a number (the Airwindows unit, the `(e:envelope)` hint) starts where that
row's number ends, and one long value moves its row out of line with the others (user report, with a
screenshot). A *typed* value longer than the reserved width still overhangs on purpose: nothing may
change what the user typed, so the column gives way.

**Keys.** Left/Right step the slider; Up/Down move between fields. This replaced the old fixed ±1/±0.1
Up/Down nudge, and `cdp_nudge_number` was removed: a fixed step is a different fraction of each
parameter's range, and a stop is the same fraction of all of them. Left/Right used to move the caret
of the number field. Now typing a digit replaces the value (the existing `fresh` flag of `TextInput`,
which a slider step sets again), and Backspace/Home/End still edit in place, so nothing important was
lost. A field without a slider keeps the old Left/Right behavior.

**The focused value is peach, not reverse video.** A row with a slider draws no block cursor.
Left/Right drive the slider and typing replaces the value, so the caret can never leave the end of
the text. The block marked a position that could not move, and it took a reserved column that moved
the row sideways when it got focus. A row *without* a slider keeps the cursor, because there
Left/Right move the caret, and an invisible caret is worse. So the block means exactly "this field
is edited as text".

**Mouse.** Click a track cell to jump to that stop; drag to follow the pointer. Past either end means
that end. A click *outside* the track returns `None` and is not clamped. The columns on either side
hold the range label and the number, and a click on the number that set the maximum would be a trap.

**Geometry is recorded from the render and never recomputed at click time** (`CdpSliderGeometry`,
`cdp_table_drew_sliders`), like `dialog_hints_text`. The click handler has no frame area, and if a
dialog dropped its sliders while the handler still expected them, clicks on the numbers would set
values. The narrow-terminal rule makes this possible: below the width the wider dialog needs, the
slider column is removed and rows render as before. Narrowing the track instead would make one
keypress mean different amounts on different screens. Letting the dialog overhang would clip the
*number*, because the slider is to its left.

**The grid sub-editors have sliders too.** Tab/Shift+Tab now move between columns there, so
Left/Right can drive the slider. The list, table and marker-time editors put a track in each bounded
cell. The **hilite-band** editor is the exception. Its rows have different shapes (which of five
numeric cells is visible depends on that row's bitflags), so inline tracks would be at a different
column on every row and cost ~80 columns. It has one track on its own line under the list, driving
the selected cell. The **envelope/curve editor** has none: it is already a graphical value editor,
and a 1-D slider next to it would be a second, worse control for the same number.

The clamp-to-neighbours logic of every editor (`clamp_cdp_list_entry`, `clamp_cdp_table_cell`,
`clamp_cdp_marker_time_entry`) was moved out of its typed-commit path and is shared with the slider.
A slider step can move a value past its neighbour as easily as typing, and CDP rejects a time list
that is not strictly ascending.

## Stepping back out of a process dialog (`CdpReturn`)

Esc goes back through the CDP dialogs **one level per press**: params → browser → chain editor →
waveform. Before, it closed the whole flow, so picking the wrong process out of 900 cost a reopen
and a new search.

What is kept is a `CdpReturn`: a *description* of the parent (the browser's search text and four
indices, or "the chain editor"), not the parent `Dialog`. There are three reasons, and each one alone
rules out the alternatives:
- `Dialog` is not `Clone`, and a params session must give its parent to a `CdpPending` and also keep
  it, so the flow survives a Preview.
- The browser's `entries` are *derived*: they depend on the search, domain, group and the recents
  file, which a process that just ran has changed. A stored list would be stale.
  `restore_cdp_browser` computes it again and clamps every index against the rebuilt lists.
- It is small. A stored `Dialog` would carry a whole nested session.

It is stored *on the dialog*, not in a stack on `App`, like `PraatPicture.restore`. A parent stored
there is dropped when its dialog is dropped, so no path that closes a form can leave a parent for a
later, unrelated Esc. `cdp_dialog_return` **takes** it, so the second Esc goes up a level instead of
back into the same parent.

Two cases have no `restore`:
- "Recall last process" is the top of its own flow.
- A chain step opened from the editor gives Esc to `resume_after_chain_step_edit`, which also knows
  about the session of a *suspended parent step*. A flat description cannot express that.

Both paths clear `cdp_chain_edit_target` on the way out. Otherwise the next plain browser gets the
chain-mode filtering.

This needed a latent bug fixed first. The Esc handler tested for the picture dialog with
`if let Some(Dialog::PraatPicture { .. }) = self.dialog.take()`. `take()` runs whether or not the
pattern matches, so every Esc emptied `self.dialog` before any later branch could read it. This was
invisible while every later branch also cleared the dialog, and became a problem when one branch
needed to step back.

## Apply to a new buffer (`Ctrl+B` in the params dialog)

`Config.process_new_buffer` (mirrored on `App`) makes Apply in `Dialog::CdpParams` write the result to
a new buffer instead of splicing it. `Ctrl+B` toggles it and saves the config. The key is hardcoded
in `handle_dialog_key` like the dialog's other keys; it is not in `Config.keybindings`, which holds
only global `Action`s. An open dialog takes keys first, so the global Ctrl+B (Technical Fades) does
not conflict.

The state is shown only in the hints bar (`NewBufferHint`), and a click on the hint toggles it
(`HintAction::ToggleNewBuffer`). `App::process_forces_new_buffer` lists the processes that always
write to a new buffer: `output_new_buffer`, `IoKind::None`/`Photo`, and `praat_opens_new_buffer`. For
those the hint is greyed and the key does nothing. CDP glob-output processes also write new buffers,
but that is known only after the run, so they are not greyed. The hint is hidden while
`cdp_chain_edit_target` is set, because a chain has its own `ChainOutput`.

`App::process_writes_new_buffer` is read in all four Apply paths: `tick_cdp`, `tick_praat`,
`tick_airwindows`, and the cached-preview path in `cdp_run`. A new path must read it too. An
Airwindows result in a new buffer keeps its full tail and mixes in no dry audio.

## Preview auditions and how they end (`preview_engine`, `sweep_cdp_preview_audio`)

A process Preview plays its result on `App.cdp_preview_audio`, a second, temporary engine, so it does
not affect what the document is playing. It **loops**, because judging an effect means hearing it
more than once, and one pass over a short selection is not enough.

Because it loops, nothing in the audio ends it, so its *lifetime* is the real design question. It
used to be stopped by an explicit `stop_cdp_preview_audio` on each path out of a dialog. That list
could never be complete: a missed path left the audition playing over the editor, with nothing on
screen to stop it.

Now a preview has a `PreviewOwner` (`Params` or `ChainEditor`), recorded by the one function that
starts a preview (`start_cdp_preview_audio`). `sweep_cdp_preview_audio` runs once per frame from
`App::run` and stops the preview when the owning dialog is not the one on screen. That covers Esc,
Apply by any route, a sub-editor opening over the params, the `CdpRunning` modal of the next job, an
error popup, and any path that just reassigns `self.dialog`, **without changes to those paths**. The
explicit stops are kept, because they silence the preview in the same keypress instead of at the end
of the frame, but nothing depends on them being complete. The decision is the pure function
`preview_owner_on_screen`, so every dialog can be tested against it without an audio device.

It is an **allowlist of two pairings**, so a dialog added later silences a preview instead of
inheriting one. A new dialog with a Preview button must be added explicitly. Recording the owner,
instead of just "a dialog that can preview is open", makes it exact: stepping a params session back
to the chain editor, or opening a different params session, lands on a dialog that can own a
preview, but not *that* preview.

`PraatPicture` is the one documented exception: a picture from a Preview is shown *while* its
audition plays, and the two are judged together. For the same reason it has its own Esc arm before
the generic one.

**`p` is Preview** in both dialogs that have one. In a params form it runs a Preview from the
focused row (not only from the `[Preview]` button). In the chain editor it previews up to the
selected step on a step or parameter row, or the whole chain from any other row. `a` previews the
whole chain from any row. In the params form it follows the same "reject and fall through to typing"
pattern as `s`/`d`/`x`/`b`: `cdp_params_accepts_char` decides, so a focused free-text field and the
preset-name prompt still accept a literal `p`. The renderer asks the *same* function whether to grey
the `p:preview` hint, so the hint cannot promise something the key does not do.
`CDP_PARAMS_MIN_WIDTH` exists for the same reason the chain editor's hints bar wraps to two lines: a
dialog narrower than its hints bar clips the last hint, which is how a missing `Esc:close`/`Es` shows
up.

The sweep also stops a preview when **the parameters have changed**. What loops is the result of
the values the job ran with. After the first edit it no longer matches the dialog, and a loop would
keep playing that stale result for as long as the dialog is open. `preview_still_current` compares
against `CdpPreview.values`, the same cache Apply uses to decide if it can splice without running
again. So "the sound stopped" and "Apply will run again" are always the same condition. It compares
the resulting *values*, not keystrokes, so it covers every way to edit: typing, a slider step, a
cycled choice, a sub-editor commit, a loaded preset.

The Files-panel audition uses the same engine builder but **does not** loop (`audition_engine` vs
`preview_engine`). It follows the highlight while the user browses a directory, so it ends by itself
and does not need to be dismissed. It stops in all three cases where it no longer points at an
entry: the highlight moves, the panel loses focus, or the file is loaded (`load_file` calls
`stop_audition`). "Nothing under the highlight" is its **own** arm in `tick_audition`, before the
arm that compares against the old target, because that comparison cannot express it: with nothing
queued, the old pending target and the new target are both `None`, which read as "already on target"
and left a playing audition running when focus left the panel.
