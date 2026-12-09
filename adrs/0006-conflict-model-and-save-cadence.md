# ADR 0006: Conflict model: version/409 detection, live deltas on a matching base, no merge

- **Status:** **superseded in part by P2-F1 (sub-phase 2f, 2026-12-03).** Accepted in Phase 1 (D2b), Phase 2 (P2-D3b) and Phase 4 (P4-D4 4e, R6b-R9). Since 2f the editor is a Yjs CRDT: live editing merges (no `edit` delta, no hash base, no client rules R1-R5, R6, R7-R9 as written, no localStorage draft); the page saves nothing by PUT. **Still in place:** the version/409 mechanism for `PUT` and restore (D2b, Item 5), `saved { docId, version, hash }`, and the 503 quiet status (P2-S3). The text below is the record of the superseded model; the current one is P2-F1 in the log.
- **Date of the decision:** Phase 0 (P0-5, P0-6), Phase 1 (D2b, Items 1 and 5), Phase 2 (P2-D3b, P2-S3, P2-S7), Phase 4 (P4-D4 4e, P4-D7c). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** D2b, Item 1, Item 5, P0-5, P0-6, P2-D3b, P2-S3, P2-S7 B3, B4, B7, B8, B9, B13, P4-D4 4e, P4-D7c (R6b-R9 and their amendment). The storage side of the atomic conditional write is ADR 0003; the channel that carries the deltas is ADR 0005.

## Context
- **Real context, as recorded:** the technical reasons in the log.
- **Phase 0 saved with a 1 s debounce** and flushed on page close (P0-5, P0-6); with one process and one tab per document, a write simply replaced the file.
- **Phase 1 added a second replica and P1-FR3:** concurrent writes must never silently lose content. Last-write-wins loses content silently.
- **Phase 2 added live co-editing** with P2-NFR2 (an edit seen in another session within 500 ms). The 1 s debounce alone would take twice that budget, and while someone types continuously it never fires.
- **Write-load math (P2-D3b, 400 typists at MVP peak, 4,000 at 10x):** persisting every keystroke would be 2,000 / 20,000 writes/s; a 250 ms save throttle 1,600 / 16,000. Phase 1 had validated 400 / 4,000 writes/s.
- **Who collides:** in Phase 2 one owner per document, so peers were the same user's other tabs or devices, and real collisions were rare. Phase 4 sharing (Editors) made collisions between people possible; P2-D3b's own trigger named it, and P4-D4 4e re-decided with the trigger armed.
- **Content is plain text** (ADR 0001), so a delta is a simple range replacement.

## Decision
- **Persistence is guarded by an optimistic version (D2b):** every document has a `version`, starting at 1 and increased by 1 on each successful write. `PUT /api/docs/:id` requires the `version` the client last saw (400 without it). The write applies only if the stored version matches (one atomic statement, ADR 0003). A mismatch answers **409** `{ "error": "Version conflict", "currentVersion": n }`, with no content (Item 5). Detection only: the server never merges. Restore follows the same rule (P4-D4 4b).
- **Save cadence is decoupled from live view (P2-D3b):** local edits are broadcast over the socket as deltas, throttled to 100 ms: `edit { docId, base, from, to, text }`, where `base` is the SHA-256 of the sender's whole text before the delta. Persistence stays the 1 s debounced PUT (P0-5), with a `fetch(..., { keepalive: true })` flush on page close (P0-6). After a successful write the server broadcasts `saved { docId, version, hash }` (plus `restored: true` after a restore).
- **The conflict model:** "live apply on a matching base; divergence detected; first save wins, second save gets 409". The client rules in `public/doc.html`:
  - **R1:** apply a remote delta only if its `base` equals the hash of the tab's text and the tab is neither dirty nor diverged;
  - **R2:** a GET may replace the text only when the tab has no unsaved input;
  - **R3:** a base mismatch while dirty sets `diverged` (stop applying deltas, show a notice, keep autosaving); while clean, resync with a GET;
  - **R4:** a `localStorage` draft is written on every input and removed only after a 200 whose content equals the current text;
  - **R5:** the conditional PUT is the only arbiter: the second writer gets 409 and the banner ("Copy my text", "Reload (discard mine)"; Item 1), and keeps its text;
  - **R6:** adopt a `saved { version, hash }` only if the tab is clean, not diverged, and the hash is one the tab has held; **R6b:** on `saved` with `restored: true`, a clean tab re-reads the document;
  - **R7 / R8:** a 403 or a 404 on save shows a banner, stops autosave and keeps the text on screen;
  - **R9:** a Viewer gets a read-only page (asked of `GET .../access/me` on load and after a server-initiated disconnect; if that call fails, the page keeps its mode).
