/**
 * P5 visual deterministic check: DOM geometry only, no model judgement.
 *
 * Heuristics (geometry checks, not proof that every finding is unintended). Every threshold lives in
 * `VISUAL_THRESHOLDS` below; the same values are written into `VS/findings.md`.
 * - overflow: the document is wider than the layout viewport (scrollWidth > clientWidth + tolerance). Offenders are the
 *   widest visible elements whose right edge passes the viewport and that no clipping ancestor or fixed layer explains
 *   (outermost first, at most `maxOverflowOffenders`). With no identifiable element, the `html` element is reported.
 * - clipped-text: a visible element with its own text whose overflow is hidden/clip and whose content is wider/taller
 *   than its box by more than the tolerance. A computed `-webkit-line-clamp` or `text-overflow: ellipsis` on the element (or a
 *   clipping ancestor) is intentional truncation: never an issue, only counted in `intentionalTruncations`.
 * - overlap: two visible interactive elements (links, buttons, inputs, selects, textareas, summaries, ARIA button/link/tab
 *   roles) whose visible boxes (clipped by scroll containers) intersect by at least `overlapMinSidePx` on both sides and
 *   by at least `overlapMinAreaRatio` of the smaller box. Parent/child (ancestor) pairs are excluded, and so is any pair where
 *   either element or an ancestor is `position: fixed` or `sticky` (bars and headers over scrolled content).
 * - ignored: display none, visibility hidden, opacity 0, aria-hidden / hidden / inert subtrees, boxes under
 *   `minVisibleSidePx`, boxes wholly above/left of the page origin or beyond the scrollable width (skip links), elements
 *   clipped away by an ancestor, pointer-events none elements, and anything inside a fixed/sticky decorative layer
 *   (aria-hidden or pointer-events none).
 * - mobile caveat: a mobile (touch) context lays out a page without a viewport meta at 980 CSS px. The checks measure the
 *   real layout viewport and report the difference as a caveat, never as overflow.
 *
 * The in-page code is a string, called as an expression with JSON arguments, so the TypeScript loader cannot inject helpers into it.
 */

import { createHash } from "node:crypto";
import type { VisualIssue } from "@sentra/contracts";
import type { Page } from "playwright";

export interface VisualThresholds {
  /** Pixels of slack before a width/height difference counts (sub-pixel rounding). */
  tolerancePx: number;
  /** Boxes narrower or shorter than this are treated as hidden / visually-hidden helpers. */
  minVisibleSidePx: number;
  /** An overlap needs at least this intersection width and height. */
  overlapMinSidePx: number;
  /** An overlap needs at least this share of the smaller box's area. */
  overlapMinAreaRatio: number;
  maxOverflowOffenders: number;
  maxIssuesPerKind: number;
  maxInteractiveElements: number;
  maxSelectorLength: number;
}

export const VISUAL_THRESHOLDS: VisualThresholds = {
  tolerancePx: 1,
  minVisibleSidePx: 2,
  overlapMinSidePx: 4,
  overlapMinAreaRatio: 0.1,
  maxOverflowOffenders: 5,
  maxIssuesPerKind: 20,
  maxInteractiveElements: 400,
  maxSelectorLength: 240,
};

export type VisualIssueKind = VisualIssue["kind"];

export interface GeometryBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RawGeometryIssue {
  kind: VisualIssueKind;
  selector: string;
  /** Overlap only: the other element. */
  otherSelector: string | null;
  box: GeometryBox;
  detail: string;
}

export interface MeasuredViewport {
  /** Layout viewport width in CSS px (documentElement.clientWidth). */
  layoutWidth: number;
  /** Widest the document lays out (scrollWidth). */
  documentWidth: number;
  hasViewportMeta: boolean;
}

export interface RawGeometryResult {
  viewport: MeasuredViewport;
  issues: RawGeometryIssue[];
  /** Interactive elements beyond `maxInteractiveElements` were not compared. */
  overlapTruncated: boolean;
  /** Clipped texts skipped because a line clamp or text-overflow ellipsis cuts them on purpose. Not issues. */
  intentionalTruncations: number;
}

