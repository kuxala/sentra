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


# ---------- walkthroughs ("What was tested", optional) ----------
WT_CSS = """
.wt-doc { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow); margin-top: 14px; overflow: hidden; }
.wt-doc > summary { cursor: pointer; padding: 12px 16px; font-weight: 600; list-style: none; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.wt-doc > summary::-webkit-details-marker { display: none; }
.wt-doc > summary .n { color: var(--muted); font-weight: 400; font-size: 12px; margin-left: auto; }
.wt-step { border-top: 1px solid var(--border); padding: 12px 16px; }
.wt-step.retired { background: var(--surface-2); }
.wt-step.retired .wt-title { text-decoration: line-through; color: var(--muted); }
.wt-head { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.wt-key { font-family: var(--mono); font-size: 12px; color: var(--muted); font-weight: 600; }
.wt-title { font-weight: 600; }
.wt-marks { display: flex; gap: 6px; flex-wrap: wrap; margin: 6px 0 0; }
.wt-mark { font-size: 12px; padding: 2px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface-2); color: var(--muted); }
.wt-mark b { text-transform: uppercase; letter-spacing: .03em; font-size: 11px; }
.wt-mark.manual { background: var(--blocked-bg); color: var(--blocked); border-color: #ecd9a0; }
.wt-mark.destructive { background: var(--warn-bg); color: var(--warn); border-color: #f5d3a4; }
.wt-mark.skipped { background: var(--skip-bg); color: var(--skip); }
.wt-mark.retired { background: var(--deferred-bg); color: var(--deferred); border-color: var(--deferred-border); }
.wt-body { display: grid; grid-template-columns: 90px 1fr; gap: 4px 12px; margin: 8px 0 0; font-size: 13px; }
.wt-body dt { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
.wt-body dd { margin: 0; }
.wt-body ul, .wt-body ol { margin: 0; padding-left: 18px; }
.wt-exec { margin-top: 8px; padding-top: 6px; border-top: 1px dashed var(--border); }
.wt-exec .k { font-family: var(--mono); font-size: 12px; color: var(--muted); margin-left: 6px; }
.wt-missing { color: var(--muted); font-size: 12px; }
.wt-lists { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; padding: 12px 16px; border-top: 1px solid var(--border); background: var(--surface-2); font-size: 13px; }
.wt-lists h4 { margin: 0 0 4px; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
.wt-lists ul { margin: 0; padding-left: 18px; }
@media (max-width: 720px) { .wt-body, .wt-lists { grid-template-columns: 1fr; } }
"""

WT_SCRIPT = """
document.querySelectorAll("img[data-wid]").forEach((el) => { el.src = WT_IMAGES[el.dataset.wid].src; });
showLb = function () {
	const id = lbSet[lbIdx], im = DATA.images[id] || WT_IMAGES[id];
	$("#lbimg").src = im.src;
	$("#lbcap").innerHTML = `<b>${esc(im.tag || "")}</b> ${esc(im.name)} <span style="opacity:.7">· ${esc(im.run)}</span>`;
	$("#lbpos").textContent = `${lbIdx + 1} / ${lbSet.length}`;
};
"""


def _esc(text):
    return html.escape(str(text), quote=True)


def _inline(text):
    t = _esc(text)
    t = re.sub(r"`([^`]+)`", r"<code>\1</code>", t)
    return re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", t)


def _rich(value):
    """String (may be multi-line) or list of strings -> html; several lines become a list."""
    if value is None or value == "" or value == []:
        return ""
    lines = value if isinstance(value, list) else [l for l in str(value).split("\n")]
    lines = [str(l).strip() for l in lines if str(l).strip()]
    if len(lines) <= 1:
        return _inline(lines[0]) if lines else ""
    ordered = all(re.match(r"\d+\.", l) for l in lines)
    items = "".join("<li>%s</li>" % _inline(re.sub(r"^(\d+\.|-)\s*", "", l)) for l in lines)
    return ("<ol>%s</ol>" if ordered else "<ul>%s</ul>") % items


