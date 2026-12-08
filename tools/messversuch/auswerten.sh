#!/usr/bin/env bash
# Evaluates a run directory written by run.sh and writes the Markdown report.
#   auswerten.sh <run-dir> [report.md]     (default: tools/messversuch/ergebnis-<date>.md)
# Inputs: phases.tsv, pids.tsv, meta.txt, player.jsonl (wall-player stats), top.log, <phase>.progress.
# Uses the system python3 (Xcode command line tools), stdlib only.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
RUN_DIR="${1:?usage: auswerten.sh <run-dir> [report.md]}"
REPORT="${2:-$HERE/ergebnis-$(date +%Y-%m-%d).md}"
[ -s "$RUN_DIR/phases.tsv" ] || { echo "auswerten.sh: $RUN_DIR/phases.tsv missing or empty" >&2; exit 1; }

python3 - "$RUN_DIR" "$REPORT" <<'PY'
import calendar
import json
import os
import re
import sys
import time

run_dir, report_path = sys.argv[1], sys.argv[2]

def path(name):
    return os.path.join(run_dir, name)

def read_lines(name):
    try:
        with open(path(name), encoding="utf-8", errors="replace") as handle:
            return handle.read().splitlines()
    except FileNotFoundError:
        return []

meta = dict(line.split("=", 1) for line in read_lines("meta.txt") if "=" in line)
phases = []
for line in read_lines("phases.tsv"):
    name, start, end, render = line.split("\t")
    phases.append({"name": name, "start": int(start), "end": int(end), "render": render})
pids = {}
for line in read_lines("pids.tsv"):
    role, pid = line.split("\t")
    pids[role] = pid

# --- wall-player stats (counters cumulative, maxSliceMs per interval) ---
stats = []
for line in read_lines("player.jsonl"):
    try:
        record = json.loads(line)
    except ValueError:
        continue
    if isinstance(record, dict) and "sent" in record and "t" in record:
        record["epoch"] = calendar.timegm(time.strptime(record["t"], "%Y-%m-%dT%H:%M:%SZ"))
        stats.append(record)

def phase_stats(phase):
    # Stats lines come every 5 s: the phase spans from the last line at/before its start to the last
    # line at/before its end (run.sh waits one interval after the last phase).
    inside = [s for s in stats if phase["start"] < s["epoch"] <= phase["end"]]
    before = [s for s in stats if s["epoch"] <= phase["start"]]
    if not inside:
        return None
    base = before[-1] if before else inside[0]
    last = inside[-1]
    delta = {key: last[key] - base[key] for key in ("sent", "repeated", "blackFrames", "skippedFiles")}
    delta["repeatedPct"] = 100.0 * delta["repeated"] / delta["sent"] if delta["sent"] else float("nan")
    delta["maxSliceMs"] = max(float(s.get("maxSliceMs", 0)) for s in inside)
    delta["files"] = sorted({s.get("current") or "(schwarz)" for s in inside})
    return delta

# --- top samples: timestamp line, then "PID COMMAND %CPU MEM" rows ---
timestamp_re = re.compile(r"^\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2}$")
samples = []  # (epoch, {pid: (cpu, mem_mb)})
current = None
for line in read_lines("top.log"):
    if timestamp_re.match(line.strip()):
        current = (time.mktime(time.strptime(line.strip(), "%Y/%m/%d %H:%M:%S")), {})
        samples.append(current)
        continue
    parts = line.split()
    if current is None or len(parts) < 4 or not parts[0].isdigit():
        continue
    try:
        cpu = float(parts[-2])
    except ValueError:
        continue
    mem = parts[-1].rstrip("+-")
    unit = {"K": 1 / 1024, "M": 1, "G": 1024, "B": 1 / 1048576}.get(mem[-1:], None)
    mem_mb = float(mem[:-1]) * unit if unit and mem[:-1].replace(".", "", 1).isdigit() else None
    current[1][parts[0]] = (cpu, mem_mb)
samples = samples[1:]  # first top sample has no CPU delta yet

def cpu_stats(pid, phase):
    if not pid:
        return None
    values = [s[1][pid] for s in samples if phase["start"] < s[0] <= phase["end"] and pid in s[1]]
    if not values:
        return None
    cpus = [v[0] for v in values]
    mems = [v[1] for v in values if v[1] is not None]
    return {"mean": sum(cpus) / len(cpus), "max": max(cpus), "memMax": max(mems) if mems else None, "n": len(cpus)}

def render_speed(phase):
    speeds = []
    for line in read_lines(phase["name"] + ".progress"):
        if line.startswith("speed=") and line.strip() not in ("speed=N/A", "speed="):
            speeds.append(float(line.split("=", 1)[1].rstrip("x")))
    return speeds[-1] if speeds else None

