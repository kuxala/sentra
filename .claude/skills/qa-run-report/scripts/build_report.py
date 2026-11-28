#!/usr/bin/env python3
"""Build a single-file, light-theme HTML report for a multi-doc QA run.

Usage: python3 build_report.py <dir>/report.config.json [--reuse]

--reuse: keep the scenarios and screenshots already embedded in the existing report (use after
the scratch run folder is deleted) and refresh only the config texts, template and bug notes.

Reads each doc's findings.md "## Results" table, every screenshot under the run (and any
extra runs), and optional bug notes, then writes one self-contained HTML file with all
screenshots embedded as compressed WebP. See ../SKILL.md for the input contract.
"""
import base64, glob, hashlib, io, json, os, re, shutil, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
TEMPLATE = os.path.join(HERE, "..", "assets", "report_template.html")
IMG_EXT = (".png", ".jpg", ".jpeg", ".webp")
STATUSES = ("FAIL", "BLOCKED", "SKIPPED", "PASS")


def load_config(path):
    cfg = json.load(open(path))
    base = os.path.dirname(os.path.abspath(path))
    cfg["_base"] = base
    cfg["runDir"] = os.path.abspath(os.path.join(base, cfg.get("runDir", ".")))
    cfg["out"] = os.path.abspath(os.path.join(base, cfg.get("out", "report.html")))
    if cfg.get("bugsDir"):
        cfg["bugsDir"] = os.path.expanduser(cfg["bugsDir"])
    return cfg


# ---------- findings tables ----------
def split_row(line):
    """Split a markdown table row on | outside backticks."""
    cells, cur, tick = [], "", False
    for ch in line.strip().strip("|"):
        if ch == "`":
            tick = not tick
        if ch == "|" and not tick:
            cells.append(cur.strip())
            cur = ""
        else:
            cur += ch
    cells.append(cur.strip())
    return cells


def status_of(text):
    t = text.upper().lstrip("*_ ").strip()
    for s in STATUSES:
        if t.startswith(s):
            return s
    return "PASS"


def read_scenarios(cfg):
    scenarios = []
    for doc in cfg["docs"]:
        path = os.path.join(cfg["runDir"], doc["id"], doc.get("findings", "findings.md"))
        md = open(path).read()
        if "## Results" not in md:
            sys.exit(f"{path}: no '## Results' section")
        for line in md.split("## Results", 1)[1].splitlines():
            if line.startswith("## "):
                break
            if not line.startswith("|") or re.match(r"\|\s*(ID|-)", line):
                continue
            c = split_row(line)
            if len(c) < 4:
                continue
            key = c[0].split()[0].strip("*")
            upper = c[1].upper()
            scenarios.append(dict(
                doc=doc["id"], key=key, title=c[0], statusText=c[1], status=status_of(c[1]),
                bug=any(w in upper for w in ("BUG", "FAIL", "RISK")),
                observed=c[2], evidence=c[3], images=[]))
    return scenarios


# ---------- images ----------
def key_pattern(key):
    # "PM-11" matches pm11, PM-11, pm_11 in a file or folder name, not PM-110
    parts = [re.escape(p) for p in re.split(r"[-_]", key) if p]
    return re.compile(r"(?<![A-Za-z0-9])" + r"[-_]?".join(parts) + r"(?![0-9])", re.I)


def build_tagger(doc, keys):
    """Return f(relpath) -> scenario key or None for one doc."""
    # explicit overrides win: {"match": regex, "key": "PM-08"}
    overrides = [(re.compile(r["match"], re.I), r["key"]) for r in doc.get("tagRules", [])]
    # aliases are a fallback after the real keys: {"PM-AS-1": ["AS1"], "PR-5a": ["PR-5"]}
    aliases = [(key_pattern(a), key) for key, names in doc.get("aliases", {}).items() for a in names]
    # longest keys first so PM-AS-1 wins over AS-1
    auto = [(key_pattern(k), k) for k in sorted(keys, key=len, reverse=True)]

    def tag(rel):
        name, folder = os.path.basename(rel), os.path.dirname(rel)
        for target in (name, folder):  # file name beats folder name
            for rx, k in overrides + auto + aliases:
                if rx.search(target):
                    return k
        return None
    return tag


_warned_uncompressed = False
MIME_BY_EXT = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif"}