const IN_PAGE_SCRIPT = String.raw`(function (t) {
  var root = document.documentElement;
  window.scrollTo(0, 0);
  var viewportWidth = root.clientWidth;
  var documentWidth = Math.max(root.scrollWidth, document.body ? document.body.scrollWidth : 0);
  var out = { viewport: { layoutWidth: viewportWidth, documentWidth: documentWidth, hasViewportMeta: !!document.querySelector('meta[name="viewport"]') }, issues: [], overlapTruncated: false, intentionalTruncations: 0 };

  function round(n) { return Math.round(n * 10) / 10; }
  function boxOf(r) { return { x: round(r.left + window.scrollX), y: round(r.top + window.scrollY), width: round(r.width), height: round(r.height) }; }

  function selectorFor(el) {
    if (el === root) return 'html';
    var parts = [];
    var node = el;
    while (node && node.nodeType === 1 && node !== root) {
      var testid = node.getAttribute('data-testid');
      if (testid && document.querySelectorAll('[data-testid="' + CSS.escape(testid) + '"]').length === 1) {
        parts.unshift('[data-testid="' + CSS.escape(testid) + '"]');
        break;
      }
      if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
        parts.unshift('#' + CSS.escape(node.id));
        break;
      }
      var tag = node.tagName.toLowerCase();
      var parent = node.parentElement;
      var same = parent ? Array.prototype.filter.call(parent.children, function (c) { return c.tagName === node.tagName; }) : [node];
      parts.unshift(same.length > 1 ? tag + ':nth-of-type(' + (same.indexOf(node) + 1) + ')' : tag);
      node = parent;
    }
    var text = parts.join(' > ');
    return text.length > t.maxSelectorLength ? text.slice(text.length - t.maxSelectorLength) : text;
  }

  function fullyClipped(s) {
    if (s.position === 'absolute' || s.position === 'fixed') {
      var c = s.clip.replace(/\s+/g, '');
      if (c === 'rect(0px,0px,0px,0px)' || c === 'rect(0,0,0,0)' || c === 'rect(1px,1px,1px,1px)') return true;
    }
    var cp = s.clipPath.replace(/\s+/g, '');
    return /^inset\((50|[5-9][0-9]|100)(\.\d+)?%(,(50|[5-9][0-9]|100)(\.\d+)?%){0,3}\)$/.test(cp) || cp === 'inset(50%)';
  }

  // The standard visually-hidden pattern (sr-only): the element or an ancestor is fully clipped or a 1px overflow-hidden box.
  function visuallyHidden(el) {
    for (var n = el; n && n !== root; n = n.parentElement) {
      var s = getComputedStyle(n);
      if (fullyClipped(s)) return true;
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
        var nr = n.getBoundingClientRect();
        if (nr.width <= 1 && nr.height <= 1) return true;
      }
    }
    return false;
  }

  function hiddenByDesign(el) {
    if (el.closest('[aria-hidden="true"], [hidden], [inert]')) return true;
    if (visuallyHidden(el)) return true;
    if (typeof el.checkVisibility === 'function') {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return true;
    } else {
      var s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility !== 'visible' || Number(s.opacity) === 0) return true;
    }
    return false;
  }

  function tinyBox(r) { return r.width < t.minVisibleSidePx || r.height < t.minVisibleSidePx; }

  function offscreenByDesign(r) {
    var pageLeft = r.left + window.scrollX;
    return r.right + window.scrollX <= 0 || r.bottom + window.scrollY <= 0 || pageLeft >= Math.max(documentWidth, viewportWidth);
  }

  function clippingAncestors(el) {
    var list = [];
    for (var p = el.parentElement; p && p !== document.body && p !== root; p = p.parentElement) {
      var s = getComputedStyle(p);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') list.push({ node: p, style: s });
    }
    return list;
  }

  function visibleRect(el) {
    var r = el.getBoundingClientRect();
    var left = r.left, top = r.top, right = r.right, bottom = r.bottom;
    var clips = clippingAncestors(el);
    for (var i = 0; i < clips.length; i += 1) {
      var cr = clips[i].node.getBoundingClientRect();
      if (clips[i].style.overflowX !== 'visible') { left = Math.max(left, cr.left); right = Math.min(right, cr.right); }
      if (clips[i].style.overflowY !== 'visible') { top = Math.max(top, cr.top); bottom = Math.min(bottom, cr.bottom); }
    }
    if (right <= left || bottom <= top) return null;
    return { left: left, top: top, right: right, bottom: bottom, width: right - left, height: bottom - top };
  }

  function fixedLayer(el) {
    for (var n = el; n && n !== root; n = n.parentElement) {
      var s = getComputedStyle(n);
      if (s.position === 'fixed' || s.position === 'sticky') return n;
    }
    return null;
  }

  function inDecorativeFixedLayer(el) {
    var layer = fixedLayer(el);
    if (!layer) return false;
    return layer.closest('[aria-hidden="true"]') !== null || getComputedStyle(layer).pointerEvents === 'none';
  }

  function truncatesOnPurpose(el) {
    for (var n = el; n && n !== document.body && n !== root; n = n.parentElement) {
      var s = getComputedStyle(n);
      var clips = s.overflowX !== 'visible' || s.overflowY !== 'visible';
      if (!clips) continue;
      if (s.webkitLineClamp !== 'none' && s.webkitLineClamp !== '') return true;
      if (s.textOverflow === 'ellipsis') return true;
    }
    return false;
  }

  function pushIssue(issue) { out.issues.push(issue); }

  // ---- overflow
  if (documentWidth > viewportWidth + t.tolerancePx) {
    var candidates = [];
    var all = document.body ? document.body.querySelectorAll('*') : [];
    for (var a = 0; a < all.length; a += 1) {
      var el = all[a];
      var rect = el.getBoundingClientRect();
      if (tinyBox(rect) || rect.right <= viewportWidth + t.tolerancePx) continue;
      if (hiddenByDesign(el) || fixedLayer(el)) continue;
      var clipped = false;
      var clips = clippingAncestors(el);
      for (var c = 0; c < clips.length; c += 1) {
        if (clips[c].style.overflowX !== 'visible') { clipped = true; break; }
      }
      if (clipped) continue;
      candidates.push({ el: el, rect: rect, overshoot: rect.right - viewportWidth, order: a });
    }
    candidates.sort(function (x, y) { return y.overshoot - x.overshoot || x.order - y.order; });
    var chosen = [];
    for (var k = 0; k < candidates.length && chosen.length < t.maxOverflowOffenders; k += 1) {
      var inside = chosen.some(function (picked) { return picked.el.contains(candidates[k].el); });
      if (!inside) chosen.push(candidates[k]);
    }
    if (chosen.length === 0) {
      pushIssue({ kind: 'overflow', selector: 'html', otherSelector: null, box: { x: 0, y: 0, width: documentWidth, height: round(root.scrollHeight) }, detail: 'document is ' + documentWidth + 'px wide in a ' + viewportWidth + 'px layout viewport (no single element identified)' });
    }
    chosen.forEach(function (item) {
      pushIssue({ kind: 'overflow', selector: selectorFor(item.el), otherSelector: null, box: boxOf(item.rect), detail: 'right edge at ' + round(item.rect.right) + 'px, ' + round(item.overshoot) + 'px past the ' + viewportWidth + 'px layout viewport (document ' + documentWidth + 'px wide)' });
    });
  }

  // ---- clipped text
  var textIssues = 0;
  var textNodes = document.body ? document.body.querySelectorAll('*') : [];
  for (var b = 0; b < textNodes.length && textIssues < t.maxIssuesPerKind; b += 1) {
    var node2 = textNodes[b];
    var hasOwnText = Array.prototype.some.call(node2.childNodes, function (child) { return child.nodeType === 3 && child.nodeValue.trim().length > 0; });
    if (!hasOwnText) continue;
    var style = getComputedStyle(node2);
    var clipsX = style.overflowX === 'hidden' || style.overflowX === 'clip';
    var clipsY = style.overflowY === 'hidden' || style.overflowY === 'clip';
    if (!clipsX && !clipsY) continue;
    var r2 = node2.getBoundingClientRect();
    if (tinyBox(r2) || hiddenByDesign(node2)) continue;
    var wideBy = clipsX ? node2.scrollWidth - node2.clientWidth : 0;
    var highBy = clipsY ? node2.scrollHeight - node2.clientHeight : 0;
    if (wideBy <= t.tolerancePx && highBy <= t.tolerancePx) continue;
    if (truncatesOnPurpose(node2)) { out.intentionalTruncations += 1; continue; }
    textIssues += 1;
    var cause = [];
    if (wideBy > t.tolerancePx) cause.push('content ' + node2.scrollWidth + 'px wide in a ' + node2.clientWidth + 'px box');
    if (highBy > t.tolerancePx) cause.push('content ' + node2.scrollHeight + 'px tall in a ' + node2.clientHeight + 'px box');
    pushIssue({ kind: 'clipped-text', selector: selectorFor(node2), otherSelector: null, box: boxOf(r2), detail: cause.join(', ') + ' (overflow ' + style.overflowX + '/' + style.overflowY + ')' });
  }

  // ---- overlap
  var interactive = Array.prototype.slice.call(document.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"]'));
  var items = [];
  for (var d = 0; d < interactive.length; d += 1) {
    var cand = interactive[d];
    var full = cand.getBoundingClientRect();
    if (tinyBox(full) || offscreenByDesign(full) || hiddenByDesign(cand)) continue;
    if (getComputedStyle(cand).pointerEvents === 'none' || inDecorativeFixedLayer(cand)) continue;
    var seen = visibleRect(cand);
    if (!seen || tinyBox(seen)) continue;
    items.push({ el: cand, rect: seen, fixed: fixedLayer(cand) !== null });
  }
  if (items.length > t.maxInteractiveElements) { items = items.slice(0, t.maxInteractiveElements); out.overlapTruncated = true; }
  var overlaps = 0;
  for (var i2 = 0; i2 < items.length && overlaps < t.maxIssuesPerKind; i2 += 1) {
    for (var j2 = i2 + 1; j2 < items.length && overlaps < t.maxIssuesPerKind; j2 += 1) {
      var first = items[i2], second = items[j2];
      if (first.fixed || second.fixed) continue;
      if (first.el.contains(second.el) || second.el.contains(first.el)) continue;
      var width = Math.min(first.rect.right, second.rect.right) - Math.max(first.rect.left, second.rect.left);
      var height = Math.min(first.rect.bottom, second.rect.bottom) - Math.max(first.rect.top, second.rect.top);
      if (width < t.overlapMinSidePx || height < t.overlapMinSidePx) continue;
      var smaller = Math.min(first.rect.width * first.rect.height, second.rect.width * second.rect.height);
      if (width * height < smaller * t.overlapMinAreaRatio) continue;
      overlaps += 1;
      var left = Math.max(first.rect.left, second.rect.left);
      var top = Math.max(first.rect.top, second.rect.top);
      var secondSelector = selectorFor(second.el);
      pushIssue({ kind: 'overlap', selector: selectorFor(first.el), otherSelector: secondSelector, box: { x: round(left + window.scrollX), y: round(top + window.scrollY), width: round(width), height: round(height) }, detail: 'overlaps ' + secondSelector + ' by ' + round(width) + 'x' + round(height) + 'px (' + Math.round((width * height / smaller) * 100) + '% of the smaller box)' });
    }
  }
  return out;
})`;

