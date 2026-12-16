"""3. Export (B)."""
import re
import time
from pathlib import Path

import app
import helpers_s01_04 as h
from harness import check, eq, has

PROFILE = "s03"
MANUAL = {
    ("3", "**Open the exports in another player.**"): "needs another program and your ears",
}


def setup(s):
    h.fix()


def start_export(s, target: Path):
    s.dialogs()
    s.answer(str(target))
    app.menu(s, "File", "Export…")
    return h.modal(s, "Export")


@check("3", "File ▸ Export…: FLAC (Depth 16/24) or MP3 (Bitrate 128–320).")
def export_file(s):
    h.close_all(s)
    p = h.work(h.fix()["stereo24"], "ex.wav")
    h.open_path(s, p)
    start_export(s, p.parent / "ex")
    log = [x for x in s.dialogs() if x["kind"] == "save"]
    eq([f["name"] for f in log[0]["options"]["filters"]], ["FLAC", "MP3"], "dialog filters")
    eq(h.seg_labels(s, "Depth"), ["16-bit", "24-bit"], "FLAC Depth")
    eq(s.text('.modal-card[aria-label="Export"] .modal-file'), "ex.flac", ".flac added")
    for bits in (16, 24):
        if bits == 16:
            h.modal_button(s, "16-bit", "Export").click()
        else:
            start_export(s, p.parent / "ex24.flac")
            h.modal_button(s, "24-bit", "Export").click()
        h.modal_button(s, "Export", "Export").click()
        out = p.parent / ("ex.flac" if bits == 16 else "ex24.flac")
        s.wait(lambda: out.exists() and not s.exists('.modal-card[aria-label="Export"]'), 15, f"{out.name} not written")
        eq(h.flac_bits(out), bits, f"{out.name} depth")
        pr = h.probe(out)
        eq((pr["channels"], pr["rate"]), (2, 48000), out.name)
    # MP3
    start_export(s, p.parent / "ex.mp3")
    eq(h.seg_labels(s, "Bitrate"), ["128 kbps", "160 kbps", "192 kbps", "256 kbps", "320 kbps"], "MP3 Bitrate")
    h.modal_button(s, "128 kbps", "Export").click()
    h.modal_button(s, "Export", "Export").click()
    out = p.parent / "ex.mp3"
    s.wait(lambda: out.exists() and not s.exists('.modal-card[aria-label="Export"]'), 20, "mp3 not written")
    pr = h.probe(out)
    eq(pr["codec"], "mp3", "codec")
    assert 110_000 < pr["bit_rate"] < 145_000, f"bitrate {pr['bit_rate']}"


@check("3", "A file with more than 2 channels, or an MP3-illegal rate")
def export_blocked(s):
    h.close_all(s)
    seen = {}
    for key, ext in (("quad", "mp3"), ("odd_rate", "mp3"), ("quad", "flac")):
        p = h.work(h.fix()[key])
        h.open_path(s, p)
        start_export(s, p.parent / f"x.{ext}")
        time.sleep(0.5)
        reason = s.text('.modal-card[aria-label="Export"] .export-reason')
        btn = s.by_text("Export", '.modal-card[aria-label="Export"] .modal-buttons button', exact=True)
        seen[f"{key}.{ext}"] = reason
        if ext == "mp3":
            assert reason, f"{key} as MP3: no reason shown"
            assert btn is None, f"{key} as MP3: Export still offered"
        h.modal_button(s, "Cancel", "Export").click()
        h.close_all(s)
    has(seen["quad.mp3"].lower(), "channel", "reason for 4 channels")
    has(seen["odd_rate.mp3"], "96", "reason for 96 kHz")


@check("3", "Export Regions… (Ctrl+Shift+E) is greyed without markers.")
def regions_greyed(s):
    h.close_all(s)
    h.open_path(s, h.work(h.fix()["stereo"]))
    it = app.menu_item(s, "File", "Export Regions…")
    eq((it["enabled"], it["keys"]), (False, "Ctrl+Shift+E"), "without markers")
    h.open_path(s, h.work(h.fix()["markers"]))
    assert app.menu_item(s, "File", "Export Regions…")["enabled"], "not enabled with markers"


def open_regions(s, p):
    h.close_all(s)
    h.open_path(s, p)
    app.focus_wave(s)
    s.key("ctrl+shift+e")
    return h.modal(s, "Export Regions")


@check("3", "Export Regions shows Folder, Subfolder")
def regions_fields(s):
    p = h.work(h.fix()["markers"])
    open_regions(s, p)
    labels = s.js("""const c=document.querySelector('.modal-card[aria-label="Export Regions"]');
        return [...c.querySelectorAll('.prm-label span, .prm-check')].map(e=>e.innerText.trim())""")
    for x in ("Folder", "Subfolder", "Base name", "Depth", "Dither", "Limit length (ms)", "Normalize (dBFS)", "Fade in (ms)", "Fade out (ms)"):
        has(labels, x, "fields")
    eq(s.text('.modal-card[aria-label="Export Regions"] .export-folder'), str(p.parent), "Folder starts at the file's folder")
    h.modal_button(s, "Cancel", "Export Regions").click()