- **Client details (P2-S3, P2-S7):** a 503 shows a quiet "Storage unavailable, retrying" status with jittered backoff (1 s up to 30 s), never an alert and never a logout; a remote delta while the tab is dirty sets `diverged` even on a matching base (B3); at most one resync GET per second per tab (B4); each open tab keeps its draft alive every 5 s, so another tab never offers or deletes it (B8); a socket `"unauthorized"` goes to login only if `/api/auth/me` answers 401 (B9); SHA-256 is computed synchronously in the page by a small built-in implementation, checked against `node:crypto` by a test (B13).
- **Kept for shared documents (P4-D4 4e):** no merge, no CRDT; a counter `doc_save_conflicts_total{shared}` measures 409s on shared documents, so the CRDT trigger rests on data.

## Alternatives Considered
Final (D2b, approved in Phase 1; P4-D4 4e, confirmed 2026-11-19):
- **Last-write-wins** (atomic update, no version). Advantages: no contract change, simplest. Disadvantages: silent loss; fails P1-FR3. Rejected.
- **Row locks.** Serializes writers but is still last-write-wins. Rejected.
- **An optional version.** Leaves a silent-loss bypass. Rejected.
- **CRDT** (for example Yjs), re-weighed for shared documents. Advantages: a real merge. Disadvantages: the stored content becomes a binary CRDT state, which changes the document shape and the version mechanism; about 20-40 hours of work.
- **One editor at a time with a lock.** Disadvantages: against P4-AC4 (co-editing).
- **An explicit merge step.** Disadvantages: a merge engine in the domain.

Confirmed by the architect on 2026-11-24 (P2-D3b, P0-5, P0-6, P2-S3):
- **OT (operational transformation).** Disadvantages: needs a single sequencer per document across replicas; the most complex option.
- **Persist every keystroke, or a 250 ms save throttle with broadcast after the commit** (a single write path, one perspective's preference). Disadvantages: both break the Phase 1 write sizing; keeping the 1 s debounce as the only path breaks NFR2.
- **A 2 s persistence debounce** (the worksheet's example). Halves the writes, but changes the Phase 1 UI timing and its tests.
- **An explicit Save button.** Fewest requests, but users can lose edits.
- **`sendBeacon` for the close flush.** `POST` only, and the API uses `PUT`. No flush at all loses the last edits.
- **Keep the Phase 1 alert on a 503, with no retry.** No change, but blocking and manual.

Item 1 (the 409 banner) and Item 5 (the 409 body) have no alternatives recorded in the log.

## Consequences
Final (D2b Tradeoff, approved in Phase 1; P4-D4 Tradeoff 5 and 6, confirmed 2026-11-19):
- **No automatic conflict resolution:** the losing session merges by hand.
- **No backward compatibility** with Phase 0 clients: a missing version is rejected.
- **Real co-editing is limited:** two people typing at the same moment, even in different paragraphs, is a collision; the second save gets 409 and that person merges by hand.
- **One more client rule (R6b):** a clean tab may do an extra GET.

Confirmed by the architect on 2026-11-24 (P2-D3b, Items 1 and 5, P0-5, P0-6, P2-S3, P2-S7 B3, B4, B7, B8, B13):
- **No consistent live view during a collision:** the two sessions show different text until the user resolves it; while two tabs type at once, neither sees the other live (B3).
- **Spurious 409s:** if both sessions edit within the same ~1 s save window, one can get a 409 although its text already contains the other's edit.
- **Two write paths:** live text runs up to about 1 s ahead of stored text; if every session crashes, the last second exists only in the drafts. The close flush is not guaranteed for large documents (the keepalive size limit) and cannot show an error.
- **The 409 carries no content,** so the client cannot show the winning text from it; the draft lives only in that browser's `localStorage`.
- **A 503 is a quiet status:** a long outage may go unnoticed until the status is read; a permanent network failure looks like a long outage (B7).
- **Small client costs:** a joining tab may show stored text up to about 2 s old while another tab types (B4); a crashed tab's draft is offered only after 15 s (B8); about 60 lines of crypto code in the page (B13).

**Revisit when** (final, P4-D4): the 409 rate on shared documents (`doc_save_conflicts_total{shared="true"}`) shows that collisions are common: then CRDT.

**Revisit when**, confirmed by the architect on 2026-11-24 (D2b, P2-D3b, Items 1 and 5, P0-5, P0-6, P2-S3):
- measured NFR2 p95 approaches 500 ms, or the divergence or 409 rate shows users hitting collisions often;
- the hash is ever truncated for bandwidth (then the PUT must also carry the base hash and the server must check it);
- users lose drafts because `localStorage` is unavailable or cleared;
- documents routinely exceed the keepalive limit;
- users miss long outages, or retries add measurable load during an outage.

**Revisit when** (confirmed through ADR 0001, P0-8): formatted text is required.
