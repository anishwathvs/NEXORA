# Design system

A dark, developer-tool aesthetic: navy surfaces, white type, blue for primary
actions and teal for highlights. Tokens are defined once in
`frontend/src/index.css` (Tailwind v4 `@theme`) and used through utilities.

## Colour tokens

| Token | Utility examples | Use |
| --- | --- | --- |
| `canvas` | `bg-canvas` | App background (navy-950) |
| `surface`, `surface-raised`, `surface-hover` | `bg-surface` | Cards, nested panels, hover states |
| `line`, `line-strong` | `border-line` | Borders and dividers |
| `fg`, `fg-muted`, `fg-subtle` | `text-fg-muted` | Primary, secondary and tertiary text |
| `primary-300…700` | `bg-primary-600` | Primary actions, focus, active nav (blue) |
| `accent-300…600` | `text-accent-400` | Highlights, icons, eyebrows (teal) |
| `success`, `warning`, `danger`, `info` | `text-success` | Status |
| `navy-500…950` | `bg-navy-800` | Raw scale (prefer the semantic tokens) |

Other tokens: `font-sans`, `font-mono`, `rounded-card`, `shadow-card`.

## Typography and spacing

- Page title: `text-2xl sm:text-3xl font-semibold tracking-tight`.
- Eyebrow: `text-xs font-semibold uppercase tracking-[0.14em] text-accent-400`.
- Body: `text-sm leading-relaxed text-fg-muted`.
- Code / addresses / hashes: `font-mono text-xs`.
- Spacing follows Tailwind's 4px scale: cards use `px-5 py-5`, page sections
  `space-y-8`, grids `gap-6` (`gap-3` inside cards).

## Components (`frontend/src/components/ui`)

| Component | Notes |
| --- | --- |
| `Button` | `variant`: primary, secondary, ghost, danger; `size`: sm, md, lg |
| `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardBody` | Standard container |
| `Badge` | `tone`: neutral, primary, accent, success, warning, danger |
| `StatusDot` | `tone`: success, warning, danger, neutral |
| `PageHeader` | Eyebrow, title, description, actions |
| `EmptyState` | Placeholder / empty-list state |
| `Icon` | In-house stroke icons by `name` |

## Layout

`AppShell` provides a fixed 256px sidebar on `lg+` and a slide-in drawer with a
menu button below `lg`. Content is centred in `max-w-7xl` with responsive
padding (`px-4 sm:px-6 lg:px-10`).

## Accessibility

- Global `:focus-visible` outline in `primary-400`.
- Icon-only buttons carry `aria-label`.
- Status is shown with text, never colour alone.
