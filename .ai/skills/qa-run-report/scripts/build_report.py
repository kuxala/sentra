#!/usr/bin/env python3
"""Build a light-theme HTML report for a multi-doc QA run.

Usage: python3 build_report.py <dir>/report.config.json [--reuse]

--reuse: keep the scenarios and screenshots already embedded in the existing report (use after
the scratch run folder is deleted) and refresh only the config texts, template and bug notes.

Reads each doc's findings.md "## Results" table, every screenshot under the run (and any
extra runs), and optional bug notes, then writes report.html with small screenshot
thumbnails embedded, plus a sibling <report>-images/ folder of full-resolution WebP that the
lightbox loads on open (keep the folder next to the HTML). See ../SKILL.md for the input contract.
"""
import base64, concurrent.futures, glob, hashlib, html, io, json, os, re, shutil, subprocess, sys, tempfile, threading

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
_warn_lock = threading.Lock()
_CWEBP = shutil.which("cwebp")
MIME_BY_EXT = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif"}
DEFAULT_IMAGE_WIDTH = 1280
DEFAULT_THUMB_WIDTH = 400
WEBP_QUALITY = 68
THUMB_QUALITY = 55


def _max_workers():
    return min(8, os.cpu_count() or 4)


def find_sidecar(path, suffix):
    """Return an existing runner-made sidecar next to either realpath(path) or path."""
    real = os.path.realpath(path)
    candidates = (real + suffix,) if real == path else (real + suffix, path + suffix)
    for candidate in candidates:
        if os.path.exists(candidate):
            return candidate
    return None


def _tmp_path(out):
    return f"{out}.{os.getpid()}.{threading.get_ident()}.tmp"


def embed_original(path):
    """Last resort: keep the source bytes. A failed encode must not abort the report."""
    global _warned_uncompressed
    with _warn_lock:
        if not _warned_uncompressed:
            print("warning: screenshot compression failed; embedding original screenshots uncompressed (larger report)", file=sys.stderr)
            _warned_uncompressed = True
    return path, MIME_BY_EXT.get(os.path.splitext(path)[1].lower(), "application/octet-stream")


def _source_size(path):
    try:
        from PIL import Image
        with Image.open(path) as im:
            return im.width, im.height
    except Exception:
        return 1 << 30, 0  # unknown: let cwebp downscale as before


WEBP_MAX_SIDE = 16383
_noted_tall = False


def keep_tall_original(path):
    """An image taller than WebP allows stays PNG. Expected, so a note rather than a warning."""
    global _noted_tall
    with _warn_lock:
        if not _noted_tall:
            print(f"note: kept PNG: taller than WebP's {WEBP_MAX_SIDE} px limit (e.g. {os.path.basename(path)}); more of these are kept silently", file=sys.stderr)
            _noted_tall = True
    return path, MIME_BY_EXT.get(os.path.splitext(path)[1].lower(), "application/octet-stream")


def to_webp(path, cache, width):
    """Returns (file, mime). Compresses to WebP with cwebp or Pillow; without either, embeds the original file."""
    sidecar = find_sidecar(path, ".full")
    if sidecar:
        return sidecar, "image/webp"
    real = os.path.realpath(path)
    digest = hashlib.sha1(f"{real}:{os.path.getmtime(real)}:{width}:q{WEBP_QUALITY}:nu".encode()).hexdigest()
    out = os.path.join(cache, digest + ".webp")
    if os.path.exists(out):
        return out, "image/webp"
    source_width, source_height = _source_size(path)
    if source_width > width:
        source_height = source_height * width / source_width
    if source_height > WEBP_MAX_SIDE:
        return keep_tall_original(path)
    tmp = _tmp_path(out)
    if _CWEBP:
        cmd = [_CWEBP, "-quiet", "-q", str(WEBP_QUALITY)]
        if source_width > width:  # cwebp -resize also upscales, and tall mobile pages then exceed WebP's 16383 px limit
            cmd += ["-resize", str(width), "0"]
        r = subprocess.run(cmd + [path, "-o", tmp])
        if r.returncode == 0:
            os.replace(tmp, out)
            return out, "image/webp"
        if os.path.exists(tmp):
            os.unlink(tmp)
    try:
        from PIL import Image
        with Image.open(path) as im:
            if im.width > width:
                im = im.resize((width, round(im.height * width / im.width)))
            im.convert("RGB").save(tmp, "WEBP", quality=WEBP_QUALITY)
        os.replace(tmp, out)
        return out, "image/webp"
    except ImportError:
        return embed_original(path)
    except Exception:
        if os.path.exists(tmp):
            os.unlink(tmp)
        return embed_original(path)


