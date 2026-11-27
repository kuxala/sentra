import type { Backdrop, BackdropConfig, Motif, SolidName } from './types';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Shape {
  vertices: Vec3[];
  edges: Array<[number, number]>;
}

type Form = { kind: 'shape'; shape: Shape } | { kind: 'glyph'; text: string };

interface Body {
  form: Form;
  /** Position in viewport fractions. */
  x: number;
  y: number;
  /** 0.3 (far) … 1 (near): scales size, opacity and parallax. */
  depth: number;
  size: number;
  angle: Vec3;
  spin: Vec3;
  drift: { x: number; y: number };
  push: number;
  accent: boolean;
}

const PHI = (1 + Math.sqrt(5)) / 2;
const TAU = Math.PI * 2;

/* ───────────── shape builders ───────────── */

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Every sign combination of a coordinate triple, deduplicated (zeros stay zero). */
function signed(triple: readonly [number, number, number]): number[][] {
  const seen = new Set<string>();
  const out: number[][] = [];
  for (const sx of [1, -1]) for (const sy of [1, -1]) for (const sz of [1, -1]) {
    const point = [triple[0] * sx, triple[1] * sy, triple[2] * sz];
    const key = point.map((value) => value.toFixed(4)).join(',');
    if (!seen.has(key)) {
      seen.add(key);
      out.push(point);
    }
  }
  return out;
}

const cyclic = (triple: readonly [number, number, number]): number[][] => [
  ...signed(triple),
  ...signed([triple[2], triple[0], triple[1]]),
  ...signed([triple[1], triple[2], triple[0]]),
];

/** Regular/uniform solids: edges = vertex pairs at the minimum distance. */
function solid(points: number[][]): Shape {
  const radius = Math.max(...points.map(([x, y, z]) => Math.hypot(x, y, z)));
  const vertices = points.map(([x, y, z]) => ({ x: x / radius, y: y / radius, z: z / radius }));
  let minimum = Infinity;
  for (let a = 0; a < vertices.length; a++) for (let b = a + 1; b < vertices.length; b++) {
    minimum = Math.min(minimum, distance(vertices[a], vertices[b]));
  }
  const edges: Array<[number, number]> = [];
  for (let a = 0; a < vertices.length; a++) for (let b = a + 1; b < vertices.length; b++) {
    if (Math.abs(distance(vertices[a], vertices[b]) - minimum) < 1e-3) edges.push([a, b]);
  }
  return { vertices, edges };
}

/** Incremental builder for shapes with explicit edges. */
class ShapeBuilder {
  readonly vertices: Vec3[] = [];
  readonly edges: Array<[number, number]> = [];

  point(x: number, y: number, z: number): number {
    this.vertices.push({ x, y, z });
    return this.vertices.length - 1;
  }

  line(a: number, b: number): void {
    this.edges.push([a, b]);
  }

  /** Closed polyline through the given points. */
  loop(points: Vec3[]): number[] {
    const indices = points.map((point) => this.point(point.x, point.y, point.z));
    indices.forEach((index, position) => this.line(index, indices[(position + 1) % indices.length]));
    return indices;
  }

  /** Box from min/max corners: 8 vertices, 12 edges. */
  box(min: Vec3, max: Vec3): void {
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((bits) =>
      this.point(bits & 1 ? max.x : min.x, bits & 2 ? max.y : min.y, bits & 4 ? max.z : min.z),
    );
    for (let a = 0; a < 8; a++) for (const bit of [1, 2, 4]) if (!(a & bit)) this.line(corners[a], corners[a | bit]);
  }

  build(): Shape {
    return { vertices: this.vertices, edges: this.edges };
  }
}

/** Circle in the XZ plane (around the Y axis) at height y. */
function ringXZ(radius: number, y: number, count: number): Vec3[] {
  return Array.from({ length: count }, (_, step) => {
    const angle = (step / count) * TAU;
    return { x: Math.cos(angle) * radius, y, z: Math.sin(angle) * radius };
  });
}

/** Circle in the XY plane (facing the viewer) at depth z. */
function ringXY(radius: number, z: number, count: number): Vec3[] {
  return Array.from({ length: count }, (_, step) => {
    const angle = (step / count) * TAU;
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, z };
  });
}