def fill(s, label, text):
    el = s.find(f'.modal-card input[aria-label="{label}"]')
    el.click()
    s.key("ctrl+a")
    s.type(text)


@check("3", "Export Regions summary:")
def regions_summary(s):
    p = h.work(h.fix()["markers"])
    open_regions(s, p)
    fill(s, "Subfolder", "regs")
    fill(s, "Base name", "part")
    time.sleep(0.5)
    summ = s.text('.modal-card[aria-label="Export Regions"] .modal-file')
    m = re.fullmatch(r"(\d+) regions → part-001\.wav … part-(\d{3})\.wav", summ)
    assert m and int(m.group(1)) == int(m.group(2)), f"summary {summ!r}"
    n = int(m.group(1))
    h.modal_button(s, "Export", "Export Regions").click()
    d = p.parent / "regs"
    s.wait(lambda: d.exists() and len(list(d.glob("part-*.wav"))) == n, 15, "regions not written")
    eq(sorted(x.name for x in d.iterdir()), [f"part-{i:03}.wav" for i in range(1, n + 1)], "files")
    assert n >= 3, f"only {n} regions for 3 markers"


@check("3", "Export Channels…: rows \"Ch n\"")
def channels_rows(s):
    h.close_all(s)
    h.open_path(s, h.work(h.fix()["quad"]))
    app.menu(s, "File", "Export Channels…")
    h.modal(s, "Export Channels")
    time.sleep(0.4)
    eq(s.texts('.modal-card[aria-label="Export Channels"] .builtin-ch'), ["Ch 1", "Ch 2", "Ch 3", "Ch 4"], "rows")
    for i in range(1, 5):
        eq(h.seg_labels(s, f"Ch {i}"), ["Mono", "Skip", "Pair with next"], f"Ch {i} choices")
    h.modal_button(s, "Cancel", "Export Channels").click()


def export_channels(s, p, sub):
    app.menu(s, "File", "Export Channels…")
    h.modal(s, "Export Channels")
    time.sleep(0.4)
    fill(s, "Subfolder", sub)
    # Ch 1 pairs with Ch 2, Ch 3 skipped, Ch 4 mono
    s.find('.modal-card .seg[aria-label="Ch 1"] button:nth-child(3)').click()
    s.find('.modal-card .seg[aria-label="Ch 3"] button:nth-child(2)').click()
    h.modal_button(s, "Export", "Export Channels").click()


@check("3", "Existing files → \"<n> files already exist in <folder>. Replace them?\".")
def channels_replace(s):
    h.close_all(s)
    p = h.work(h.fix()["quad"], "q.wav")
    h.open_path(s, p)
    d = p.parent / "chs"
    export_channels(s, p, "chs")
    s.wait(lambda: d.exists() and len(list(d.iterdir())) == 2, 10, "channels not written")
    eq(sorted(x.name for x in d.iterdir()), ["q_ch1-2.wav", "q_ch4.wav"], "files")
    eq(h.wav_info(d / "q_ch1-2.wav")["channels"], 2, "pair is stereo")
    eq(h.wav_info(d / "q_ch4.wav")["channels"], 1, "mono")
    m0 = (d / "q_ch4.wav").stat().st_mtime_ns
    s.dialogs()
    s.answer(False)
    export_channels(s, p, "chs")
    time.sleep(1)
    log = [x for x in s.dialogs() if x["kind"] == "ask"]
    eq([x["message"] for x in log], [f"2 files already exist in {d}. Replace them?"], "question")
    eq((log[0]["options"]["okLabel"], log[0]["options"]["cancelLabel"]), ("Replace", "Cancel"), "buttons")
    eq((d / "q_ch4.wav").stat().st_mtime_ns, m0, "Cancel replaced the files")
    if s.exists('.modal-card[aria-label="Export Channels"]'):
        h.modal_button(s, "Cancel", "Export Channels").click()
    s.answer(True)
    export_channels(s, p, "chs")
    s.wait(lambda: (d / "q_ch4.wav").stat().st_mtime_ns != m0, 10, "Replace didn't write")


@check("3", "When done: status bar \"Exported …\".")
def exported_note(s):
    h.close_all(s)
    p = h.work(h.fix()["stereo"], "n.wav")
    h.open_path(s, p)
    start_export(s, p.parent / "n.flac")
    h.modal_button(s, "Export", "Export").click()
    s.wait(lambda: "Exported n.flac" in h.status(s), 10, f"status: {h.status(s)!r}")
    app.menu(s, "File", "Export Channels…")
    h.modal(s, "Export Channels")
    time.sleep(0.3)
    fill(s, "Subfolder", "c")
    h.modal_button(s, "Export", "Export Channels").click()
    s.wait(lambda: re.search(rf"Exported \d+ files? to {re.escape(str(p.parent))}/c", h.status(s)), 10, f"status: {h.status(s)!r}")
