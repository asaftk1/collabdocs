// Identifier formats shared by the web layer: HTTP routes and real-time handlers (approved in 3d).
// Document ids are UUIDs (P0-3); anything else is rejected before storage is touched.
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

module.exports = { uuidPattern };