const HIGHLIGHT_SCRIPT = String.raw`(function (boxes) {
  var layer = document.createElement('div');
  layer.setAttribute('data-sentra-highlight', '');
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483647';
  boxes.forEach(function (box, index) {
    var mark = document.createElement('div');
    mark.style.cssText = 'position:absolute;box-sizing:border-box;border:2px solid #e11d48;background:rgba(225,29,72,0.14);left:' + box.x + 'px;top:' + box.y + 'px;width:' + box.width + 'px;height:' + box.height + 'px';
    var tag = document.createElement('span');
    tag.textContent = String(index + 1);
    tag.style.cssText = 'position:absolute;left:0;top:0;background:#e11d48;color:#fff;font:700 11px/1 monospace;padding:2px 4px';
    mark.appendChild(tag);
    layer.appendChild(mark);
  });
  document.body.appendChild(layer);
})`;

const CLEAR_HIGHLIGHT_SCRIPT = `(function () { document.querySelectorAll('[data-sentra-highlight]').forEach(function (n) { n.remove(); }); })`;

function isBox(value: unknown): value is GeometryBox {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return ["x", "y", "width", "height"].every((key) => typeof record[key] === "number");
}

function isRawIssue(value: unknown): value is RawGeometryIssue {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    (record.kind === "overflow" || record.kind === "clipped-text" || record.kind === "overlap") &&
    typeof record.selector === "string" &&
    (record.otherSelector === null || typeof record.otherSelector === "string") &&
    isBox(record.box) &&
    typeof record.detail === "string"
  );
}

