#!/usr/bin/env python3
"""Collect the facts a README may state, from the repository itself. Standard library only.

  python3 repo_facts.py [repo_dir]

Prints a fact sheet: identity, how it installs and runs, what exists (licence, CI, docs,
tests, images) and which badges are backed by evidence. Anything not listed here needs
another source before it goes in the README. Read-only; makes no network calls.
"""
import json
import os
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

SKIP = {".git", "node_modules", ".venv", "venv", "dist", "build", "target", ".next", "__pycache__", "vendor", ".idea", ".vscode"}
IMAGES = {".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".mp4", ".webm"}
CODE = {".py": "Python", ".js": "JavaScript", ".mjs": "JavaScript", ".ts": "TypeScript", ".tsx": "TypeScript", ".jsx": "JavaScript",
        ".rs": "Rust", ".go": "Go", ".java": "Java", ".kt": "Kotlin", ".rb": "Ruby", ".php": "PHP", ".cs": "C#", ".c": "C",
        ".cpp": "C++", ".swift": "Swift", ".sh": "Shell", ".md": "Markdown", ".html": "HTML", ".css": "CSS", ".vue": "Vue", ".svelte": "Svelte"}


def git(root, *args):
    try:
        return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, timeout=10).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def walk(root):
    for folder, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SKIP and (not d.startswith(".") or d == ".github")]   # hidden dirs hold caches and venvs
        for name in files:
            yield Path(folder, name)


