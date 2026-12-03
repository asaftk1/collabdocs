# CollabDocs design standards

Every page in `public/` follows these rules. The tokens and components live in one file, `public/app.css`.
Decisions behind this document: architecture-decisions.md, section "UI look and design standards".

## 1. Rules that never bend
1. A page links `/app.css` and has **no colour, font or spacing literal of its own**: only `var(--token)`.
   A page may keep a small inline `<style>` for layout that is unique to it, using tokens only.
2. **Visual changes never change behaviour.** Ids, banner class names (`banner <kind>`), button texts and
   messages are contracts that tests read; a page script changes only by an approved decision.
3. No build step, no CDN, no web font, no runtime external resource.
   **Exception (P2-F1 b, approved 2026-12-01):** one pre-built, committed bundle under `public/vendor/`
   (the Yjs + CodeMirror 6 editor), produced by a documented one-off script, loaded as a same-origin file.
   There is still no build step in the app or in `npm test`. A checksum test fails if the committed file
   changes, and its size is measured when it is built.
4. WCAG 2.1 AA is a release condition, not a nice-to-have (section 5).

## 2. Tokens
| Group | Tokens | Rule |
|---|---|---|
| Surfaces | `--color-bg` (page), `--color-surface` (cards, inputs, editor) | Content sits on surface, surface sits on bg |
| Text | `--color-text`, `--color-text-muted` | Muted only for secondary text (dates, hints); >= 4.5:1 on surface and bg |
| Lines | `--color-border` (dividers), `--color-border-strong` (input and button borders, >= 3:1) | |
| Action | `--color-primary`, `--color-primary-hover`, `--color-on-primary`, `--color-focus` | One primary action per view |
| Status | `--color-{info,warning,error,success,neutral}-{bg,border}`, `--color-{error,success}-text` | Meaning, never decoration |
| Type | `--font-sans` (system stack), `--font-mono`; `--text-sm` 14, `--text-md` 16, `--text-lg` 18, `--text-xl` 24, `--text-2xl` 30 px | Body 16 px, line height 1.5 |
| Spacing | `--space-1..6` = 4, 8, 12, 16, 24, 32 px | Only these values |
| Shape | `--radius-sm` 4 px (controls, banners), `--radius-md` 8 px (lists, cards); `--shadow-1` (editor, cards only) | |
| Layout | `--page-width` 880 px, `--narrow-width` 400 px (sign-in) | |

Status colour meaning: **error** = your text or your rights are at risk (conflict, R7, R8, failed action);
**warning** = attention, nothing lost yet; **info** = a choice is offered (draft); **neutral** = quiet status
(diverged, retrying); **success** = an action completed (shared, restored).

## 3. Layout
- One column: `<main class="page">`, max width `--page-width`, centred, 16 px side gutter. Sign-in uses
  `page page-narrow`.