function globe(): Shape {
  const builder = new ShapeBuilder();
  for (const latitude of [-60, -30, 0, 30, 60]) {
    const radians = (latitude * Math.PI) / 180;
    builder.loop(ringXZ(Math.cos(radians), Math.sin(radians), 32));
  }
  for (let meridian = 0; meridian < 8; meridian++) {
    const longitude = (meridian / 8) * TAU;
    let previous = -1;
    for (let latitude = -90; latitude <= 90; latitude += 15) {
      const radians = (latitude * Math.PI) / 180;
      const index = builder.point(
        Math.cos(radians) * Math.cos(longitude),
        Math.sin(radians),
        Math.cos(radians) * Math.sin(longitude),
      );
      if (previous >= 0) builder.line(previous, index);
      previous = index;
    }
  }
  return builder.build();
}

function coin(): Shape {
  const builder = new ShapeBuilder();
  const front = builder.loop(ringXY(1, 0.14, 28));
  const back = builder.loop(ringXY(1, -0.14, 28));
  builder.loop(ringXY(0.72, 0.14, 28));
  for (let step = 0; step < 28; step += 2) builder.line(front[step], back[step]);
  return builder.build();
}

function cylinder(): Shape {
  const builder = new ShapeBuilder();
  const top = builder.loop(ringXZ(0.75, -0.9, 24));
  builder.loop(ringXZ(0.75, -0.3, 24));
  builder.loop(ringXZ(0.75, 0.3, 24));
  const bottom = builder.loop(ringXZ(0.75, 0.9, 24));
  for (const step of [0, 6, 12, 18]) builder.line(top[step], bottom[step]);
  return builder.build();
}

function bars(): Shape {
  const builder = new ShapeBuilder();
  [0.5, 1.1, 0.8, 1.6].forEach((height, column) => {
    const left = -0.95 + column * 0.5;
    builder.box({ x: left, y: 0.8 - height, z: -0.18 }, { x: left + 0.36, y: 0.8, z: 0.18 });
  });
  return builder.build();
}

function chip(): Shape {
  const builder = new ShapeBuilder();
  builder.box({ x: -0.6, y: -0.6, z: -0.08 }, { x: 0.6, y: 0.6, z: 0.08 });
  builder.box({ x: -0.3, y: -0.3, z: 0.08 }, { x: 0.3, y: 0.3, z: 0.14 });
  for (const offset of [-0.4, -0.13, 0.13, 0.4]) {
    for (const [inner, outer, vertical] of [[0.6, 0.95, false], [-0.6, -0.95, false], [0.6, 0.95, true], [-0.6, -0.95, true]] as const) {
      const a = vertical ? builder.point(offset, inner, 0) : builder.point(inner, offset, 0);
      const b = vertical ? builder.point(offset, outer, 0) : builder.point(outer, offset, 0);
      builder.line(a, b);
    }
  }
  return builder.build();
}

function pyramid(): Shape {
  const builder = new ShapeBuilder();
  const base = builder.loop([
    { x: -0.8, y: 0.6, z: -0.8 }, { x: 0.8, y: 0.6, z: -0.8 }, { x: 0.8, y: 0.6, z: 0.8 }, { x: -0.8, y: 0.6, z: 0.8 },
  ]);
  const apex = builder.point(0, -0.9, 0);
  for (const corner of base) builder.line(corner, apex);
  return builder.build();
}

function ring(): Shape {
  const builder = new ShapeBuilder();
  const outer = builder.loop(ringXY(1, 0, 36));
  const inner = builder.loop(ringXY(0.62, 0, 36));
  for (let step = 0; step < 36; step += 3) builder.line(outer[step], inner[step]);
  return builder.build();
}

/** Three stacked plates — layers, stacks, "the platform". */
function stack(): Shape {
  const builder = new ShapeBuilder();
  for (const y of [-0.55, 0, 0.55]) {
    builder.loop([
      { x: 0, y, z: -0.95 }, { x: 0.95, y, z: 0 }, { x: 0, y, z: 0.95 }, { x: -0.95, y, z: 0 },
    ]);
  }
  return builder.build();
}

/** Clock face: rim, 12 ticks, two hands — time tracking, schedules. */
function clock(): Shape {
  const builder = new ShapeBuilder();
  builder.loop(ringXY(1, 0, 40));
  builder.loop(ringXY(1, -0.12, 40));
  for (let hour = 0; hour < 12; hour++) {
    const angle = (hour / 12) * TAU;
    const inner = hour % 3 === 0 ? 0.74 : 0.84;
    builder.line(
      builder.point(Math.cos(angle) * inner, Math.sin(angle) * inner, 0),
      builder.point(Math.cos(angle) * 0.94, Math.sin(angle) * 0.94, 0),
    );
  }
  const center = builder.point(0, 0, 0);
  builder.line(center, builder.point(0, -0.6, 0));
  builder.line(center, builder.point(0.42, 0.18, 0));
  return builder.build();
}

