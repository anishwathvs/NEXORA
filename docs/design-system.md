# Design system

An enterprise white-and-blue interface: white cards on a light grey canvas,
a navy sidebar and headings, royal blue for primary actions and teal for
on-chain / confirmed states. Tokens are defined once in
`frontend/src/index.css` (Tailwind v4 `@theme`) and used only through
utilities (`bg-surface`, `text-ink-muted`, ...). There is no dark theme.

## Colour tokens

| Token | Value | Use |
| --- | --- | --- |
| `surface` | `#FFFFFF` | Cards, top bar, dialogs |
| `surface-muted` | `#F3F6FA` | App canvas, table headers, nested panels |
| `surface-sunken`, `line`, `line-strong` | `#EEF2F7`, `#E3E8EF`, `#CDD5E0` | Inset areas, borders, meter tracks |
| `primary-50…800` | `primary-600` = `#2563EB` | Primary actions, focus, links; `primary-50` = `#EFF6FF` tints |
| `navy` | `#142B4F` | Sidebar, headings (`text-ink`) |
| `teal-50…700` | `teal-600` = `#0D9488` | Confirmed / on-chain, commitment-covered graph edges |
| `ink`, `ink-body`, `ink-muted`, `ink-subtle` | | Text hierarchy |
| `success`, `warning`, `serious`, `danger` | | Reserved for status, always with a label |
| `ramp-1…4`, `ramp-neutral` | `#84B9F3 → #0E3D7E`, `#C2C9D4` | Ordinal lifecycle chart (validated light→dark ramp) |

Other tokens: `font-sans` (Inter), `font-mono`, `rounded-card`,
`shadow-card`, `shadow-raised`, `shadow-overlay`, and the `.tabular` utility for
aligned figures.

## Status language

Status badges (`components/ui/StatusBadge.tsx`) are the single source of
wording, so pending, confirmed and simulated activity read the same everywhere:

| Kind | Example labels |
| --- | --- |
| Funding | Not funded · Partially funded · **Funded · confirmed** (only when the API reports `FUNDED`) |
| Execution | Pending settlement · Submitted · unconfirmed · Confirmed on-chain |
| Event source | Manually registered (warning tone) · GitHub |
| Simulation | “Simulated result — nothing was saved” banner on every simulator result |

## Components

`frontend/src/components/ui`:

| Component | Notes |
| --- | --- |
| `Button`, `ButtonLink` | `variant`: primary, secondary, ghost, danger; `loading`, `icon` |
| `Card`, `CardHeader`, `CardBody` | Standard container |
| `Badge`, `*StatusBadge` | Tone + dot + text; never colour alone |
| `Input`, `Select`, `Textarea`, `Checkbox`, `Field` | `Field` wires label, hint, error and `aria-describedby`; a `w-*` class on a control replaces its default full width |
| `Skeleton`, `LoadingRows`, `EmptyState`, `ErrorState`, `Alert`, `UnavailableState` | Loading, empty, error (401/403/404/409 aware) and “not available yet” states |
| `Dialog` | Native `<dialog>` with focus handling |
| `PageHeader`, `DescriptionList`, `Tabs`, `Pagination`, `Table`, `Mono` | Layout |
| `Icon` | In-house stroke icons by `name` |

`frontend/src/components`: `QueryView` (loading/error/empty wrapper for React
Query), `MutationError`, `ConfirmDialog`, `ChecksList`, and charts
(`StatTile`, `SegmentedBar`, `Meter`, `RiskScore`).

## Charts

- Figures are never computed in the browser: tiles, bars and meters render
  values returned by `/overview`, `/projects/:id/risk` and the simulator.
- Stat tiles show counts without invented deltas or trends.
- The commitment pipeline is one segmented bar with a legend that lists every
  stage and its count.
- Meters use a neutral track so zero reads as empty.

## Layout

`AppShell`: fixed 256px navy sidebar on `lg+`, slide-in drawer below; sticky
white top bar with chain badge, notifications and account menu; content
centred in `max-w-[1400px]`.

## Accessibility

- Global `:focus-visible` ring in `primary-600`.
- Icon-only buttons and the account menu carry `aria-label`; the sidebar is a
  labelled `nav` landmark; a skip link jumps to `#main`.
- Form controls are labelled and expose errors through `aria-invalid` /
  `aria-describedby`.
- Status is shown with text, never colour alone.