def to_thumb(path, cache, width):
    """Small JPEG for passing evidence; falls back to a narrow WebP without Pillow."""
    sidecar = find_sidecar(path, ".thumb")
    if sidecar:
        return sidecar, "image/jpeg"
    real = os.path.realpath(path)
    digest = hashlib.sha1(f"{real}:{os.path.getmtime(real)}:thumb:{width}:q{THUMB_QUALITY}".encode()).hexdigest()
    out = os.path.join(cache, digest + ".jpg")
    if os.path.exists(out):
        return out, "image/jpeg"
    tmp = _tmp_path(out)
    try:
        from PIL import Image
        with Image.open(path) as im:
            if im.width > width:
                im = im.resize((width, round(im.height * width / im.width)))
            im.convert("RGB").save(tmp, "JPEG", quality=THUMB_QUALITY, optimize=True)
        os.replace(tmp, out)
        return out, "image/jpeg"
    except ImportError:
        return to_webp(path, cache, width)
    except Exception:
        if os.path.exists(tmp):
            os.unlink(tmp)
        return to_webp(path, cache, width)


def encode_image(path, cfg, full):
    cache = os.path.join(tempfile.gettempdir(), "qa-run-report-cache")
    os.makedirs(cache, exist_ok=True)
    if find_sidecar(path, ".thumb"):  # runner-made sidecars: full size only where the step failed, never re-encode
        full = find_sidecar(path, ".full") is not None
    if full:
        f, mime = to_webp(path, cache, cfg.get("imageWidth", DEFAULT_IMAGE_WIDTH))
    else:
        f, mime = to_thumb(path, cache, cfg.get("thumbWidth", DEFAULT_THUMB_WIDTH))
    with open(f, "rb") as fh:
        return "data:" + mime + ";base64," + base64.b64encode(fh.read()).decode()


def encode_images_parallel(jobs, cfg):
    """Encode (path, full) pairs in parallel, deduplicated by (realpath, full)."""
    unique = {}
    for path, full in jobs:
        key = (os.path.realpath(path), full)
        if key not in unique:
            unique[key] = path
    if not unique:
        return {}
    if len(unique) == 1:
        (key, path), = unique.items()
        return {key: encode_image(path, cfg, key[1])}
    results = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=_max_workers()) as pool:
        futures = {pool.submit(encode_image, path, cfg, key[1]): key for key, path in unique.items()}
        for fut in concurrent.futures.as_completed(futures):
            results[futures[fut]] = fut.result()
    return results


def write_full_file(path, cfg, images_dir):
    """Full-resolution WebP for the lightbox, copied next to the report. Returns the file name inside images_dir."""
    cache = os.path.join(tempfile.gettempdir(), "qa-run-report-cache")
    os.makedirs(cache, exist_ok=True)
    f, mime = to_webp(path, cache, cfg.get("imageWidth", DEFAULT_IMAGE_WIDTH))
    ext = {"image/webp": ".webp"}.get(mime) or os.path.splitext(f)[1]
    name = hashlib.sha1(f"{os.path.realpath(path)}:{os.path.getmtime(f)}".encode()).hexdigest()[:16] + ext
    target = os.path.join(images_dir, name)
    if not os.path.exists(target):
        tmp = _tmp_path(target)
        shutil.copyfile(f, tmp)
        os.replace(tmp, target)
    return name