- Top bar (`.topbar`) on every page except sign-in: back link first, then page links (in `doc.html` also the
  owner's "Delete document" button), then the mode badge and the save status. It wraps on narrow screens; it never scrolls sideways.
- One `<h1>` per page (the page or document title). Sections below use `<h2>`.

## 4. Components
- **Buttons.** Primary (`type="submit"` or `.button-primary`): the one main action of a form (Create, Share).
  Secondary (default): every other action. Minimum height 40 px (touch). Disabled: 55 % opacity, not
  clickable. Destructive actions (Remove, Delete document) are secondary and say what they do; no colour-only meaning.
  A destructive action that cannot be undone (Delete document) asks first with the browser's `confirm()`,
  naming what is lost; it is shown only to a user who has the right (the owner).
- **Inputs.** Every input, select and textarea has a visible `<label>` or an `aria-label` when the context
  makes a visible label redundant (the list title input, the editor). Placeholder text is never the label.
  Controls a page script creates (the level select and Remove button of each share row) get their
  `aria-label` from the script and name the row (`Access for <email>`, `Remove <email>`); the visible
  button text stays at the start of the name.
- **Lists and tables.** `.list` (surface, border, row dividers) for documents and revisions; tables have a
  header row (`<th scope="col">`) when they have more than one column.
  A row that is one action (a history revision) is a borderless button filling the row, so the list border
  is the only border.
- **Banners** (`div.banner.<kind>`, created by `doc.html`): left accent bar, status colours from section 2,
  text first, buttons after (full width on phones). `role="alert"` for anything the user must act on,
  `role="status"` for quiet notices. Kind -> role -> colour: forbidden (R7), gone (R8), too_large, compacted,
  frozen, bundle -> alert -> error; restored -> status -> info; localcopy, retrying -> status -> neutral.
  (2f-5: `conflict`, `draft` and `diverged` no longer exist; the editor merges concurrent edits.)
- **Status line** (`#message` on share, history, sign-in): `role="status"` (sign-in: `role="alert"`, always
  an error). The page script sets class `error` or `success` through `say(text, kind)`; a neutral notice
  has no class. Never colour a message by its text.
- **Level / mode badge** (`.badge`, and `#mode` when not empty): pill, neutral colours, text always present
  ("View only"); colour never carries the meaning alone. Owner/Editor badges in the list wait for an API
  field (Phase 5 candidate).
- **The editor** (`#editor`, 2f-5): a CodeMirror 6 editor mounted by the vendored bundle (rule 3, exception). It has the
  accessible name "Document text", no Tab binding (Tab leaves the editor, WCAG 2.1.2), the focus ring of section 5
  (`--color-focus`, 3 px, offset 2 px), line wrapping (no sideways scroll at 360 px) and no colour literal: the glue's theme
  uses only the tokens. `aria-busy="true"` shows until the first sync (or until a local copy is shown).
- **Read-only editor** (`#editor` with `aria-readonly="true"` content): muted background and dashed border, plus the
  "View only" badge. It is read-only for a Viewer, before the first sync, and after editing ended (R7, R8, too_large,
  compacted, frozen).
- **Save status** (`#save-status` in the `doc.html` top bar, muted, `role="status"`; P2-F1 b3, PL-6): "Saving..." from
  a local change until a `saved` event whose hash is the SHA-256 of the page's own text arrives, then "Saved". "Saved"
  never shows for text no such event has covered. If no covering event arrives within 10 s while connected, "Not saved"
  (the number is the architect's decision, recorded in P2-F1 amendment 2f-5). A lost connection with unsent changes shows
  "Offline: kept in this browser" (or "Offline: not kept" without a local copy); editing ended with unsent text shows
  "Not saved". Empty before the first sync. It only shows text; it never changes what the page does.
  It keeps its width and line height when empty, so a new text never moves the top bar.
- **Empty states**: one plain sentence saying what is missing, in muted text (never an empty box). An empty
  `.list` or `.table` is hidden; a list item without a link or button reads as muted text; a static
  `.empty-hint` after a table shows only while the table is empty and there is no error.

## 5. Accessibility
- Contrast: text >= 4.5:1 (>= 3:1 for 24 px+ or 19 px bold); borders of controls and the focus ring >= 3:1.
  Check every new token pair before adding it.
- Focus: `:focus-visible` ring, 3 px `--color-focus`, offset 2 px, on every interactive element. Never
  `outline: none` without a replacement.
- Every control has an accessible name (label, `aria-label`, or button text).
- Messages that change on their own use `role="status"` or `role="alert"`; banners keep the roles above.
- Meaning is never colour-only: banners have text, badges have words, read-only has a badge.
- `lang="en"`, one `<h1>`, headings in order, real `<button>` for actions and `<a>` for navigation.

## 6. Responsive
- Design at 360 px first, then check 1024 px. No horizontal scroll at 360 px.
- Breakpoint: `max-width: 480px` -> h1 at `--text-xl`, banner buttons full width, editor 55vh.
- Touch targets >= 40 px high. Forms stack (label above input) below 480 px.
- The editor is never taller than the screen with a banner shown (65vh desktop, 55vh phone, min 16rem).

## 7. How to add a new page
1. Copy the head of an existing page: `<meta charset>`, viewport, `<title>X - CollabDocs</title>`,
   `<link rel="stylesheet" href="/app.css">`.
2. Wrap the content in `<main class="page">`, start with a `.topbar` (back link) and one `<h1>`.
3. Use only the components above; if you need a new one, add it to `app.css` with tokens, and to this
   document, in the same change.
4. Give every input a label, every status message a role.
5. Keep the page script as the last bare `<script>` (tests read it by that pattern) and never add a second
   bare `<script>`; external scripts use `src`.
6. Check: `npm run test:unit` (the UI standards test checks the stylesheet link and colour literals),
   then screenshots at 360 px and 1024 px.
7. Make sure the file name is not a route path (`tests/unit/public-collision.test.js`).