def _status_class(status):
    s = str(status).upper().lstrip("*_ ").strip()
    for known in STATUSES:
        if s.startswith(known):
            return known
    return "SKIPPED"


def load_embedded_walkthrough_images(report_path):
    if not os.path.exists(report_path):
        return {}
    m = re.search(r"const WT_IMAGES = (\{.*?\});\n", open(report_path).read(), re.S)
    if not m:
        return {}
    return {v["path"]: v for v in json.loads(m.group(1).replace("<\\/", "</")).values()}


def render_walkthroughs(cfg, reuse):
    """Return (css, nav_link, section_html, images_script) for cfg['walkthroughs'], or None when absent."""
    wt = cfg.get("walkthroughs")
    if not wt:
        return None
    docs = wt["docs"] if isinstance(wt, dict) else wt
    cache = os.path.join(tempfile.gettempdir(), "qa-run-report-cache")
    os.makedirs(cache, exist_ok=True)
    width = cfg.get("imageWidth", 1440)
    previous = load_embedded_walkthrough_images(cfg["out"]) if reuse else {}
    images, by_path, missing = {}, {}, []

    def image_id(raw, tag):
        path = os.path.abspath(os.path.join(cfg["_base"], os.path.expanduser(raw)))
        if path in by_path:
            return by_path[path]
        if os.path.exists(path):
            wp, mime = to_webp(path, cache, width)
            src = "data:" + mime + ";base64," + base64.b64encode(open(wp, "rb").read()).decode()
        elif path in previous:
            src = previous[path]["src"]
        else:
            missing.append(path)
            return None
        wid = "w%d" % len(images)
        images[wid] = dict(src=src, name=os.path.basename(path), path=path, tag=tag, run="walkthroughs")
        by_path[path] = wid
        return wid

    def mark(kind, label, text=""):
        return '<span class="wt-mark %s"><b>%s</b>%s</span>' % (kind, _esc(label), (" " + _inline(text)) if text else "")

    out = []
    for doc in docs:
        steps_html = []
        for st in doc.get("steps", []):
            marks = []
            if st.get("manual"):
                marks.append(mark("manual", "Manual", st.get("manualReason") or ""))
            if st.get("destructive"):
                marks.append(mark("destructive", "Destructive", ("Precondition: " + st["precondition"]) if st.get("precondition") else ""))
                if st.get("skipReason"):
                    marks.append(mark("skipped", "Destructive, skipped", st["skipReason"]))
            elif st.get("skipReason"):
                marks.append(mark("skipped", "Skipped", st["skipReason"]))
            if st.get("retiredReason"):
                marks.append(mark("retired", "Retired", st["retiredReason"]))
            rows = "".join('<dt>%s</dt><dd>%s</dd>' % (label, _rich(st.get(field)))
                           for label, field in (("Intent", "intent"), ("Do", "do"), ("Expect", "expect"), ("Evidence", "evidence"))
                           if _rich(st.get(field)))
            execs = []
            for ex in st.get("executions", []):
                ids, gone = [], []
                for raw in ex.get("screenshots", []):
                    wid = image_id(raw, st.get("key", ""))
                    (ids if wid else gone).append(wid or os.path.basename(raw))
                data_set = _esc(json.dumps(ids))
                thumbs = '<div class="thumbs">%s</div>' % "".join(
                    '<img loading="lazy" data-wid="%s" data-set="%s" data-i="%d" alt="%s">' % (w, data_set, i, _esc(images[w]["name"]))
                    for i, w in enumerate(ids)) if ids else ""
                gone_html = '<div class="wt-missing">screenshot missing: %s</div>' % _esc(", ".join(gone)) if gone else ""
                status = ex.get("status", "")
                execs.append('<div class="wt-exec"><span class="pill %s">%s</span><span class="k">%s</span>%s%s</div>' % (
                    _status_class(status), _esc(str(status).upper()), _esc(ex.get("executionKey", "")), thumbs, gone_html))
            steps_html.append(
                '<div class="wt-step%s" id="wt-%s-%s"><div class="wt-head"><span class="wt-key">%s</span><span class="wt-title">%s</span></div>%s%s%s</div>' % (
                    " retired" if st.get("retiredReason") else "", _esc(doc.get("code", "")), _esc(st.get("key", "")),
                    _esc(st.get("key", "")), _inline(st.get("title", "")),
                    '<div class="wt-marks">%s</div>' % "".join(marks) if marks else "",
                    '<dl class="wt-body">%s</dl>' % rows if rows else "", "".join(execs)))

        def lst(title, items):
            body = "".join("<li>%s</li>" % _inline(i) for i in items) if items else '<li class="wt-missing">None</li>'
            return "<div><h4>%s</h4><ul>%s</ul></div>" % (title, body)

        state = doc.get("state", "")
        out.append(
            '<details class="wt-doc" open><summary><code>%s</code> %s%s<span class="n">%d steps</span></summary>%s<div class="wt-lists">%s%s</div></details>' % (
                _esc(doc.get("code", "")), _inline(doc.get("title", "")),
                ' <span class="chip %s">%s</span>' % ("fixed" if state == "reused" else "", _esc(state)) if state else "",
                len(doc.get("steps", [])), "".join(steps_html),
                lst("Unverified", doc.get("unverified") or []), lst("Open questions", doc.get("openQuestions") or [])))
    for path in missing:
        print("warning: walkthrough screenshot not found:", path, file=sys.stderr)
    section_html = ('\n\t<section id="walkthroughs">\n\t\t<h2>What was tested: walkthroughs</h2>\n'
                    '\t\t<p class="sub">Walkthrough docs and their steps, with the verdict and screenshots of each execution. These steps add nothing to the counts above.</p>\n\t\t%s\n\t</section>\n\n'
                    % "\n\t\t".join(out))
    images_script = "<script>\nconst WT_IMAGES = %s;\n%s</script>\n" % (
        json.dumps(images, ensure_ascii=False).replace("</", "<\\/"), WT_SCRIPT)
    print(f"walkthroughs: {len(docs)} docs, {sum(len(d.get('steps', [])) for d in docs)} steps, {len(images)} screenshots")
    return WT_CSS, '\t\t\t<a href="#walkthroughs">Walkthroughs</a>\n', section_html, images_script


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
    page_html = open(TEMPLATE).read().replace("/*__DATA__*/null", json.dumps(data, ensure_ascii=False).replace("</", "<\\/"))
    walkthroughs = render_walkthroughs(cfg, "--reuse" in sys.argv)
    if walkthroughs:  # optional section; without the field the page is the unchanged template output
        css, nav, section_html, images_script = walkthroughs
        page_html = (page_html.replace("</style>", css + "</style>", 1)
                     .replace('\t\t\t<a href="#bugs">', nav + '\t\t\t<a href="#bugs">', 1)
                     .replace('\t<section id="bugs">', section_html + '\t<section id="bugs">', 1)
                     .replace("</body>", images_script + "</body>", 1))
    open(cfg["out"], "w").write(page_html)

    print(f'wrote {cfg["out"]} ({os.path.getsize(cfg["out"]) / 1e6:.1f} MB)')
    by = {s: sum(1 for x in scenarios if x["status"] == s) for s in STATUSES}
    print(f"scenarios {len(scenarios)} {by} · bugs {len(bugs)} · images {len(images)}, tagged {sum(1 for v in images.values() if v['tag'])}")
    print("scenarios without screenshots:", [f'{s["doc"]} {s["key"]}' for s in scenarios if not s["images"]])
    print("bugs without scenario refs:", [b["id"] for b in bugs if not b["refs"]])


if __name__ == "__main__":
    main()