def fmt(value, pattern="{:.1f}", missing="–"):
    return missing if value is None or value != value else pattern.format(value)

rows = []
for phase in phases:
    player = phase_stats(phase)
    rows.append({
        "phase": phase,
        "player": player,
        "playerCpu": cpu_stats(pids.get("player"), phase),
        "ffmpegCpu": cpu_stats(pids.get("ffmpeg-" + phase["name"]), phase),
        "speed": render_speed(phase) if phase["render"] != "none" else None,
    })

lines = []
date = time.strftime("%Y-%m-%d", time.localtime(phases[0]["start"]))
lines.append(f"# Messversuch wall-player – {date}")
lines.append("")
lines.append(f"- Rechner: {meta.get('host', '?')} ({meta.get('model', '?')}, {meta.get('cpu', '?')}), macOS {meta.get('macos', '?')}")
lines.append(f"- Player: `{meta.get('player', '?')}`")
lines.append(f"- Phasenlänge: {meta.get('phaseSeconds', '?')} s, Statistik alle 5 s, CPU per `top` alle 5 s")
raw = os.path.relpath(os.path.abspath(run_dir), os.path.dirname(os.path.abspath(report_path)))
lines.append(f"- Rohdaten: `{raw if not raw.startswith('..') else os.path.abspath(run_dir)}`")
lines.append("")
lines.append("| Phase | Render | sent | repeated | repeated % | Schwarz | übersprungen | maxSliceMs | wall-player CPU Ø/max % | wall-player RAM max | ffmpeg CPU Ø/max % | Render-Speed |")
lines.append("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
for row in rows:
    p, s, pc, fc = row["phase"], row["player"], row["playerCpu"], row["ffmpegCpu"]
    if s is None:
        lines.append(f"| {p['name']} | {p['render']} | keine Statistikzeilen | | | | | | | | | |")
        continue
    lines.append("| {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} |".format(
        p["name"], p["render"], s["sent"], s["repeated"], fmt(s["repeatedPct"], "{:.3f}"),
        s["blackFrames"], s["skippedFiles"], fmt(s["maxSliceMs"], "{:.2f}"),
        f"{fmt(pc['mean'])} / {fmt(pc['max'])}" if pc else "–",
        fmt(pc["memMax"], "{:.0f} MB") if pc else "–",
        f"{fmt(fc['mean'])} / {fmt(fc['max'])}" if fc else "–",
        fmt(row["speed"], "{:.2f}x"),
    ))
lines.append("")

def pct(index):
    if index >= len(rows) or rows[index]["player"] is None:
        return None
    return rows[index]["player"]["repeatedPct"]

phase1, phase2 = pct(0), pct(1)
lines.append("## Akzeptanz")
lines.append("")
if phase1 is None:
    lines.append("- Phase 1: keine Daten.")
else:
    verdict = "erfüllt" if phase1 < 0.1 else "NICHT erfüllt"
    lines.append(f"- Phase 1 (nur Wiedergabe): repeated {phase1:.3f} % – Grenze < 0,1 % **{verdict}**.")
    blacks = rows[0]["player"]["blackFrames"]
    if blacks:
        lines.append(f"  - Achtung: {blacks} Schwarzbild-Ticks in Phase 1 (Datei nicht abspielbar?).")
lines.append("- [ ] Phase 1: keine sichtbaren Ruckler (Sichtprüfung an der Wand)")
lines.append("- [ ] Phase 2: keine sichtbaren Ruckler (Sichtprüfung an der Wand)")
lines.append("- Sync-Foto (`run.sh sync`): Abweichung der Frame-Nummern zwischen WALL-1/2/3: ___ Frames")
lines.append("")
lines.append("## Entscheidung „Sofort rendern“")
lines.append("")
if phase2 is None:
    lines.append("Keine Daten für Phase 2 – keine Entscheidung möglich.")
elif phase2 < 0.5:
    lines.append(f"Phase 2: repeated {phase2:.3f} % < 0,5 %. **„Sofort rendern“ darf neben der Wiedergabe laufen** "
                 "(unter `taskpolicy -b`), sofern die Sichtprüfung Phase 2 keine Ruckler zeigt.")
else:
    lines.append(f"Phase 2: repeated {phase2:.3f} % ≥ 0,5 %. **Worker rendert nur im Nachtfenster**; "
                 "„Sofort rendern“ pausiert die Wiedergabe nicht, sondern rendert gedrosselt (Ansatz in Plan 3 festlegen).")
lines.append("")
lines.append("Phase 3 (ohne `taskpolicy`) ist der Worst Case und nur zum Vergleich.")
lines.append("")

with open(report_path, "w", encoding="utf-8") as handle:
    handle.write("\n".join(lines))
print(f"Bericht: {report_path}")
print("\n".join(lines))
PY