/** Eye: almond outline, iris and pupil rings — vision, attention, privacy. */
function eye(): Shape {
  const builder = new ShapeBuilder();
  const outline: Vec3[] = [];
  for (let step = 0; step <= 24; step++) {
    const x = -1 + (step / 24) * 2;
    outline.push({ x, y: -0.5 * (1 - x * x), z: 0 });
  }
  for (let step = 23; step >= 1; step--) {
    const x = -1 + (step / 24) * 2;
    outline.push({ x, y: 0.5 * (1 - x * x), z: 0 });
  }
  builder.loop(outline);
  builder.loop(ringXY(0.42, 0.05, 28));
  builder.loop(ringXY(0.16, 0.1, 16));
  return builder.build();
}

const SHAPES: Record<SolidName, Shape> = {
  tetra: solid([[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]),
  cube: solid(signed([1, 1, 1])),
  octa: solid(cyclic([1, 0, 0])),
  icosa: solid(cyclic([0, 1, PHI])),
  dodeca: solid([...signed([1, 1, 1]), ...cyclic([0, 1 / PHI, PHI])]),
  cubocta: solid(cyclic([1, 1, 0])),
  globe: globe(),
  coin: coin(),
  cylinder: cylinder(),
  bars: bars(),
  chip: chip(),
  pyramid: pyramid(),
  ring: ring(),
  stack: stack(),
  clock: clock(),
  eye: eye(),
};

/* ───────────── animation ───────────── */

function rotate(point: Vec3, angle: Vec3): Vec3 {
  const cosX = Math.cos(angle.x), sinX = Math.sin(angle.x);
  const cosY = Math.cos(angle.y), sinY = Math.sin(angle.y);
  const cosZ = Math.cos(angle.z), sinZ = Math.sin(angle.z);
  const y1 = point.y * cosX - point.z * sinX;
  const z1 = point.y * sinX + point.z * cosX;
  const x2 = point.x * cosY + z1 * sinY;
  const z2 = -point.x * sinY + z1 * cosY;
  return { x: x2 * cosZ - y1 * sinZ, y: x2 * sinZ + y1 * cosZ, z: z2 };
}

const between = (min: number, max: number): number => min + Math.random() * (max - min);

function toForm(motif: Motif): Form {
  return motif.kind === 'glyph' ? { kind: 'glyph', text: motif.text } : { kind: 'shape', shape: SHAPES[motif.shape] };
}

function createBody(form: Form, hero: boolean): Body {
  const depth = hero ? 1 : between(0.3, 1);
  const glyph = form.kind === 'glyph';
  // Field motifs live in the side margins so they never sit behind content.
  const sideX = Math.random() < 0.5 ? between(0.01, 0.13) : between(0.87, 0.99);
  return {
    form,
    x: hero ? 0.72 : sideX,
    y: hero ? 0.46 : between(0.08, 0.92),
    depth,
    size: hero ? 0 : between(16, 60) * depth * (glyph ? 1.5 : 1),
    // glyphs only spin around Y so they stay readable
    angle: { x: glyph ? 0 : between(0, 6), y: between(0, 6), z: glyph ? 0 : between(0, 6) },
    spin: {
      x: glyph ? 0 : between(-0.002, 0.002),
      y: between(0.0015, 0.004) * (Math.random() < 0.5 ? -1 : 1),
      z: glyph ? 0 : between(-0.001, 0.001),
    },
    drift: { x: 0, y: between(-0.000015, 0.000015) },
    push: 0,
    accent: !hero && Math.random() < 0.15,
  };
}

/** Reads a token from the active theme. */
function themeToken(token: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  return value || fallback;
}

/**
 * Drifting wireframe motifs on a canvas behind the stage — solids and glyphs chosen per deck
 * (deck.backdrop). Everything parallax-shifts on each slide change; one large hero shape appears
 * on slides with `backdrop: 'hero'`.
 */
export class MotifField {
  private readonly context: CanvasRenderingContext2D;
  private readonly bodies: Body[];
  private readonly hero: Body;
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private fieldAlpha = 0;
  private heroAlpha = 0;
  private target: Backdrop = 'field';
  private enabled = true;
  private width = 0;
  private height = 0;
  private wire = '70, 64, 52';
  private wireAccent = '255, 90, 31';
  private glyphFont = 'system-ui, sans-serif';

  constructor(private readonly canvas: HTMLCanvasElement, config: BackdropConfig) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('2D canvas unavailable');
    this.context = context;
    const forms = config.field.map(toForm);
    this.bodies = Array.from({ length: config.count ?? 8 }, (_, index) => createBody(forms[index % forms.length], false));
    this.hero = createBody({ kind: 'shape', shape: SHAPES[config.hero] }, true);
    this.resize();
    this.refreshColors();
    addEventListener('resize', () => this.resize());
    requestAnimationFrame(() => this.frame());
  }

  setBackdrop(backdrop: Backdrop): void {
    this.target = backdrop;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** Call after switching `data-theme`. */
  refreshColors(): void {
    this.wire = themeToken('--wire', this.wire);
    this.wireAccent = themeToken('--wire-accent', this.wireAccent);
    this.glyphFont = themeToken('--display', this.glyphFont);
  }

  /** Parallax kick on slide change: motifs shift (near ones further) and spring back home. */
  nudge(direction: number): void {
    for (const body of this.bodies) body.push += -direction * 90 * body.depth;
    this.hero.push += -direction * 90;
  }

  private resize(): void {
    const ratio = devicePixelRatio || 1;
    this.width = innerWidth;
    this.height = innerHeight;
    this.canvas.width = this.width * ratio;
    this.canvas.height = this.height * ratio;
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.hero.size = Math.min(this.width, this.height) * 0.24;
  }

  private frame(): void {
    const fieldGoal = this.enabled && this.target !== 'off' ? (this.target === 'hero' ? 0.55 : 1) : 0;
    const heroGoal = this.enabled && this.target === 'hero' ? 1 : 0;
    this.fieldAlpha += (fieldGoal - this.fieldAlpha) * 0.06;
    this.heroAlpha += (heroGoal - this.heroAlpha) * 0.05;

    const ratio = devicePixelRatio || 1;
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.context.clearRect(0, 0, this.width, this.height);
    for (const body of this.bodies) {
      this.step(body, true);
      this.draw(body, this.fieldAlpha);
    }
    this.step(this.hero, false);
    this.draw(this.hero, this.heroAlpha);
    requestAnimationFrame(() => this.frame());
  }

  private step(body: Body, wraps: boolean): void {
    if (this.still) return;
    body.angle.x += body.spin.x;
    body.angle.y += body.spin.y;
    body.angle.z += body.spin.z;
    body.push *= 0.94;
    body.y += body.drift.y;
    if (!wraps) return;
    if (body.y < -0.08) body.y += 1.16;
    if (body.y > 1.08) body.y -= 1.16;
  }

  private draw(body: Body, alpha: number): void {
    if (alpha < 0.01) return;
    const isHero = body === this.hero;
    const centerX = body.x * this.width + body.push;
    const centerY = body.y * this.height;
    const strokeAlpha = (isHero ? 0.6 : 0.08 + body.depth * 0.16) * alpha;
    const color = body.accent ? this.wireAccent : this.wire;
    if (body.form.kind === 'glyph') {
      this.drawGlyph(body.form.text, body, centerX, centerY, `rgba(${color}, ${strokeAlpha})`);
      return;
    }
    const projected = body.form.shape.vertices.map((vertex) => {
      const point = rotate(vertex, body.angle);
      const perspective = 1 / (1 + point.z * 0.28);
      return { x: centerX + point.x * body.size * perspective, y: centerY + point.y * body.size * perspective };
    });
    this.context.lineWidth = isHero ? 1.2 : 1;
    this.context.strokeStyle = `rgba(${color}, ${strokeAlpha})`;
    this.context.beginPath();
    for (const [a, b] of body.form.shape.edges) {
      this.context.moveTo(projected[a].x, projected[a].y);
      this.context.lineTo(projected[b].x, projected[b].y);
    }
    this.context.stroke();
    // vertex dots only on small solids — dense shapes (globe, coin) would turn into noise
    if (projected.length > 30 || (!isHero && !body.accent)) return;
    this.context.fillStyle = `rgba(${this.wireAccent}, ${(isHero ? 0.9 : 0.6) * alpha})`;
    for (const point of projected) {
      this.context.beginPath();
      this.context.arc(point.x, point.y, isHero ? 3.2 : 2, 0, TAU);
      this.context.fill();
    }
  }

  /** Outlined glyph spinning around its vertical axis (horizontal squash = cos of the angle). */
  private drawGlyph(text: string, body: Body, x: number, y: number, stroke: string): void {
    const ratio = devicePixelRatio || 1;
    const squash = Math.cos(body.angle.y);
    this.context.setTransform(ratio * squash, 0, 0, ratio, x * ratio, y * ratio);
    this.context.font = `600 ${body.size * 2}px ${this.glyphFont}`;
    this.context.textAlign = 'center';
    this.context.textBaseline = 'middle';
    this.context.lineWidth = 1;
    this.context.strokeStyle = stroke;
    this.context.strokeText(text, 0, 0);
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
}
