#!/usr/bin/env python3
"""Check a README the way GitHub will render it. Standard library only; no network.

  python3 readme_lint.py [README.md] [--repo-root DIR]

Errors (exit 1): links or images to files that do not exist, in-page anchors with no
matching heading, HTML GitHub strips, unbalanced code fences, leftover placeholders,
badges for things the repo does not have, more than one H1.
Warnings: images without alt text, code fences without a language, skipped heading
levels, a quick start buried far down, oversized images, plain-http links.
"""
import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote

PLACEHOLDERS = [r"your[-_ ]?username", r"<owner>", r"<user>", r"<repo>", r"\bOWNER/REPO\b", r"\bUSERNAME\b", r"lorem ipsum",
                r"\bTODO\b", r"\bTBD\b", r"\bFIXME\b", r"example\.com", r"path/to/your", r"\bXXX+\b", r"<your[- ]", r"\[your "]
STRIPPED = [(r"<style\b", "<style> blocks"), (r"<script\b", "<script>"), (r"<iframe\b", "<iframe>"), (r"\sstyle\s*=\s*[\"']", "style= attributes"),
            (r"<link\b", "<link>"), (r"\son[a-z]+\s*=\s*[\"']", "event-handler attributes"), (r"<form\b", "<form>")]


def slugify(heading):
    text = re.sub(r"<[^>]+>", "", heading)
    text = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[`*_~]", lambda m: "_" if m.group(0) == "_" else "", text).strip().lower()
    return re.sub(r"\s", "-", re.sub(r"[^\w\- ]", "", text))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("readme", nargs="?", default="README.md")
    parser.add_argument("--repo-root")
    args = parser.parse_args()
    readme = Path(args.readme).resolve()
    root = Path(args.repo_root).resolve() if args.repo_root else next((p for p in [readme.parent, *readme.parents] if (p / ".git").exists()), readme.parent)
    text = readme.read_text(errors="replace")
    lines = text.splitlines()
    errors, warnings = [], []

    fenced, fence_open, prose = [], None, []
    for number, line in enumerate(lines, 1):
        marker = re.match(r"\s{0,3}(```+|~~~+)(.*)$", line)
        if marker and fence_open is None:
            fence_open = (number, marker.group(1)[0])
            fenced.append(number)
            if not marker.group(2).strip():
                warnings.append(f"L{number}: code fence has no language (use sh, console, text, js ...)")
            prose.append("")
        elif marker and fence_open and marker.group(1)[0] == fence_open[1] and not marker.group(2).strip():
            fence_open = None
            prose.append("")
        else:
            prose.append("" if fence_open else line)
    if fence_open:
        errors.append(f"L{fence_open[0]}: code fence is never closed; everything after it renders as code")
    body = "\n".join(prose)
    body_no_code = re.sub(r"`[^`\n]*`", "", body)

    slugs, seen, levels = set(), {}, []
    for number, line in enumerate(prose, 1):
        match = re.match(r"(#{1,6})\s+(.*?)\s*#*$", line) or re.match(r"\s*<h([1-6])[^>]*>(.*?)</h\1>", line)
        if not match:
            continue
        level = len(match.group(1)) if match.group(1).startswith("#") else int(match.group(1))
        slug = slugify(match.group(2))
        count = seen.get(slug, 0)
        seen[slug] = count + 1
        slugs.add(slug if count == 0 else f"{slug}-{count}")
        levels.append((number, level))
    slugs |= set(re.findall(r"<a\s+(?:name|id)=[\"']([^\"']+)", body))
    h1 = [n for n, level in levels if level == 1]
    if len(h1) > 1:
        errors.append(f"{len(h1)} H1 headings; keep one (the project name) and demote the rest")
    elif not h1:
        warnings.append("no H1: acceptable when a banner image carries the name, but an H1 gives screen readers and search a title")
    for (_, previous), (number, level) in zip(levels, levels[1:]):
        if level > previous + 1:
            warnings.append(f"L{number}: heading jumps from H{previous} to H{level}")

    targets = [(m.group(1), "link") for m in re.finditer(r"(?<!!)\[[^\]]*\]\(\s*<?([^)\s>]+)", body_no_code)]
    targets += [(m.group(1), "image") for m in re.finditer(r"!\[[^\]]*\]\(\s*<?([^)\s>]+)", body_no_code)]
    targets += [(m.group(1), "link") for m in re.finditer(r"<a\s[^>]*?href=[\"']([^\"']+)", body_no_code)]
    targets += [(m.group(1), "image") for m in re.finditer(r"<(?:img|source)\s[^>]*?(?:src|srcset)=[\"']([^\"'\s]+)", body_no_code)]
    for target, kind in targets:
        if target.startswith("#"):
            if unquote(target[1:]).lower() not in slugs:
                errors.append(f"anchor {target} matches no heading (GitHub slugs: lowercase, punctuation dropped, spaces to hyphens)")
        elif target.startswith("http://"):
            warnings.append(f"plain-http {kind}: {target[:80]}")
        elif not re.match(r"[a-z][a-z0-9+.-]*:", target, re.I):
            path = unquote(target.split("#")[0].split("?")[0])
            resolved = (root / path.lstrip("/")) if path.startswith("/") else (readme.parent / path)
            if path and not resolved.exists():
                errors.append(f"{kind} target does not exist: {target}")
            elif kind == "image" and resolved.is_file() and resolved.stat().st_size > 5 * 1024 * 1024:
                warnings.append(f"{target} is {resolved.stat().st_size / 1048576:.0f} MB: slow to load; aim under 5 MB (shorter GIF, fewer colours, or an SVG)")

    for tag in re.finditer(r"<img\b[^>]*>", body_no_code):
        if not re.search(r"\salt\s*=", tag.group(0)):
            warnings.append(f"<img> without alt text: {tag.group(0)[:70]}")
    for match in re.finditer(r"!\[\s*\]\(([^)]+)\)", body_no_code):
        warnings.append(f"image without alt text: {match.group(1)[:70]}")
    for pattern, label in STRIPPED:
        if re.search(pattern, body_no_code, re.I):
            errors.append(f"GitHub strips {label}; use align/width attributes, <picture>, tables or an SVG file instead")
    for pattern in PLACEHOLDERS:
        hit = re.search(pattern, re.sub(r"https?://\S+", lambda m: m.group(0) if re.search(pattern, m.group(0), re.I) else "", body_no_code), re.I)
        if hit:
            number = body_no_code[:hit.start()].count("\n") + 1 if hit.group(0) in body_no_code else "?"
            errors.append(f"placeholder left in the README: '{hit.group(0)}' (line {number}); fill it in, or remove the element and list it for the user")

    in_code = re.search(r"git clone\s+<|<(owner|user|org|repo|repo-url|repository-url|your-[a-z-]+)>|your[-_]username|\bOWNER/REPO\b|github\.com/(OWNER|USERNAME|USER)/", text)
    if in_code:
        errors.append(f"placeholder inside a command: '{in_code.group(0)}' (line {text[:in_code.start()].count(chr(10)) + 1}); with no known repo URL, say \"clone this repository\" in prose instead")

    has = lambda *names: any((root / n).exists() for n in names)
    if re.search(r"shields\.io/(github/license|badge/licen[sc]e)|licen[sc]e-[A-Za-z0-9.%_-]+-", body, re.I) and not any(root.glob("LICEN[SC]E*")) and not has("COPYING"):
        errors.append("licence badge, but the repo has no LICENSE file")
    for workflow in set(re.findall(r"actions/workflows?/(?:status/[^/\s]+/[^/\s]+/)?([\w.-]+\.ya?ml)", body)):
        if not has(f".github/workflows/{workflow}"):
            errors.append(f"CI badge points at {workflow}, which is not in .github/workflows/")
    if re.search(r"shields\.io/npm/|npmjs\.com/package/|\bnpm (i|install) (-g )?(?!-)[\w@/-]+", body) and has("package.json"):
        try:
            package = json.loads((root / "package.json").read_text())
            if package.get("private") and re.search(rf"shields\.io/npm/\w+/{re.escape(package.get('name', ''))}|npm (i|install) (-g )?{re.escape(package.get('name', '~'))}\b", body):
                errors.append("README installs or badges the package from npm, but package.json is private (unpublished)")
        except ValueError:
            pass

    first_heading2 = next((n for n, level in levels if level == 2), len(lines))
    if fenced and fenced[0] > 140:
        warnings.append(f"first command appears at line {fenced[0]}; put install or quick start within the first two screens")
    if first_heading2 > 90:
        warnings.append(f"{first_heading2} lines before the first section: the hero is too long")
    if len(text.encode()) > 500 * 1024:
        errors.append("README exceeds 500 KiB; GitHub truncates it")

    for label, items in (("ERROR", errors), ("warn ", warnings)):
        for item in dict.fromkeys(items):
            print(f"{label} {item}")
    print(f"\n{readme.name}: {len(lines)} lines, {len(set(errors))} errors, {len(set(warnings))} warnings")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
