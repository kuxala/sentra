"""Render a reference-talk study guide (HTML, print → PDF) from study JSON.

Usage:
  python3 study_page.py <study.json> <frames_dir> <video_url> <out.html> [title]

The JSON comes from the dev-deck "study a reference talk" step (see SKILL.md). Frames are embedded as base64 so the
HTML is self-contained and prints cleanly. Every slide links to its exact moment in the video (&t=<seconds>s), so the
reader hears the original delivery instead of reading a transcript.
"""

from __future__ import annotations

import base64
import html
import json
import sys
from pathlib import Path


def clock(seconds: float) -> str:
    whole = int(seconds)
    return f"{whole // 60}:{whole % 60:02d}"


def embed(frames_dir: Path, name: str | None) -> str:
    if not name:
        return ""
    path = frames_dir / name
    if not path.is_file():
        return ""
    data = base64.b64encode(path.read_bytes()).decode("ascii")
    return f'<img src="data:image/jpeg;base64,{data}" alt="">'


def text(value: object) -> str:
    return html.escape(str(value)) if value else ""


CSS = """
:root { --ink:#18181b; --ink2:#52525b; --muted:#a1a1aa; --line:#e4e4e7; --soft:#f6f6f4; --accent:#e5512c; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { background: #fff; color: var(--ink); font: 400 14px/1.55 'Inter', system-ui, sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 48px 32px; }
h1 { font: 700 40px/1.05 'Inter Tight', 'Inter', system-ui, sans-serif; letter-spacing: -0.03em; margin: 6px 0 8px; }
h2 { break-after: avoid; font: 700 22px/1.2 'Inter Tight', 'Inter', system-ui, sans-serif; letter-spacing: -0.02em; margin: 34px 0 12px; }
.eyebrow, .label, header.slide-head { font: 500 10.5px/1 ui-monospace, 'JetBrains Mono', monospace; letter-spacing: .16em; text-transform: uppercase; color: var(--muted); }
.eyebrow { color: var(--accent); }
.sub { color: var(--ink2); }
.note { margin: 14px 0; padding: 12px 16px; background: var(--soft); border-left: 3px solid var(--accent); color: var(--ink2); font-size: 13px; }
ul.list { margin: 6px 0 0 18px; } ul.list li { margin-bottom: 6px; } ul.list li::marker { color: var(--accent); }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
table { width: 100%; border-collapse: collapse; font-size: 12.5px; margin-top: 8px; }
th { text-align: left; font: 500 10px ui-monospace, monospace; letter-spacing: .12em; text-transform: uppercase; color: var(--muted); padding: 6px 8px; border-bottom: 1px solid var(--ink); }
td { padding: 6px 8px; border-bottom: 1px solid var(--line); color: var(--ink2); vertical-align: top; }
td:first-child { font-family: ui-monospace, monospace; color: var(--accent); }
a { color: inherit; }
article { break-inside: avoid; border-top: 2px solid var(--ink); padding: 14px 0 26px; }
header.slide-head { display: flex; gap: 14px; align-items: baseline; margin-bottom: 12px; }
header.slide-head .n { color: var(--accent); font-size: 13px; }
header.slide-head .title { color: var(--ink); }
header.slide-head a { margin-left: auto; color: var(--accent); text-decoration: none; }
.body { display: grid; grid-template-columns: 320px 1fr; gap: 22px; }
.frame img { width: 320px; border-radius: 4px; border: 1px solid var(--line); display: block; }
.meta { margin-top: 8px; font: 500 11px ui-monospace, monospace; color: var(--muted); }
.block { margin-bottom: 10px; }
.block .label { display: block; margin-bottom: 4px; }
.said { font: 400 15.5px/1.5 Georgia, serif; color: var(--ink); }
blockquote { margin-top: 6px; padding-left: 12px; border-left: 2px solid var(--accent); font: italic 15px/1.45 Georgia, serif; color: var(--ink); }
.adapt { padding: 8px 12px; background: var(--soft); }
.watch { color: #b45309; }
.better { font: 400 15px/1.45 Georgia, serif; color: var(--ink); padding: 8px 12px; border-left: 3px solid #059669; background: #f0fdf7; }
@page { size: A4; margin: 14mm 12mm; }
@media print { main { padding: 0; max-width: none; } }
"""


