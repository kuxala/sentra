// Inline SVG product illustrations (no external assets). Each is drawn on a 200x200 canvas.

const INK = "#17251f";
const AMBER = "#f0a93a";
const CLAY = "#c9573b";
const SAGE = "#7f9a86";
const OAK = "#b9834e";
const CREAM = "#fbf7ef";

const DRAWINGS = {
  "arc-lamp": () => `
    <circle cx="132" cy="62" r="46" fill="${AMBER}" opacity=".28"/>
    <circle cx="132" cy="62" r="28" fill="${AMBER}" opacity=".35"/>
    <ellipse cx="68" cy="168" rx="38" ry="8" fill="${INK}" opacity=".16"/>
    <path d="M68 164 C 68 100, 70 44, 122 44" fill="none" stroke="${INK}" stroke-width="6" stroke-linecap="round"/>
    <path d="M110 46 L152 46 L142 72 L120 72 Z" fill="${INK}"/>
    <rect x="120" y="70" width="22" height="5" rx="2" fill="${AMBER}"/>
    <ellipse cx="68" cy="164" rx="32" ry="7" fill="${INK}"/>`,
  "clip-light": () => `
    <rect x="20" y="132" width="160" height="14" rx="3" fill="${OAK}"/>
    <rect x="20" y="146" width="160" height="4" fill="${INK}" opacity=".12"/>
    <path d="M60 132 L60 150 L74 150 L74 138 L98 138" fill="none" stroke="${INK}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M98 138 C 120 130, 124 96, 112 70" fill="none" stroke="${INK}" stroke-width="5" stroke-linecap="round"/>
    <path d="M98 56 L132 66 L124 88 L92 78 Z" fill="${INK}" transform="rotate(-8 112 72)"/>
    <path d="M100 86 L146 128 L96 124 Z" fill="${AMBER}" opacity=".35"/>`,
  "oak-riser": () => `
    <rect x="52" y="34" width="96" height="62" rx="5" fill="${INK}"/>
    <rect x="58" y="40" width="84" height="50" rx="2" fill="${CREAM}"/>
    <path d="M62 82 L84 62 L98 74 L112 56 L138 82 Z" fill="${SAGE}"/>
    <circle cx="122" cy="52" r="6" fill="${AMBER}"/>
    <rect x="94" y="96" width="12" height="10" fill="${INK}"/>
    <rect x="30" y="118" width="140" height="18" rx="3" fill="${OAK}"/>
    <rect x="30" y="118" width="140" height="5" rx="2" fill="#d6a46e"/>
    <rect x="44" y="136" width="16" height="22" fill="#9a6a3a"/>
    <rect x="140" y="136" width="16" height="22" fill="#9a6a3a"/>
    <ellipse cx="100" cy="164" rx="76" ry="5" fill="${INK}" opacity=".12"/>`,
  "felt-mat": () => `
    <path d="M24 78 L176 78 L188 150 L12 150 Z" fill="#6f7f78"/>
    <path d="M32 86 L168 86 L178 142 L22 142 Z" fill="none" stroke="${CREAM}" stroke-width="1.6" stroke-dasharray="5 4" opacity=".8"/>
    <rect x="62" y="100" width="76" height="22" rx="3" fill="${CREAM}"/>
    <rect x="66" y="104" width="68" height="3.5" rx="1.5" fill="${INK}" opacity=".25"/>
    <rect x="66" y="111" width="68" height="3.5" rx="1.5" fill="${INK}" opacity=".25"/>
    <rect x="150" y="104" width="12" height="20" rx="6" fill="${INK}"/>
    <rect x="40" y="108" width="3" height="30" rx="1.5" fill="${CLAY}" transform="rotate(14 41 123)"/>`,
  "task-chair": () => `
    <rect x="62" y="22" width="76" height="82" rx="30" fill="${INK}"/>
    <rect x="70" y="30" width="60" height="66" rx="22" fill="#5d8890"/>
    <path d="M74 44 H126 M74 56 H126 M74 68 H126 M74 80 H126" stroke="${CREAM}" stroke-width="1.5" opacity=".5"/>
    <rect x="50" y="108" width="100" height="18" rx="9" fill="${INK}"/>
    <rect x="94" y="126" width="12" height="26" fill="${INK}"/>
    <path d="M100 152 L52 170 M100 152 L148 170 M100 152 L100 172" stroke="${INK}" stroke-width="6" stroke-linecap="round"/>
    <circle cx="52" cy="173" r="5" fill="${INK}"/><circle cx="148" cy="173" r="5" fill="${INK}"/><circle cx="100" cy="176" r="5" fill="${INK}"/>`,
  "cork-footrest": () => `
    <path d="M26 138 C 26 96, 174 96, 174 138 L174 148 C 174 160, 26 160, 26 148 Z" fill="#c99a55"/>
    <path d="M26 138 C 26 104, 174 104, 174 138 C 174 150, 26 150, 26 138 Z" fill="#dcb374"/>
    <g fill="#a87a3c" opacity=".7">
      <circle cx="58" cy="128" r="3"/><circle cx="84" cy="122" r="2.4"/><circle cx="112" cy="130" r="3.2"/>
      <circle cx="140" cy="124" r="2.6"/><circle cx="72" cy="140" r="2.2"/><circle cx="128" cy="141" r="2.8"/>
      <circle cx="100" cy="116" r="2"/>
    </g>
    <ellipse cx="100" cy="166" rx="70" ry="5" fill="${INK}" opacity=".14"/>`,
  "cable-tray": () => `
    <rect x="18" y="46" width="164" height="14" rx="3" fill="${OAK}"/>
    <path d="M36 60 L36 76 M164 60 L164 76" stroke="${INK}" stroke-width="5" stroke-linecap="round"/>
    <path d="M30 84 L170 84 L160 140 L40 140 Z" fill="${INK}"/>
    <g stroke="${CREAM}" stroke-width="2" opacity=".7"><path d="M60 84 L56 140 M86 84 L84 140 M114 84 L116 140 M140 84 L144 140"/><path d="M34 106 H166 M37 124 H163"/></g>
    <path d="M64 84 C 60 110, 90 100, 96 124" fill="none" stroke="${AMBER}" stroke-width="4" stroke-linecap="round"/>
    <path d="M120 84 C 130 108, 108 112, 124 130" fill="none" stroke="${CLAY}" stroke-width="4" stroke-linecap="round"/>`,
  "pen-cup": () => `
    <rect x="86" y="30" width="5" height="62" rx="2.5" fill="${CLAY}" transform="rotate(-12 88 90)"/>
    <rect x="98" y="24" width="5" height="68" rx="2.5" fill="${INK}"/>
    <rect x="110" y="34" width="5" height="58" rx="2.5" fill="${AMBER}" transform="rotate(14 112 90)"/>
    <rect x="76" y="46" width="4" height="48" rx="2" fill="${SAGE}" transform="rotate(-26 78 92)"/>
    <path d="M62 86 H138 L130 160 C 129 166, 71 166, 70 160 Z" fill="${CREAM}"/>
    <path d="M62 86 H138 L136 104 H64 Z" fill="${CLAY}" opacity=".85"/>
    <path d="M70 160 C 71 166, 129 166, 130 160" fill="none" stroke="${INK}" stroke-opacity=".18" stroke-width="2"/>`,
};

