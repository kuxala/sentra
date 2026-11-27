---
name: Styling
description: Tailwind CSS 4 with global design tokens.
---

**Tokens:** `apps/main-fe/src/styles/global.css`

Tailwind 4 is configured in CSS. There is no `tailwind.config.js`.

## Rules

- Style with Tailwind utility classes in the component. No CSS files per component, no inline `style`.
- Colors come from the tokens in `global.css`: `bg-surface`, `text-muted`, `border-border`, `text-danger`. Never a hex value, and never a raw palette class such as `bg-zinc-900`.
- A new color, radius or font is added to the `@theme` block first, then used. `--color-x` becomes `bg-x`, `text-x`, `border-x`; `--radius-x` becomes `rounded-x`.
- Status colors carry meaning. Use them only for that meaning.

## Tokens

| Token | Use |
|---|---|
| `background` | Page |
| `surface`, `surface-raised` | Cards and panels; raised for anything on top of a surface |
| `border` | Dividers and outlines |
| `foreground`, `muted` | Main text; secondary text and labels |
| `primary`, `primary-foreground` | Main action and the text on it |
| `success` | Passed or verified |
| `danger` | Failed or a bug found |
| `warning` | Needs a look |
| `info` | Running or neutral notice |
| `rounded-card` | Corner radius for cards and panels |