def to_webp(path, cache, width):
    """Returns (file, mime). Compresses to WebP with cwebp or Pillow; without either, embeds the original file."""
    global _warned_uncompressed
    digest = hashlib.sha1((path + str(os.path.getmtime(path)) + str(width)).encode()).hexdigest()
    out = os.path.join(cache, digest + ".webp")
    if os.path.exists(out):
        return out, "image/webp"
    if shutil.which("cwebp"):
        r = subprocess.run(["cwebp", "-quiet", "-q", "72", "-resize", str(width), "0", path, "-o", out])
        if r.returncode == 0:
            return out, "image/webp"
    try:
        from PIL import Image
        im = Image.open(path)
        if im.width > width:
            im = im.resize((width, round(im.height * width / im.width)))
        im.convert("RGB").save(out, "WEBP", quality=72)
        return out, "image/webp"
    except ImportError:
        if not _warned_uncompressed:
            print("warning: neither cwebp nor Pillow found; embedding original screenshots uncompressed (larger report)", file=sys.stderr)
            _warned_uncompressed = True
        return path, MIME_BY_EXT.get(os.path.splitext(path)[1].lower(), "application/octet-stream")


def collect_images(cfg, scenarios):
    cache = os.path.join(tempfile.gettempdir(), "qa-run-report-cache")
    os.makedirs(cache, exist_ok=True)
    width = cfg.get("imageWidth", 1440)
    scen_by = {(s["doc"], s["key"]): s for s in scenarios}
    images, runs = {}, {}

    def add(path, doc_id, run_label, tag):
        iid = "i%d" % len(images)
        wp, mime = to_webp(path, cache, width)
        images[iid] = dict(src="data:" + mime + ";base64," + base64.b64encode(open(wp, "rb").read()).decode(),
                           name=os.path.basename(path), rel=os.path.relpath(path, os.path.dirname(cfg["out"])),
                           run=run_label, tag=tag, doc=doc_id)
        runs.setdefault(run_label, []).append(iid)
        if tag and (doc_id, tag) in scen_by:
            scen_by[(doc_id, tag)]["images"].append(iid)

    for doc in cfg["docs"]:
        root = os.path.join(cfg["runDir"], doc["id"])
        keys = [s["key"] for s in scenarios if s["doc"] == doc["id"]]
        tagger = build_tagger(doc, keys)
        files = sorted(p for p in glob.glob(os.path.join(root, "**", "*"), recursive=True) if p.lower().endswith(IMG_EXT))
        for p in files:
            rel = os.path.relpath(p, root)
            folder = os.path.dirname(rel)
            for prefix in doc.get("stripRunPrefixes", ["runs/", "evidence/"]):
                folder = folder[len(prefix):] if folder.startswith(prefix) else folder
            add(p, doc["id"], f'{doc["id"]} · {folder or "."}', tagger(rel))

    for extra in cfg.get("extraRuns", []):  # [{"dir": "../2026-10-12-smoke", "label": "Smoke 1: ..."}]
        d = os.path.abspath(os.path.join(cfg["_base"], extra["dir"]))
        for p in sorted(p for p in glob.glob(os.path.join(d, "**", "*"), recursive=True) if p.lower().endswith(IMG_EXT)):
            add(p, "extra", "extra · " + extra["label"], None)
    return images, runs


# ---------- bug notes ----------
def section(body, name):
    m = re.search(r"- \*\*%s:\*\*(.*?)(?=\n- \*\*|\Z)" % re.escape(name), body, re.S)
    return m.group(1).strip() if m else ""