export function productArt({ id, tone, label }) {
  const drawing = DRAWINGS[id];
  const body = drawing === undefined ? "" : drawing();
  return `<svg class="art" viewBox="0 0 200 200" role="img" aria-label="${label}" preserveAspectRatio="xMidYMid slice">
    <rect width="200" height="200" fill="${tone}"/>
    <circle cx="170" cy="30" r="64" fill="#fff" opacity=".22"/>
    ${body}
  </svg>`;
}

/** Large hero illustration: a lamp, a plant and a stack of books over a desk edge. */
export function heroArt() {
  return `<svg class="hero-art" viewBox="0 0 520 440" role="img" aria-label="A lamp lighting a tidy desk">
    <defs>
      <radialGradient id="beam" cx="50%" cy="0%" r="90%">
        <stop offset="0" stop-color="#f0a93a" stop-opacity=".55"/>
        <stop offset="1" stop-color="#f0a93a" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="520" height="440" rx="28" fill="#17251f"/>
    <path d="M250 96 L120 360 L400 360 Z" fill="url(#beam)"/>
    <circle cx="430" cy="74" r="30" fill="#f3d9a4" opacity=".9"/>
    <circle cx="442" cy="66" r="26" fill="#17251f"/>
    <rect x="0" y="352" width="520" height="88" fill="#b9834e"/>
    <rect x="0" y="352" width="520" height="10" fill="#d6a46e"/>
    <path d="M118 352 C 118 240, 124 150, 214 118" fill="none" stroke="#fbf7ef" stroke-width="9" stroke-linecap="round"/>
    <ellipse cx="118" cy="350" rx="60" ry="11" fill="#fbf7ef"/>
    <path d="M190 100 L262 92 L246 140 L212 142 Z" fill="#fbf7ef"/>
    <ellipse cx="236" cy="142" rx="14" ry="5" fill="#f0a93a"/>
    <rect x="300" y="300" width="130" height="22" rx="3" fill="#c9573b"/>
    <rect x="312" y="278" width="110" height="22" rx="3" fill="#7f9a86"/>
    <rect x="304" y="256" width="120" height="22" rx="3" fill="#fbf7ef"/>
    <path d="M440 352 L452 302 H496 L508 352 Z" fill="#c9573b"/>
    <path d="M474 302 C 470 262, 450 240, 440 226 M474 302 C 476 258, 490 232, 506 214 M474 302 C 474 270, 474 244, 474 206" stroke="#7f9a86" stroke-width="6" fill="none" stroke-linecap="round"/>
    <ellipse cx="440" cy="226" rx="16" ry="7" fill="#7f9a86" transform="rotate(-40 440 226)"/>
    <ellipse cx="506" cy="214" rx="16" ry="7" fill="#7f9a86" transform="rotate(40 506 214)"/>
    <ellipse cx="474" cy="206" rx="7" ry="16" fill="#7f9a86"/>
  </svg>`;
}

export function brandMark() {
  return `<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="#f0a93a"/><path d="M9 23 H23 M16 23 V12 M16 12 L22 8" stroke="#17251f" stroke-width="2.6" stroke-linecap="round" fill="none"/></svg>`;
}
