#!/usr/bin/env python3
"""Generate README visuals as SVG, in light and dark variants. Standard library only.

  python3 svg_assets.py banner --title "slugline" --tagline "Titles in, URL slugs out." \
        [--accent "#2f81f7"] [--out docs/assets/banner]
  python3 svg_assets.py terminal --run 'slugline "Hello, World!"' [--cwd DIR] [--title zsh] \
        [--out docs/assets/demo] [--max-lines 24]
  python3 svg_assets.py terminal --command 'npm test' --from-file captured.txt --out docs/assets/test

banner    A hero image: title, tagline, accent mark. Use when the project has no logo.
terminal  A terminal window showing a command and its REAL output. --run executes the command
          and captures what it prints, so the picture cannot drift from the truth. Never type
          output by hand into --from-file; paste only what a run produced.

Each call writes <out>-light.svg and <out>-dark.svg and prints the <picture> block to paste
into the README (paths in it are relative to the current directory).
"""
import argparse
import html
import re
import subprocess
import textwrap
from pathlib import Path

THEMES = {
    "light": {"bg": "#ffffff", "panel": "#f6f8fa", "fg": "#1f2328", "muted": "#59636e", "border": "#d1d9e0"},
    "dark": {"bg": "#0d1117", "panel": "#151b23", "fg": "#f0f6fc", "muted": "#9198a1", "border": "#3d444d"},
}
SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans',Helvetica,Arial,sans-serif"
MONO = "ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace"
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\r")


def write_pair(out, build, alt, width):
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    for name, theme in THEMES.items():
        Path(f"{out}-{name}.svg").write_text(build(theme))
    print(f"wrote {out}-light.svg and {out}-dark.svg\n")
    print(f'<p align="center">\n  <picture>\n    <source media="(prefers-color-scheme: dark)" srcset="{out}-dark.svg">\n'
          f'    <img src="{out}-light.svg" width="{width}" alt="{html.escape(alt.replace(chr(34), chr(39)), quote=False)}">\n  </picture>\n</p>')


def banner(args):
    title, tagline = args.title.strip(), args.tagline.strip()
    size = max(40, min(84, int(1040 / (0.58 * max(len(title), 1)))))
    lines = textwrap.wrap(tagline, 64 if len(tagline) <= 64 else max(34, len(tagline) // 2 + 8))[:2]   # balanced, never an orphan word

    def build(theme):
        tag = "".join(f'<text x="640" y="{214 + 38 * i}" text-anchor="middle" font-family="{SANS}" font-size="28" fill="{theme["muted"]}">{html.escape(line)}</text>'
                      for i, line in enumerate(lines))
        return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 320" width="1280" height="320" role="img" aria-label="{html.escape(title + ": " + tagline, quote=True)}">'
                f'<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{args.accent}" stop-opacity="0.22"/>'
                f'<stop offset="0.6" stop-color="{args.accent}" stop-opacity="0"/></linearGradient></defs>'
                f'<rect width="1280" height="320" rx="24" fill="{theme["bg"]}"/><rect width="1280" height="320" rx="24" fill="url(#g)"/>'
                f'<rect x="0.5" y="0.5" width="1279" height="319" rx="24" fill="none" stroke="{theme["border"]}"/>'
                f'<rect x="592" y="52" width="96" height="8" rx="4" fill="{args.accent}"/>'
                f'<text x="640" y="{150 + (84 - size) // 3}" text-anchor="middle" font-family="{SANS}" font-size="{size}" font-weight="800" letter-spacing="-1" fill="{theme["fg"]}">{html.escape(title)}</text>'
                f'{tag}</svg>')

    write_pair(args.out, build, f"{title}: {tagline}", 860)


def terminal(args):
    if args.run:
        done = subprocess.run(args.run, shell=True, cwd=args.cwd, capture_output=True, text=True, timeout=args.timeout)
        command, output = args.command or args.run, done.stdout + done.stderr
        if done.returncode != 0 and not args.allow_failure:
            raise SystemExit(f"command exited {done.returncode}; not rendering a failing demo (pass --allow-failure to show an error on purpose)\n{output[-800:]}")
    elif args.from_file and args.command:
        command, output = args.command, Path(args.from_file).read_text()
    else:
        raise SystemExit("give --run CMD, or --command CMD with --from-file captured-output.txt")
    rows = [line.expandtabs(4) for line in ANSI.sub("", output).rstrip("\n").split("\n")]
    if len(rows) > args.max_lines:
        rows = rows[:args.max_lines - 1] + [f"... ({len(rows) - args.max_lines + 1} more lines)"]
    rows = [row if len(row) <= args.cols else row[:args.cols - 1] + "…" for row in rows]
    shown = command if len(command) <= args.cols - 2 else command[:args.cols - 3] + "…"
    columns = max([len(shown) + 2] + [len(row) for row in rows] + [44])
    width, height = int(columns * 8.45 + 48), 44 + 24 + 22 * (len(rows) + 1) + 16

    def build(theme):
        body = [f'<text x="24" y="78" xml:space="preserve"><tspan fill="{args.accent}">$ </tspan><tspan fill="{theme["fg"]}" font-weight="600">{html.escape(shown)}</tspan></text>']
        body += [f'<text x="24" y="{100 + 22 * i}" xml:space="preserve" fill="{theme["muted"] if not row.strip() else theme["fg"]}">{html.escape(row)}</text>' for i, row in enumerate(rows)]
        dots = "".join(f'<circle cx="{24 + 20 * i}" cy="22" r="6" fill="{colour}"/>' for i, colour in enumerate(("#ff5f57", "#febc2e", "#28c840")))
        return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}" role="img" aria-label="{html.escape("Terminal: " + command, quote=True)}">'
                f'<rect x="0.5" y="0.5" width="{width - 1}" height="{height - 1}" rx="12" fill="{theme["bg"]}" stroke="{theme["border"]}"/>'
                f'<path d="M0.5 44V12.5a12 12 0 0 1 12-12H{width - 12.5}a12 12 0 0 1 12 12V44Z" fill="{theme["panel"]}" stroke="{theme["border"]}"/>'
                f'{dots}<text x="{width / 2}" y="27" text-anchor="middle" font-family="{SANS}" font-size="13" fill="{theme["muted"]}">{html.escape(args.title)}</text>'
                f'<g font-family="{MONO}" font-size="14">{"".join(body)}</g></svg>')

    first = next((row.strip() for row in rows if row.strip()), "")
    write_pair(args.out, build, f"Terminal running `{command}`; output starts: {first[:90]}", min(width, 860))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="kind", required=True)
    b = sub.add_parser("banner")
    b.add_argument("--title", required=True)
    b.add_argument("--tagline", required=True)
    b.add_argument("--accent", default="#2f81f7")
    b.add_argument("--out", default="docs/assets/banner")
    t = sub.add_parser("terminal")
    t.add_argument("--run", help="shell command to execute and capture")
    t.add_argument("--command", help="command text to display (defaults to --run)")
    t.add_argument("--from-file", help="file holding output captured from a real run")
    t.add_argument("--cwd")
    t.add_argument("--title", default="terminal")
    t.add_argument("--accent", default="#2da44e")
    t.add_argument("--out", default="docs/assets/demo")
    t.add_argument("--max-lines", type=int, default=24)
    t.add_argument("--cols", type=int, default=96)
    t.add_argument("--timeout", type=float, default=120)
    t.add_argument("--allow-failure", action="store_true")
    args = parser.parse_args()
    banner(args) if args.kind == "banner" else terminal(args)


if __name__ == "__main__":
    main()