def attach_full_images(images, cfg):
    """Inline grids keep thumbnails; the lightbox gets a full-resolution file written beside the report, built
    in the thread pool only for images that are still thumbnail-only. Images already embedded in full need nothing."""
    jobs = {}
    for iid, im in images.items():
        if im.get("full") or not im["src"].startswith("data:image/jpeg"):
            continue
        if im.get("path") and os.path.exists(im["path"]):
            jobs.setdefault(os.path.realpath(im["path"]), []).append(iid)
    if not jobs:
        return
    out_dir = os.path.dirname(os.path.abspath(cfg["out"]))
    folder = os.path.splitext(os.path.basename(cfg["out"]))[0] + "-images"
    images_dir = os.path.join(out_dir, folder)
    os.makedirs(images_dir, exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=_max_workers()) as pool:
        futures = {pool.submit(write_full_file, path, cfg, images_dir): path for path in jobs}
        for fut in concurrent.futures.as_completed(futures):
            name = fut.result()
            for iid in jobs[futures[fut]]:
                images[iid]["full"] = folder + "/" + name


def collect_images(cfg, scenarios):
    """Full-size WebP for failed or flagged scenarios, small JPEG thumbnails for everything else."""
    scen_by = {(s["doc"], s["key"]): s for s in scenarios}
    images, runs, entries = {}, {}, []

    def add(path, doc_id, run_label, tag):
        iid = "i%d" % len(entries)
        scen = scen_by.get((doc_id, tag)) if tag else None
        full = bool(scen and (scen["status"] == "FAIL" or scen["bug"]))
        entries.append((iid, path, os.path.realpath(path), doc_id, run_label, tag, full))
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

    encoded = encode_images_parallel([(path, full) for _, path, _, _, _, _, full in entries], cfg)
    for iid, path, real, doc_id, run_label, tag, full in entries:
        images[iid] = dict(src=encoded[(real, full)], name=os.path.basename(path), path=real,
                           run=run_label, tag=tag, doc=doc_id)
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
    by_path = {os.path.realpath(v["path"]): k for k, v in images.items() if v.get("path")}
    pending = []
    pending_idx = {}
    missing = []
    icon = {"desktop": "🖥", "mobile": "📱"}

    for doc in docs:
        for st in doc.get("steps", []):
            tag = st.get("key", "")
            for ex in st.get("executions", []):
                full = _status_class(ex.get("status", "")) == "FAIL"
                for raw in ex.get("screenshots", []):
                    path = os.path.realpath(os.path.join(cfg["_base"], os.path.expanduser(raw)))
                    if path in by_path or not os.path.exists(path):
                        continue
                    if path in pending_idx:
                        if full:
                            idx = pending_idx[path]
                            pending[idx] = (pending[idx][0], pending[idx][1], pending[idx][2], True)
                    else:
                        iid = "i%d" % (len(images) + len(pending))
                        pending_idx[path] = len(pending)
                        pending.append((iid, path, tag, full))

    if pending:
        encoded = encode_images_parallel([(path, full) for _, path, _, full in pending], cfg)
        for iid, path, tag, full in pending:
            images[iid] = dict(src=encoded[(path, full)], name=os.path.basename(path), path=path,
                               run="walkthroughs", tag=tag, doc="walkthroughs")
            by_path[path] = iid

    def image_id(raw):
        path = os.path.realpath(os.path.join(cfg["_base"], os.path.expanduser(raw)))
        if path in by_path:
            return by_path[path]
        missing.append(path)
        return None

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
                ids = [i for i in (image_id(r) for r in ex.get("screenshots", [])) if i]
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
    attach_full_images(images, cfg)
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
