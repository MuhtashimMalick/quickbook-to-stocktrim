# Design decisions: "Daylight" (light theme only)

A calm, roomy operations app: white cards on a cool grey canvas, one brand green, sentence-case status pills, and one plain headline that says how things are. All values live in `src/styles/tokens.css` (Tailwind v4 `@theme`); components use only token utilities.

Not allowed: gradients, glass effects, indigo or purple accents, icon-in-a-coloured-square feature grids, emoji, oversized radii, tiles of big numbers for their own sake.

## Tokens
- Surfaces: canvas `#F6F7F9`, surface `#FFFFFF`, subtle `#F1F3F6` (row hover, segmented track), line `#E4E7EC`, line-strong `#CDD2DA` (secondary buttons), control `#868F9E` (input and switch edges, 3:1 on white).
- Ink: `#14181F`, muted `#5B6472`. Accent (fletch green): `#1F6B52`, hover `#185A44`, soft `#E8F3EE`.
- Status pairs (text on soft): success, danger, warning, info, neutral, violet (only "Left out"). Warning and neutral text are a shade darker (`#995800`, `#545D6B`) so they keep 4.5:1 on every surface.
- Type: IBM Plex Sans only (self-hosted latin subsets): xs 12, sm 13 (tables, meta), base 14, heading 16/600, title 24/600, display 28/600 (overview headline only). Numbers and times use `tabular-nums`. Plex Mono only for SKUs, QuickBooks IDs and technical codes.
- Shape: radius 6 (controls), 8 (notices, menus), 12 (cards, dialog, drawer); pills are full. `shadow-card` on cards, `shadow-overlay` on overlays. 4 px spacing; controls 36 px, table rows 44 px, header 56 px; page 1120 px.

## Components
`Panel` (card with title and actions), `Disclosure` (native `<details>`), `TechnicalDetails` ("Technical details", closed by default: the only place for codes), `Button`/`ButtonLink` (primary, secondary, ghost), `segment.ts` (one pill style for view switches, radio groups and filters), `Pill` (shared rounded label), `StatusStamp` (a status as a pill: icon + word + colour; `statusMeta.ts`, API strings mapped in `lib/status.ts`), `Facts`/`DefList`, `DataTable`, `Field`/`Select`/`Switch`/`RadioGroup`, `Dialog`, `Drawer`, `Checkbox` (44 px target), `Notice`, `ErrorState`, `EmptyState`.
Raw API values become words in `lib/labels.ts` only. The product name is in `lib/app.ts` (`index.html` repeats the name for first paint).

## Screens
Overview answers "is everything all right?": a status card (headline, Sync now, Check readiness, next sync), the QuickBooks connection, recent syncs, and the data details behind a disclosure. History lists syncs and StockTrim updates. Issues lists records that were not sent. Settings holds the schedule, users and the closed technical details. Purchase orders is a two-thirds list of approved orders (problems shown before sending, one sticky send bar, always confirmed) beside a narrow progress column, stacked on a phone; Issues links to it when an order didn't reach QuickBooks. Money has no currency sign (the API gives none). Navigation: Overview, Purchase orders, History, Issues, Settings (wraps on a phone). The header shows a pill only for a test account or paused sending.

## Voice
1. Speak to the reader as "you". Never "we/us/our", never "the client", "this tool" or "the application". The product is "the sync".
2. Glossary: cycle is a **sync**; push run is a **StockTrim update**; dry run is a **preview**; entries are **issues** (one is a **record**); entity is **type**; pre-flight is a **readiness check**; writes on/off is **sending** on/paused; scheduler is **automatic syncs**; snapshot is **QuickBooks data**; excluded is **left out**; aborted is **stopped**; key/ListID is **name / QuickBooks ID**; the Web Connector **connects**.
3. No env var names, commands, HTTP codes, UUIDs or internal codes in body text; they live in "Technical details" (the update ID is under "More details").
4. Every problem says what the reader can do in QuickBooks, Web Connector, StockTrim or this site. If nothing can be done here, state the fact ("This is set in the server settings, not on this site"). Never refer to support or promise help.
5. Short sentence case, contractions allowed, errors read "Couldn't ..." plus the next step. No uppercase emphasis.
6. No narration of internals, and no promises the backend does not keep.
7. Relative times for recency, absolute times for schedules.

## Motion (GSAP, `src/lib/motion.ts`)
Route enter: fade with a 6 px rise, 0.2 s, stagger 0.04. Progress bars tween `scaleX` (0.4 s). A purchase order's steps fade back in (6 px rise, 0.2 s) only when its status changes. Drawer in 0.22 s, out 0.15 s. All inside `gsap.matchMedia()`; reduced motion shows the final state at once. CSS transitions carry the `motion-safe:` prefix. No loops.

## Behaviour
- Accessibility: skip link, landmarks, one h1 per page, 2 px accent focus ring, polite live region on navigation, login error receives focus.
- Data and time: TanStack Query hooks live in `features/*/api.ts`. Polls every 2 s while something runs, 30 s otherwise, never while the tab is hidden; after three failed refreshes `FreshnessNote` warns (it renders nothing while current). Times use Intl in the schedule's time zone with the UTC instant in `title`.
- Safety: "Sync now" always confirms and, when sending is on, names the StockTrim account and host. The readiness check runs only on "Run check". Resume and cancel are not offered in the browser. Web Connector contact: connected under 15 min, waiting under 2 h, not connected after.
- Issues: filter state lives in the URL; the drawer returns focus to the row last viewed. The Reason list is narrowed from the update's `error_codes` and loaded rows; with left-out records shown it offers the whole catalog (the API has no facet yet).
- Guard: `src/test/tokens.test.ts` fails on raw colours, arbitrary px/rem sizes or inline styles in component sources.
- CSP is `style-src 'self'`: no inline styles or libraries that inject `<style>`. Radix scroll lock is replaced by the `body[data-scroll-locked]` rule; one CSP console line per dialog open is expected.
