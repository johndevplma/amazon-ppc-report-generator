# UI checklist (apply while building every screen)

Every screen follows three skills: **impeccable** (Operate mode, DESIGN.md world), **emil-design-eng** (motion/interaction craft), **web-design-guidelines** (Vercel Web Interface Guidelines). This file condenses what they require for this app. DESIGN.md holds the tokens.

## Accessibility & focus
- Icon-only buttons: `aria-label`. Decorative icons are `aria-hidden` (lucide does this by default).
- Every form control has a `<Label htmlFor>`; checkbox/label share one hit target.
- `<button>` for actions, `<Link>` for navigation; never `div onClick`.
- Visible `:focus-visible` on everything; never `outline-none` without a replacement. Sticky table columns/headers must not hide the focused cell.
- Headings hierarchical (one `h1` per page via PageHeader). Toasts/validation announced (`aria-live="polite"`; sonner does this).
- Dialogs: Radix Dialog/AlertDialog (focus trap, Esc, return focus). Destructive actions always confirm (AlertDialog) — never immediate.

## Forms
- `name` + correct `type`/`inputMode` (`inputMode="decimal"` for money, `numeric` for counts); `autoComplete="off"` on non-auth fields; `spellCheck={false}` on ASINs/emails.
- Never block paste. Submit stays enabled until the request starts; show "Saving…" while pending.
- Errors inline next to the field (server 400 `details` map to fields); focus the first invalid field.
- Placeholders end with `…` and show an example ("B0XXXXXXXX…").
- Dates: `<input type="date">` defaulting to today for as-of dates.

## Content
- Long store names/descriptions: `truncate` + `title`, or `line-clamp-2`; flex children `min-w-0`.
- Empty states teach the next action. Loading = skeleton rows ("Loading…" text for screen readers).
- `…` not `...`; loading copy ends with `…`. Numerals for counts. Specific button labels ("Update inventory", not "Save").
- Copy style: sentence case for headings, buttons and nav (product decision, deviates from the guideline's Title Case; keep it consistent). Active voice, second person; errors include the fix.
- Numbers: `tabular-nums`, right-aligned; format with `Intl.NumberFormat` helpers in `src/shared/format.ts`; missing = `-`.
- Dates: `Intl.DateTimeFormat` helpers, never hand-built strings.

## State & navigation
- Filters, search, sort, tabs live in the URL (`useSearchParams`), so views deep-link.
- Lists > 50 rows: keep rendering cheap (memoized rows; `content-visibility: auto` on rows) — the listings table must stay smooth at 150+ rows.
- Warn before leaving with unsaved edits (report insights autosave, so this mostly applies to dialogs).

## Motion (emil-design-eng)
- Only `transform`/`opacity`; never `transition: all`. Ease `var(--ease-out)`; menus/popovers ~140 ms scaled from their trigger origin; dialogs ~200 ms centred.
- Buttons press to `scale(0.97)`. Hover effects gated to fine pointers when they move things.
- No animation on keyboard-driven, high-frequency actions (search typing, table sort, row navigation).
- Respect `prefers-reduced-motion` (global rule in styles.css).
