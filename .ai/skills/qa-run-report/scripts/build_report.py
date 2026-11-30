#!/usr/bin/env python3
"""Build a single-file, light-theme HTML report for a multi-doc QA run.

Usage: python3 build_report.py <dir>/report.config.json [--reuse]

--reuse: keep the scenarios and screenshots already embedded in the existing report (use after
the scratch run folder is deleted) and refresh only the config texts, template and bug notes.

Reads each doc's findings.md "## Results" table, every screenshot under the run (and any
extra runs), and optional bug notes, then writes one self-contained HTML file with all
screenshots embedded as compressed WebP. See ../SKILL.md for the input contract.
"""
import base64, glob, hashlib, html, io, json, os, re, shutil, subprocess, sys, tempfile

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
    if os.path.exists(os.path.realpath(path) + ".full"):
        return os.path.realpath(path) + ".full", "image/webp"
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


def to_thumb(path, cache, width):
    """Small JPEG for passing evidence; falls back to a narrow WebP without Pillow."""
    if os.path.exists(os.path.realpath(path) + ".thumb"):
        return os.path.realpath(path) + ".thumb", "image/jpeg"
    digest = hashlib.sha1((path + str(os.path.getmtime(path)) + "thumb" + str(width)).encode()).hexdigest()
    out = os.path.join(cache, digest + ".jpg")
    if os.path.exists(out):
        return out, "image/jpeg"
    try:
        from PIL import Image
        im = Image.open(path)
        if im.width > width:
            im = im.resize((width, round(im.height * width / im.width)))
        im.convert("RGB").save(out, "JPEG", quality=60, optimize=True)
        return out, "image/jpeg"
    except ImportError:
        return to_webp(path, cache, width)


def encode_image(path, cfg, full):
    cache = os.path.join(tempfile.gettempdir(), "qa-run-report-cache")
    os.makedirs(cache, exist_ok=True)
    real = os.path.realpath(path)
    if os.path.exists(real + ".thumb"):  # runner-made sidecars: full size only where the step failed, never re-encode
        full = os.path.exists(real + ".full")
    if full:
        f, mime = to_webp(path, cache, cfg.get("imageWidth", 1440))
    else:
        f, mime = to_thumb(path, cache, cfg.get("thumbWidth", 480))
    return "data:" + mime + ";base64," + base64.b64encode(open(f, "rb").read()).decode()


def collect_images(cfg, scenarios):
    """Full-size WebP for failed or flagged scenarios, small JPEG thumbnails for everything else."""
    scen_by = {(s["doc"], s["key"]): s for s in scenarios}
    images, runs = {}, {}

    def add(path, doc_id, run_label, tag):
        iid = "i%d" % len(images)
        scen = scen_by.get((doc_id, tag)) if tag else None
        full = bool(scen and (scen["status"] == "FAIL" or scen["bug"]))
        images[iid] = dict(src=encode_image(path, cfg, full), name=os.path.basename(path), path=os.path.realpath(path),
                           run=run_label, tag=tag, doc=doc_id)
        runs.setdefault(run_label, []).append(iid)
        if scen:
            scen["images"].append(iid)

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
            add(p, doc["id"], doc["id"] + (" · " + folder if folder else ""), tagger(rel))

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


# ---------- walkthroughs ("What was tested", optional) ----------
def _esc(text):
    return html.escape(str(text), quote=True)


def _inline(text):
    t = _esc(text)
    t = re.sub(r"`([^`]+)`", r"<code>\1</code>", t)
    return re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", t)


def _status_class(status):
    s = str(status).upper().lstrip("*_ ").strip()
    for known in STATUSES:
        if s.startswith(known):
            return known
    return "SKIPPED"


def _first_line(text):
    return re.split(r"(?<=[.;])\s", str(text or "").strip(), maxsplit=1)[0]