def main():
    root = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
    files = list(walk(root))
    rel = lambda p: str(p.relative_to(root))
    names = {rel(p) for p in files}
    out = print

    out(f"# Repo facts: {root.name}\n")
    remote = git(root, "remote", "get-url", "origin")
    match = re.search(r"github\.com[:/]([^/]+)/([^/.\s]+)", remote)
    slug = f"{match.group(1)}/{match.group(2)}" if match else None
    out("## Identity")
    out(f"- GitHub slug: {slug or 'UNKNOWN (no github origin remote) -> ask the user, or leave owner/repo badges out'}")
    if git(root, "rev-parse", "--git-dir"):
        out(f"- default branch: {git(root, 'branch', '--show-current') or '?'} · commits: {git(root, 'rev-list', '--count', 'HEAD') or '0'} · "
            f"tags: {len(git(root, 'tag').split())} · last commit: {git(root, 'log', '-1', '--format=%cs') or '?'}")
    else:
        out("- not a git repository")

    out("\n## Manifests (install and run commands must come from here or from running the tool)")
    npm_private = None
    if "package.json" in names:
        pkg = json.loads((root / "package.json").read_text())
        npm_private = bool(pkg.get("private"))
        out(f"- package.json: name={pkg.get('name')} version={pkg.get('version')} private={npm_private} license={pkg.get('license')} engines={pkg.get('engines')}")
        out(f"  description: {pkg.get('description')}")
        out(f"  bin: {pkg.get('bin')}  scripts: {pkg.get('scripts')}")
        out(f"  dependencies: {len(pkg.get('dependencies', {}))}  devDependencies: {len(pkg.get('devDependencies', {}))}")
    if "pyproject.toml" in names:
        try:
            import tomllib
            project = tomllib.loads((root / "pyproject.toml").read_text()).get("project", {})
            out(f"- pyproject.toml: name={project.get('name')} version={project.get('version')} requires-python={project.get('requires-python')} scripts={project.get('scripts')}")
        except Exception as error:  # old Python or invalid file: report, do not guess
            out(f"- pyproject.toml present (not parsed: {error})")
    if "Cargo.toml" in names:
        text = (root / "Cargo.toml").read_text()
        out(f"- Cargo.toml: name={re.search(r'^name\s*=\s*\"(.+?)\"', text, re.M) and re.search(r'^name\s*=\s*\"(.+?)\"', text, re.M).group(1)} "
            f"version={re.search(r'^version\s*=\s*\"(.+?)\"', text, re.M) and re.search(r'^version\s*=\s*\"(.+?)\"', text, re.M).group(1)}")
    if "go.mod" in names:
        out(f"- go.mod: {(root / 'go.mod').read_text().splitlines()[0]}")
    for other in ("Makefile", "Dockerfile", "docker-compose.yml", "compose.yaml", "requirements.txt", "Gemfile", "pom.xml", "build.gradle"):
        if other in names:
            out(f"- {other} present")

    out("\n## What exists")
    licence = next((n for n in sorted(names) if re.match(r"(LICEN[SC]E|COPYING)[^/]*$", n, re.I)), None)
    spdx = "?"
    if licence:
        head = (root / licence).read_text(errors="replace")[:400]
        spdx = next((label for key, label in (("MIT License", "MIT"), ("Apache License", "Apache-2.0"), ("GNU GENERAL PUBLIC", "GPL"),
                                              ("BSD", "BSD"), ("Mozilla Public", "MPL-2.0"), ("ISC License", "ISC")) if key.lower() in head.lower()), "?")
    out(f"- licence file: {licence or 'NONE -> do not add a licence badge or a licence claim; tell the user'}" + (f" ({spdx})" if licence else ""))
    workflows = sorted(n for n in names if n.startswith(".github/workflows/"))
    out(f"- CI workflows: {', '.join(workflows) or 'none'}")
    for doc in ("CONTRIBUTING.md", "CHANGELOG.md", "SECURITY.md", "CODE_OF_CONDUCT.md", "ROADMAP.md"):
        out(f"- {doc}: {'yes' if doc in names else 'no'}")
    docs = sorted(n for n in names if n.startswith("docs/") and n.endswith(".md"))
    out(f"- docs/: {len(docs)} markdown files" + (": " + ", ".join(docs[:12]) + (" ..." if len(docs) > 12 else "") if docs else ""))
    tests = sorted({n.split("/")[0] for n in names if re.match(r"(tests?|spec|__tests__)/", n)} | {n for n in names if re.search(r"(\.test\.|_test\.|\.spec\.)", n)})
    out(f"- tests: {', '.join(tests[:6]) or 'none found'}")
    examples = sorted({n.split("/")[0] for n in names if re.match(r"(examples?|demo|samples?)/", n)})
    out(f"- examples/demo folders: {', '.join(examples) or 'none'}")
    images = sorted((p for p in files if p.suffix.lower() in IMAGES), key=lambda p: -p.stat().st_size)
    out(f"- visual assets: {len(images)}" + ("" if images else " -> none: generate with svg_assets.py or list what the user should record"))
    for image in images[:12]:
        out(f"    {rel(image)}  ({image.stat().st_size / 1024:.0f} KB)")

    readmes = sorted(n for n in names if re.match(r"(\.github/|docs/)?README(\.[a-z-]+)?\.md$", n, re.I))
    out("\n## Existing README")
    if not readmes:
        out("- none")
    for name in readmes[:6]:
        text = (root / name).read_text(errors="replace")
        heads = [line.strip() for line in text.splitlines() if re.match(r"#{1,3} ", line)]
        out(f"- {name}: {len(text.splitlines())} lines; headings: {' | '.join(heads[:14])}")

    counts = Counter()
    for path in files:
        language = CODE.get(path.suffix.lower())
        if language:
            try:
                counts[language] += sum(1 for _ in open(path, errors="replace"))
            except OSError:
                pass
    out("\n## Languages by lines")
    out("- " + ", ".join(f"{name} {lines}" for name, lines in counts.most_common(6)))
    out("\n## Top level")
    out("- " + "  ".join(sorted({n.split('/')[0] + ('/' if '/' in n else '') for n in names})[:40]))

    out("\n## Badges backed by evidence (anything else is decoration or fiction)")
    need_slug = "" if slug else " (needs the GitHub slug)"
    out(f"- licence: {'OK' if licence else 'NO - no licence file'}{need_slug if licence else ''}")
    out(f"- CI status: {('OK for ' + ', '.join(Path(w).name for w in workflows)) if workflows else 'NO - no workflow'}{need_slug if workflows else ''}")
    if npm_private is not None:
        out("- npm version: " + ("NO - package.json is private, so it is not published" if npm_private else "MAYBE - confirm it is published: npm view <name> version"))
    if "pyproject.toml" in names:
        out("- PyPI version: MAYBE - confirm it is published: pip index versions <name>")
    if "Cargo.toml" in names:
        out("- crates.io version: MAYBE - confirm on crates.io")
    out(f"- release / stars / downloads: only with a public GitHub repo{need_slug}; stars and download counts add nothing on a new repo")
    out("- static facts you verified (runtime version from engines/requires-python, platforms you tested): fine as static badges")


if __name__ == "__main__":
    main()