function parseRawResult({ value }: { value: unknown }): RawGeometryResult {
  if (typeof value !== "object" || value === null) {
    throw new Error("geometry check returned no object");
  }
  const record = value as Record<string, unknown>;
  const viewport = record.viewport as Record<string, unknown> | undefined;
  if (
    viewport === undefined ||
    typeof viewport.layoutWidth !== "number" ||
    typeof viewport.documentWidth !== "number" ||
    typeof viewport.hasViewportMeta !== "boolean" ||
    !Array.isArray(record.issues) ||
    !record.issues.every(isRawIssue) ||
    typeof record.overlapTruncated !== "boolean" ||
    typeof record.intentionalTruncations !== "number"
  ) {
    throw new Error("geometry check returned an unexpected shape");
  }
  return {
    viewport: { layoutWidth: viewport.layoutWidth, documentWidth: viewport.documentWidth, hasViewportMeta: viewport.hasViewportMeta },
    issues: record.issues,
    overlapTruncated: record.overlapTruncated,
    intentionalTruncations: record.intentionalTruncations,
  };
}

export interface GeometryCheckParams {
  page: Page;
  thresholds?: VisualThresholds;
}

/** Runs the three geometry checks on the page as it is now. Read-only apart from scrolling to the top. */
export async function runGeometryChecks({ page, thresholds = VISUAL_THRESHOLDS }: GeometryCheckParams): Promise<RawGeometryResult> {
  const value: unknown = await page.evaluate(`${IN_PAGE_SCRIPT}(${JSON.stringify(thresholds)})`);
  return parseRawResult({ value });
}

