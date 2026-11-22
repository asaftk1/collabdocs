// Response mappers (P5-D2): one per view, each naming its output fields explicitly (NFR2: a new or renamed
// domain field never reaches the API by accident), dates as ISO strings. Moved, not redesigned: the key
// order is today's (src/web/http/routes/docs.js until 5c), pinned byte for byte by
// tests/unit/golden-shapes.test.js on the HTTP path and tests/unit/application-mappers.test.js here.

const toDocument = (d) => ({
  id: d.id,
  title: d.title,
  content: d.content,
  version: d.version,
  createdAt: d.createdAt.toISOString(),
  updatedAt: d.updatedAt.toISOString()
});

const toListItem = (d) => ({ id: d.id, title: d.title, updatedAt: d.updatedAt.toISOString() });

const toMyAccess = (level) => ({ level });

const toAccessEntry = (g) => ({ userId: g.userId, email: g.email, level: g.level, grantedAt: g.grantedAt.toISOString() });

// No emails or names in history: only whether the reader saved it (P4-D7c 7c-2).
const toRevisionSummary = (r, userId) => ({
  number: r.number,
  kind: r.kind,
  restoredFrom: r.restoredFrom,
  docVersion: r.docVersion,
  createdAt: r.createdAt.toISOString(),
  byMe: r.savedBy === userId
});

const toRevisionDetail = (r, userId) => ({ ...toRevisionSummary(r, userId), content: r.content });

module.exports = { toDocument, toListItem, toMyAccess, toAccessEntry, toRevisionSummary, toRevisionDetail };
