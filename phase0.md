# CollabDocs: Phase 0 Handoff

## 1. Project overview

CollabDocs is a collaborative document editor. It is built in phases (0, 1, 2, 3, ...). Each phase solves problems the previous phase deliberately left open. Phase 0 is the minimal working version. Later phases add storage, auth, real-time sync and structure. Do not solve a later phase's problem early.

## 2. Phase 0 goal

Prove the product idea works in a browser with the simplest possible implementation. A user can create a document with a title, edit its plain-text content, list existing documents and reopen one. Data survives an application restart. Messy code is acceptable.

## 3. What was built

Working features:
- Create a document with a title.
- Open a document and edit its plain-text content in a textarea. Edits autosave.
- List documents (newest update first) and open one from the list.
- Documents and content persist on disk and survive a process restart.

File structure:
```
CollabDocs/
  package.json        Scripts (dev, start) and the single dependency, express ^4.21.2
  package-lock.json   npm lockfile
  server.js           Entire backend: Express app, 4 API routes, file storage
  public/
    index.html        Document list and create form (inline script and CSS)
    doc.html          Editor page for one document, opened as doc.html?id=<uuid> (inline script and CSS)
  phase0-spec.md      The final approved Phase 0 spec
  phase0.md           This handoff document
  .gitignore          Ignores node_modules/ and data/
  data/               Created at runtime; one JSON file per document (not committed)
```

## 4. How to run

```bash
cd CollabDocs
npm install
npm run dev        # runs: node server.js  (npm start does the same)
```
Open `http://localhost:3000`. Override the port with the `PORT` environment variable, for example `PORT=4000 npm run dev`. Requires Node.js (developed on v22).

## 5. API reference

All bodies are JSON. Handlers are in `server.js`.

| Endpoint | Request body | Success | Errors |
|---|---|---|---|
| `GET /api/docs` | none | `200` array of `{ id, title, updatedAt }`, sorted by `updatedAt` descending, no content | none handled |
| `POST /api/docs` | `{ "title": string }` | `201` `{ id, title, content: "", createdAt, updatedAt }` | `400` `{ "error": "Title is required" }` if title is missing, not a string, or blank after trim |
| `GET /api/docs/:id` | none | `200` full document | `400` invalid id; `404` unknown id |
| `PUT /api/docs/:id` | `{ "content": string }` | `200` full updated document | `400` invalid id; `404` unknown id; `400` `{ "error": "Content must be a string" }` |

- Error bodies are `{ "error": "message" }`.
- A valid `:id` is a UUID matching a regex. An invalid one returns `400` `{ "error": "Invalid document id" }` before any file access. A valid UUID with no file returns `404` `{ "error": "Document not found" }`.
- The title is trimmed on create.
- `PUT` changes only `content` and `updatedAt`.
- Not handled: a malformed JSON request body gets Express's default error response, which is not in the `{ "error" }` shape.

## 6. Storage

- Directory: `data/` next to `server.js`, created at startup with `mkdirSync(..., { recursive: true })`.
- One file per document: `data/<uuid>.json`, where the uuid is `crypto.randomUUID()`.
- Files are pretty-printed (2-space indent). Exact shape:
```json
{
  "id": "uuid",
  "title": "My doc",
  "content": "plain text",
  "createdAt": "ISO-8601 string",
  "updatedAt": "ISO-8601 string"
}
```
- Access is by direct synchronous `fs` calls inside the route handlers.

## 7. Key decisions and why

- **Node + Express, vanilla frontend:** one runtime and one dependency, no build step, `npm run dev` as the only start command.
- **One JSON file per document:** documents cannot corrupt each other, the data is easy to inspect, and no database is needed (a database is Phase 1).
- **UUID file names plus a regex check on `:id`:** the id goes into a file path, so the check blocks path traversal such as `../`. It is the only input validation beyond the title and content type checks.
- **Two static pages (list, editor) with plain links:** reopening a document is a normal URL, so refresh and bookmarks work without a router.
- **Autosave with a ~1s debounce:** chosen over a Save button so users do not lose edits. The timer is reset on every keystroke.
- **Flush on `beforeunload` with `fetch(..., { method: "PUT", keepalive: true })`:** a pending autosave is sent when the tab closes or navigates. `sendBeacon` was not used because it can only send `POST`, and the API uses `PUT`.
- **Title fixed after creation:** the requirements do not ask for renaming.
- **Plain text only:** content is a `<textarea>` value. Rich text would require an editor library.
- **Inline script and CSS, single backend file:** the spec forbids abstractions in Phase 0.

## 8. Deviations from phase0-spec.md

