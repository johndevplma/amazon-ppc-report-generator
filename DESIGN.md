# Design — PPC Report Generator

Mode: **Operate** (an internal tool; staff complete tasks). World: **"ledger"**: a calm, light, dense workspace where numbers line up and state is always legible. Familiar patterns are a feature.

## Principles
- Density with air: 14px root, compact rows (h-9), but clear grouping and generous separation between sections.
- One accent (ledger blue, `--primary`) for primary actions, current selection and focus only. Never for decoration.
- State colours only for state: `success` (✓ done), `warning` (⚠ warnings, stale data), `destructive` (blocks, deletes, errors), with `*-soft` tints for row/badge backgrounds.
- Numbers: tabular figures everywhere data appears; right-align numeric columns; money `$1,234.56`; missing/undefined values are a single ASCII hyphen `-` (never `—`).
- Motion: 150–200 ms ease-out for state change only (menus, dialogs, row highlight). No page-load choreography. Respect reduced motion.

## Tokens
Defined in `src/client/styles.css` (oklch). Surfaces: `background` (content), `chrome` (sidebar/toolbars), `card`/`popover` (white). Text: `foreground`, `muted-foreground` (≥4.5:1). Lines: `border`, `input`. Radius 6px (`rounded-md`).

Type: Inter Variable, one family. Scale (rem @14px): 2xs 11px (meta), xs 12px (table meta, badges), sm 13px... use Tailwind `text-xs`/`text-sm`/`text-base`/`text-lg`/`text-xl`. Page title `text-xl font-semibold tracking-tight`; section title `text-base font-semibold`; table body `text-sm`; meta `text-xs text-muted-foreground`.

## Layout
- App shell: left sidebar (chrome surface, 220px) with nav groups; content area with a page header (title, one-line description, primary action on the right) and the page body.
- Tables: sticky header; horizontally scrolling container with pinned columns (Listings: Account + ASIN left, row actions right) using `position: sticky` and an opaque background + subtle edge shadow when scrolled.
- Dialogs for focused edits that need protected focus (the per-listing update actions with an as-of date). Inline editing where the task is trivial.
- Empty states teach the next action (e.g. "No listings yet. Add the first listing: pick an account, then an ASIN.").
- Loading: skeleton rows in tables, never a centred spinner over content.

## Components
shadcn/ui (new-york) on Radix, restyled through the tokens above, in `src/client/components/ui`. Every interactive component covers default, hover, focus-visible, active, disabled, loading, error. Icons: lucide-react, 16px, stroke 2. No emoji or Unicode glyphs as icons (the ✓/⚠ in the import checklist are lucide icons).

## Copy
The product's own words: Listings, ASIN catalog, Accounts (stores), Brands, Periods, Imports, Reports, APR, BR, PPC VA, Buy Box. Buttons name the action ("Add listing", "Update inventory", "Mark as final"). Errors say what happened and how to recover.

## Reports (PDF)
The PDFs follow the agency templates, not the app world: blue title `#0D4DB0`, orange headings `#F7931E`, orange separator `#FF9900`, green cards `#D9EAD3`, purple ratio cards `#D9D2E9`, change colours good `#188038` / bad `#D93025`. See `.progress/research/report-layouts.md` (local) and `src/client/features/reports/pdf`. Every page carries the agency letterhead edge to edge (`src/client/branding/`): the branding's header and footer banner images, or plain navy bands with the agency name when it has none. Text runs 45pt below the header and stops 35pt above the footer; there is no page-number footer, as in the agency's sent reports.