def read_bugs(cfg, scenarios, images):
    if not cfg.get("bugsDir"):
        return []
    prefix = cfg.get("bugIdPrefix", "QA-")
    scen_keys = {(s["doc"], s["key"]) for s in scenarios}
    keys_by_doc = {}
    for d, k in scen_keys:
        keys_by_doc.setdefault(k, set()).add(d)
    doc_ids = [d["id"] for d in cfg["docs"]]

    index_notes = {}
    if cfg.get("bugIndex"):
        for line in open(os.path.join(cfg["bugsDir"], cfg["bugIndex"])):
            m = re.search(r"\[\[(%s\d+)[^\]]*\]\][^·]*·[^·]*(?:· (.*))?$" % re.escape(prefix), line.strip())
            if m:
                index_notes[m.group(1)] = (m.group(2) or "").strip()

    files = glob.glob(os.path.join(cfg["bugsDir"], "**", prefix + "*.md"), recursive=True)
    files.sort(key=lambda x: int(re.search(re.escape(prefix) + r"(\d+)", os.path.basename(x)).group(1)))
    bugs = []
    for p in files:
        text = open(p).read()
        parts = text.split("---", 2)
        if len(parts) < 3:
            continue
        fm = dict(re.findall(r"^(\w[\w-]*): (.*)$", parts[1], re.M))
        body = parts[2]
        title_m = re.search(r"^# [^:\n]+: (.*)$", body, re.M)
        title = title_m.group(1) if title_m else os.path.basename(p)[:-3]
        # scenario refs: "<doc> <KEY>" anywhere, plus bare keys unique to one doc, plus refs: frontmatter
        hay = " ".join(section(body, n) for n in ("Found", "Scenario", "Note", "Defect")) + " " + fm.get("refs", "")
        refs = set()
        for d, k in re.findall(r"\b(%s)\s+((?:[A-Z][A-Z0-9]{0,3}-)+[A-Za-z0-9]+)" % "|".join(map(re.escape, doc_ids)), hay):
            if (d, k) in scen_keys:
                refs.add((d, k))
        for k in re.findall(r"\b((?:[A-Z][A-Z0-9]{0,3}-)+[A-Za-z0-9]+)\b", hay):
            if len(keys_by_doc.get(k, ())) == 1 and not any(r[1] == k for r in refs):
                refs.add((next(iter(keys_by_doc[k])), k))
        imgs = []
        for s in scenarios:
            if (s["doc"], s["key"]) in refs:
                imgs += s["images"]
        banner = re.search(r"^> (.*)$", body, re.M)
        bugs.append(dict(
            id=fm.get("id", os.path.basename(p).split()[0]), priority=fm.get("priority", "low"),
            qa=fm.get("qa-severity", ""), status=fm.get("status", "open"), area=fm.get("area", ""),
            title=title, banner=banner.group(1) if banner else "", statusNote=index_notes.get(fm.get("id"), ""),
            where=section(body, "Where"), defect=section(body, "Defect"), scenario=section(body, "Scenario"),
            note=section(body, "Note"), fix=section(body, "Fix direction"), related=section(body, "Related"),
            refs=[f"{d} {k}" for d, k in sorted(refs)], images=imgs[:12]))
    return bugs


def load_embedded(report_path):
    """Scenarios, images and runs from a report built earlier (screenshots already embedded)."""
    html = open(report_path).read()
    m = re.search(r"const DATA = (\{.*?\});\n", html, re.S)
    if not m:
        sys.exit(f"{report_path}: no embedded DATA")
    data = json.loads(m.group(1).replace("<\\/", "</"))
    return data["scenarios"], data["images"], data["runs"]


def main():
    args = [a for a in sys.argv[1:] if a != "--reuse"]
    if len(args) != 1:
        sys.exit(__doc__)
    cfg = load_config(args[0])
    if "--reuse" in sys.argv:
        scenarios, images, runs = load_embedded(cfg["out"])
    else:
        scenarios = read_scenarios(cfg)
        images, runs = collect_images(cfg, scenarios)
    bugs = read_bugs(cfg, scenarios, images)
    page = dict(title=cfg["title"], meta=cfg.get("meta", ""), verdict=cfg.get("verdict"), scope=cfg.get("scope"),
                bugsNote=cfg.get("bugsNote"), extraKpis=cfg.get("extraKpis", []), prompt=cfg.get("prompt"))
    data = dict(config=page, docs=[[d["id"], d["name"]] for d in cfg["docs"]],
                scenarios=scenarios, bugs=bugs, images=images, runs=runs)
    html = open(TEMPLATE).read().replace("/*__DATA__*/null", json.dumps(data, ensure_ascii=False).replace("</", "<\\/"))
    open(cfg["out"], "w").write(html)

    print(f'wrote {cfg["out"]} ({os.path.getsize(cfg["out"]) / 1e6:.1f} MB)')
    by = {s: sum(1 for x in scenarios if x["status"] == s) for s in STATUSES}
    print(f"scenarios {len(scenarios)} {by} · bugs {len(bugs)} · images {len(images)}, tagged {sum(1 for v in images.values() if v['tag'])}")
    print("scenarios without screenshots:", [f'{s["doc"]} {s["key"]}' for s in scenarios if not s["images"]])
    print("bugs without scenario refs:", [b["id"] for b in bugs if not b["refs"]])


if __name__ == "__main__":
    main()