The final spec is saved at `phase0-spec.md` in the project root. Everything in it was implemented. The implementation adds the following, which the spec does not state:
- `PUT /api/docs/:id` returns `400` `{ "error": "Content must be a string" }` if `content` is not a string.
- `POST /api/docs` trims the title and treats a non-string title as `400`.
- `doc.html` shows "Document not found" for an unknown id and sets the browser tab title to the document title.
- `index.html` shows "No documents yet." for an empty list and redirects to the editor after a document is created.
- The id check is an Express middleware (`checkId`) shared by the `GET` and `PUT` routes.
- `express` is pinned as `^4.21.2`. `npm start` exists alongside `npm run dev`.

No part of the spec was dropped or changed.

## 9. Known shortcuts and limitations

`// Phase 0:` markers in the code:
- `server.js:20`, `checkId`: invalid ids are rejected here; unknown ids are handled by each route.
- `server.js:29`, `GET /api/docs`: reads and parses every file in `data/` on each request.
- `server.js:68`, `PUT /api/docs/:id`: plain `writeFileSync`, no atomic rename, no locking.
- `public/doc.html:28`, `save()`: autosave failures only show an `alert` or console error, with no retry.

Other limitations:
- **Last write wins.** There is no versioning and no conflict handling. Two tabs editing the same document overwrite each other.
- **Read-modify-write on every PUT** with no locking, so concurrent writes can interleave. A crash mid-write can leave a corrupt file.
- **A corrupt or non-document `.json` file in `data/`** makes `GET /api/docs` fail with a `500`.
- **Title cannot be changed.** No rename, delete or search. The list has no pagination.
- **No save-status indicator.**
- **No sync between tabs:** changes appear in another tab only after a refresh.
- **Malformed JSON bodies** are not returned in the `{ "error" }` shape.

## 10. Verification status

Verified with curl against a running server (started with `PORT=3911 node server.js`, not on port 3000):
- Create a document (`201`), update content, get it back, and list it.
- Error codes: blank title `400`, invalid id `400`, unknown valid id `404`.
- Persistence: after killing and restarting the process, the list and the document content were unchanged (acceptance criterion 4, at the API level).
- `GET /` returns `200`.

Browser testing was done manually by the project owner. Results:
- [PENDING] `npm run dev` starts the app and `http://localhost:3000` loads (criterion 1).
- [PENDING] Create, edit, list and reopen work through the UI (criterion 2).
- [PENDING] Edits persist across a page refresh (criterion 3).
- [PENDING] The `beforeunload` flush saves the last edit when the tab is closed or navigated away.
- [PENDING] Kill and restart the process: documents and content are present and editable in the UI (criterion 4, UI level).
- [PENDING] Unknown id in `doc.html?id=...` shows "Document not found".

No automated tests exist (out of scope for Phase 0).

## 11. Out of scope and which phase owns it

- Phase 1: database or ORM, tests and CI, Docker and deployment config.
- Phase 2: authentication, users, ownership, permissions; real-time sync (WebSockets, polling, SSE), cross-tab updates, conflict handling.
- Phase 3: Repository or service layers, storage interfaces, splitting the backend into multiple files.
- Not requested in any phase: rich text and markdown rendering, rename, delete and search, version history, frontend framework or bundler, atomic writes and locking (later hardening), a save-status indicator and autosave retry (later hardening), linting, formatting config and nodemon.

## 12. Notes for the next agent

- Read `server.js` first. It is the whole backend and short. Then read the inline scripts in `public/index.html` and `public/doc.html`. `phase0-spec.md` holds the approved spec.
- Search for `// Phase 0:` to find the deliberate shortcuts.
- Keep stable unless the phase explicitly changes it: the API contract in section 5 (paths, bodies, status codes) and the document JSON shape in section 6. The frontend depends on both.
- Phase 1 will likely need to migrate the JSON files in `data/` into the new storage and keep each document's `id`, `title`, `content`, `createdAt` and `updatedAt`. It will also need to decide how to handle the fixed title, the `500` on a corrupt file and the non-atomic writes.
- Git setup:
  - The project is committed on branch `CollabDoc` of the parent repo at `/home/asafgalili/git`. It lives in the `projects/CollabDocs/` subdirectory. It has no repo of its own.
  - The parent's root `.gitignore` starts with `*` and whitelists only some file types. `server.js`, `package.json` and `package-lock.json` are therefore ignored, and they were added with `git add -f`. Any new file with an ignored extension needs `-f` as well.
  - `CollabDocs/.gitignore` ignores `node_modules/` and `data/`.
  - Always stage by explicit path (for example `git add -f projects/CollabDocs/server.js`). Never use `git add .` or `git add -A`: the root whitelist includes `*.md` and `*/`, so those commands can pick up unrelated files or `node_modules` documentation.
  - History: the first commit, `9b8bc15`, accidentally held only `node_modules/**/*.md` files. Commit `6cea433` added the real app files and untracked `node_modules`. Do not rewrite these commits.
