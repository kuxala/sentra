---
name: Styling
description: Tailwind CSS 4 with global design tokens.
---

**Tokens:** `apps/main-fe/src/styles/global.css`

Tailwind 4 is configured in CSS. There is no `tailwind.config.js`.

## Rules

- Style with Tailwind utility classes in the component. No CSS files per component, no inline `style`.
- Colors come from the tokens in `global.css`: `bg-panel`, `text-secondary`, `border-subtle`, `text-danger`. Never a hex value, and never a raw palette class such as `bg-zinc-900`.
- A new color, radius or font is added to the `@theme` block first, then used. `--color-x` becomes `bg-x`, `text-x`, `border-x`; `--radius-x` becomes `rounded-x`.
- Status colors carry meaning. Use them only for that meaning.

## Tokens

Raw values live on `:root` (dark, the default) and `:root[data-theme="light"]`; `@theme inline` maps them to utilities, so every class flips with the theme.

| Token | Use |
|---|---|
| `app`, `panel`, `raised`, `hover`, `active`, `sunken` | Page, panels, raised controls, hover and pressed states |
| `screen`, `desk`, `win-*`, `tint-<os>` | Virtual-computer viewport and window chrome |
| `primary`, `secondary`, `tertiary`, `disabled` | Text, strongest to weakest |
| `subtle`, `default`, `strong-line` | Borders |
| `signal` (`-soft`, `-line`) | Live / running |
| `success`, `warning`, `danger`, `info` (`-soft`) | Status meaning only |
| `sev-*`, `life-*`, `agent-*` | Finding severity, lifecycle stage, agent identity |
| `diff-*` | Code diff |
| `rounded-xs` … `rounded-xl` | Corner radii |
| `shadow-sm/md/lg`, `shadow-tile`, `shadow-win`, `shadow-focus` | Elevation and focus ring |

Runtime values (agent colour from data, progress width, cursor position) go through a CSS custom property set in `style` and read in a class, e.g. `bg-(--agent)`.