def render(study: dict, frames_dir: Path, video: str, title: str) -> str:
    overview = study.get("overview", {})
    slides = study.get("slides", [])
    separator = "&" if "?" in video else "?"

    def link(seconds: float) -> str:
        return f"{video}{separator}t={int(seconds)}s"

    rows = "".join(
        f"<tr><td>{s['n']:02d}</td><td>{text(s.get('slideTitle'))}</td><td>{text(s.get('layout'))}</td>"
        f"<td>{text(s.get('transition'))}</td><td><a href=\"{link(s['start'])}\">{clock(s['start'])}</a></td>"
        f"<td>{int(s['end'] - s['start'])}s</td></tr>"
        for s in slides
    )

    def items(key: str) -> str:
        return "".join(f"<li>{text(item)}</li>" for item in overview.get(key, []))

    blocks = []
    for s in slides:
        quote = f"<blockquote>“{text(s['quote'])}”</blockquote>" if s.get("quote") else ""
        watch = f'<div class="block watch"><span class="label">Delivery: watch out</span>{text(s["watchOut"])}</div>' if s.get("watchOut") else ""
        visual = f'<div class="block"><span class="label">Visual to copy</span>{text(s["visual"])}</div>' if s.get("visual") else ""
        copy_fix = f'<div class="block"><span class="label">Copy problem</span>{text(s["copyFix"])}</div>' if s.get("copyFix") else ""
        better = f'<div class="block better"><span class="label">Say this instead</span>“{text(s["better"])}”</div>' if s.get("better") else ""
        blocks.append(f"""
<article>
  <header class="slide-head"><span class="n">{s['n']:02d}</span><span class="title">{text(s.get('slideTitle'))}</span>
    <span>{text(s.get('section'))}</span><a href="{link(s['start'])}">▶ {clock(s['start'])} · {int(s['end'] - s['start'])}s</a></header>
  <div class="body">
    <div class="frame">{embed(frames_dir, s.get('frame'))}<div class="meta">{text(s.get('layout'))} · {text(s.get('transition'))}</div></div>
    <div>
      <div class="block"><span class="label">What he says (summary)</span><p class="said">{text(s.get('said'))}</p>{quote}</div>
      {visual}
      <div class="block"><span class="label">Technique</span>{text(s.get('technique'))}</div>
      {copy_fix}
      {better}
      {watch}
      <div class="block adapt"><span class="label">Use it in your talk</span>{text(s.get('adapt'))}</div>
    </div>
  </div>
</article>""")

    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{text(title)}</title><style>{CSS}</style></head><body><main>
<p class="eyebrow">Reference talk · study guide</p>
<h1>{text(title)}</h1>
<p class="sub"><a href="{video}">{text(video)}</a></p>
<p class="note">Summaries are paraphrased, not a transcript. Click any ▶ timestamp to hear the original delivery at that moment.</p>
<h2>Story arc</h2><p>{text(overview.get('arc'))}</p>
<h2>Pace</h2><p>{text(overview.get('pace'))}</p>
<div class="grid2"><div><h2>Strengths</h2><ul class="list">{items('strengths')}</ul></div>
<div><h2>Avoid</h2><ul class="list">{items('avoid')}</ul></div></div>
<h2>Copy the visuals</h2><p>{text(overview.get('visualSystem'))}</p>
<h2>Fix the delivery</h2><ul class="list">{items('deliveryFixes')}</ul>
<h2>Steal these five</h2><ul class="list">{items('stealTheseFive')}</ul>
<h2>Run of show</h2>
<table><thead><tr><th>#</th><th>Slide</th><th>Layout</th><th>Transition</th><th>Starts</th><th>Time</th></tr></thead><tbody>{rows}</tbody></table>
<h2>Slide by slide</h2>
{''.join(blocks)}
</main></body></html>"""


def main() -> None:
    if len(sys.argv) < 5:
        sys.exit(__doc__)
    study_path, frames_dir, video, out = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], Path(sys.argv[4])
    title = sys.argv[5] if len(sys.argv) > 5 else "Reference talk"
    study = json.loads(study_path.read_text(encoding="utf-8"))
    out.write_text(render(study, frames_dir, video, title), encoding="utf-8")
    print(f"wrote {out} ({len(study.get('slides', []))} slides)")


if __name__ == "__main__":
    main()