def render_walkthroughs(cfg, images, tests):
    """Section html for cfg['walkthroughs'] (or None). Screenshots reuse `images` by real path; new ones are added."""
    wt = cfg.get("walkthroughs")
    if not wt:
        return None
    docs = wt["docs"] if isinstance(wt, dict) else wt
    by_path = {v.get("path"): k for k, v in images.items() if v.get("path")}
    missing = []
    icon = {"desktop": "🖥", "mobile": "📱"}

    def image_id(raw, tag, full):
        path = os.path.realpath(os.path.join(cfg["_base"], os.path.expanduser(raw)))
        if path in by_path:
            return by_path[path]
        if not os.path.exists(path):
            missing.append(path)
            return None
        iid = "i%d" % len(images)
        images[iid] = dict(src=encode_image(path, cfg, full), name=os.path.basename(path), path=path, run="walkthroughs", tag=tag, doc="walkthroughs")
        by_path[path] = iid
        return iid

    out = []
    for doc in docs:
        steps = doc.get("steps", [])
        rows, manual_lines = [], []
        passed = failed = manual = skipped = test_errors = 0
        for st in steps:
            reason = None
            if st.get("manual"):
                manual += 1
                reason = "manual"
                manual_lines.append("<li><b>%s</b>: %s</li>" % (_inline(st.get("title", "")), _inline(_first_line(st.get("manualReason") or st.get("skipReason") or ""))))
            elif st.get("skipReason") or (st.get("retiredReason") and not st.get("executions")):
                skipped += 1
                reason = st.get("skipReason") or st.get("retiredReason")
            elif st.get("retiredReason"):
                reason = st.get("retiredReason")
            execs = []
            for ex in st.get("executions", []):
                status = _status_class(ex.get("status", ""))
                key = ex.get("executionKey", "")
                meta = tests.get(key) or {}
                test_error = status == "FAIL" and (meta.get("testError") or bool(st.get("retiredReason")))
                passed += status == "PASS"
                failed += status == "FAIL" and not test_error
                test_errors += bool(test_error)
                device = meta.get("device")
                ids = [i for i in (image_id(r, st.get("key", ""), status == "FAIL") for r in ex.get("screenshots", [])) if i]
                imgs = "".join('<img loading="lazy" data-id="%s" alt="%s" data-set="%s" data-i="%d">' % (
                    i, _esc(images[i]["name"]), _esc(json.dumps(ids)), n) for n, i in enumerate(ids))
                pill_class, pill_text = ("TESTERR", "Test error") if test_error else (status, "Not run" if status == "SKIPPED" else status)
                execs.append('<span class="pill %s">%s%s</span>' % (pill_class, (icon[device] + " ") if device else "", pill_text))
                if imgs:
                    execs.append('<div class="thumbs">%s</div>' % imgs)
            has_execs = bool(st.get("executions"))
            if reason == "manual":
                pill = '<span class="pill MANUAL">MANUAL</span>'
            elif reason and not has_execs:
                pill = '<span class="pill SKIPPED">Not run</span>'
            else:
                pill = ""
            if reason and reason != "manual" and st.get("retiredReason") and not st.get("skipReason"):
                reason = re.sub(r"^[A-Z0-9-]+:\s*", "", reason)
            pills = "".join(e for e in execs if e.startswith("<span"))
            shots = "".join(e for e in execs if e.startswith("<div"))
            rows.append('<div class="row"><div class="row-head"><span class="t">%s</span><span class="k">%s</span>%s%s</div>%s%s</div>' % (
                _inline(st.get("title", "")), _esc(st.get("key", "")), pills, pill,
                '<div class="why">%s</div>' % _inline(_first_line(reason)) if reason and reason != "manual" else "", shots))
        counts = ['<span class="p">✓ %d passed</span>' % passed]
        if failed:
            counts.append('<span class="f">✗ %d failed</span>' % failed)
        if test_errors:
            counts.append('<span class="e">⚙ %d test error%s</span>' % (test_errors, "" if test_errors == 1 else "s"))
        if manual:
            counts.append('<span class="w">⚠ %d manual</span>' % manual)
        if skipped:
            counts.append("%d not run" % skipped)
        out.append('<div class="card"><div style="padding:10px 14px 6px"><b>%s</b> <span class="counts">· %s</span></div>%s'
                   '<details %s><summary style="padding:0 14px 10px;font-size:13px;color:var(--accent)">%d steps</summary>%s</details></div>' % (
                       _inline(doc.get("title") or doc.get("code", "")), " · ".join(counts),
                       '<ul class="manual-list">%s</ul>' % "".join(manual_lines) if manual_lines else "",
                       "open" if failed else "", len(steps), "".join(rows)))
    for path in missing:
        print("warning: walkthrough screenshot not found:", path, file=sys.stderr)
    print(f"walkthroughs: {len(docs)} docs, {sum(len(d.get('steps', [])) for d in docs)} steps")
    return '<section id="walkthroughs">\n\t\t<h2>What was tested</h2>\n\t\t%s\n\t</section>' % "\n\t\t".join(out)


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
    headline = cfg.get("headline")
    walkthroughs = render_walkthroughs(cfg, images, (headline or {}).get("tests", {}))
    page = dict(title=cfg["title"], meta=cfg.get("meta", ""), verdict=cfg.get("verdict"), headline=headline,
                bugsNote=cfg.get("bugsNote"), prompt=cfg.get("prompt"))
    data = dict(config=page, docs=[[d["id"], d["name"]] for d in cfg["docs"]],
                scenarios=scenarios, bugs=bugs, images=images, runs=runs)
    page_html = open(TEMPLATE).read().replace("/*__DATA__*/null", json.dumps(data, ensure_ascii=False).replace("</", "<\\/"))
    page_html = page_html.replace("<!--__WALKTHROUGHS__-->", walkthroughs or "", 1)
    open(cfg["out"], "w").write(page_html)

    print(f'wrote {cfg["out"]} ({os.path.getsize(cfg["out"]) / 1e6:.1f} MB)')
    by = {s: sum(1 for x in scenarios if x["status"] == s) for s in STATUSES}
    print(f"scenarios {len(scenarios)} {by} · bugs {len(bugs)} · images {len(images)}, tagged {sum(1 for v in images.values() if v['tag'])}")
    print("scenarios without screenshots:", [f'{s["doc"]} {s["key"]}' for s in scenarios if not s["images"]])
    print("bugs without scenario refs:", [b["id"] for b in bugs if not b["refs"]])


if __name__ == "__main__":
    main()