export interface HighlightParams {
  page: Page;
  boxes: GeometryBox[];
}

/** Draws numbered outlines (page coordinates) for a screenshot. Always pair with `clearHighlights`. */
export async function drawHighlights({ page, boxes }: HighlightParams): Promise<void> {
  await page.evaluate(`${HIGHLIGHT_SCRIPT}(${JSON.stringify(boxes)})`);
}

export async function clearHighlights({ page }: { page: Page }): Promise<void> {
  await page.evaluate(`${CLEAR_HIGHLIGHT_SCRIPT}()`);
}

export interface BuildIssuesParams {
  raw: RawGeometryResult;
  route: string;
  viewportWidth: number;
}

function signatureFor({ kind, route, viewportWidth, selectors }: { kind: VisualIssueKind; route: string; viewportWidth: number; selectors: string[] }): string {
  const digest = createHash("sha256").update([kind, route, String(viewportWidth), ...selectors].join("\u0000")).digest("hex").slice(0, 16);
  return `visual-${kind}-${digest}`;
}

/**
 * Contract issues with a stable signature: kind + route + viewport width + element selector(s) only. Boxes, pixel
 * amounts and run ids never enter it, so triage and repro at the same thresholds see the same defect. An overlap
 * signs the sorted selector pair.
 */
export function buildVisualIssues({ raw, route, viewportWidth }: BuildIssuesParams): VisualIssue[] {
  return raw.issues.map((issue) => {
    const selectors = issue.otherSelector === null ? [issue.selector] : [issue.selector, issue.otherSelector].sort();
    return {
      signature: signatureFor({ kind: issue.kind, route, viewportWidth, selectors }),
      kind: issue.kind,
      route,
      viewportWidth,
      selector: issue.selector,
      box: issue.box,
      detail: issue.detail,
    };
  });
}

export interface ViewportCaveatParams {
  viewport: MeasuredViewport;
  deviceWidth: number;
}

/** Non-null when the layout viewport differs from the device width (a mobile context without a viewport meta lays out at 980 px). */
export function viewportCaveat({ viewport, deviceWidth }: ViewportCaveatParams): string | null {
  if (Math.abs(viewport.layoutWidth - deviceWidth) <= VISUAL_THRESHOLDS.tolerancePx) {
    return null;
  }
  const cause = viewport.hasViewportMeta ? "its viewport meta sets a different width" : "it has no viewport meta, so a mobile browser lays it out at that width";
  return `caveat: layout viewport is ${viewport.layoutWidth} CSS px, not the ${deviceWidth} px device width, because ${cause}; geometry is measured against ${viewport.layoutWidth} px`;
}

export function thresholdSummary({ thresholds = VISUAL_THRESHOLDS }: { thresholds?: VisualThresholds } = {}): string {
  return [
    `tolerance ${thresholds.tolerancePx}px`,
    `min visible side ${thresholds.minVisibleSidePx}px`,
    `overlap needs >= ${thresholds.overlapMinSidePx}px on both sides and >= ${Math.round(thresholds.overlapMinAreaRatio * 100)}% of the smaller box`,
    `up to ${thresholds.maxOverflowOffenders} overflow offenders and ${thresholds.maxIssuesPerKind} issues per kind`,
    `${thresholds.maxInteractiveElements} interactive elements compared`,
  ].join("; ");
}
