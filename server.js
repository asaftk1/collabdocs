const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const port = process.env.PORT || 3000;
const dataDir = path.join(__dirname, 'data');
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

fs.mkdirSync(dataDir, { recursive: true });

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function docPath(id) {
  return path.join(dataDir, id + '.json');
}

// Phase 0: invalid ids are rejected here; unknown ids are handled by each route.
function checkId(req, res, next) {
  if (!uuidPattern.test(req.params.id)) {
    return res.status(400).json({ error: 'Invalid document id' });
  }
  next();
}

app.get('/api/docs', (req, res) => {
  // Phase 0: reads every file on each request.
  const docs = fs.readdirSync(dataDir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8')))
    .map((doc) => ({ id: doc.id, title: doc.title, updatedAt: doc.updatedAt }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json(docs);
});

app.post('/api/docs', (req, res) => {
  const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
  if (!title) {
    return res.status(400).json({ error: 'Title is required' });
  }
  const now = new Date().toISOString();
  const doc = { id: crypto.randomUUID(), title, content: '', createdAt: now, updatedAt: now };
  fs.writeFileSync(docPath(doc.id), JSON.stringify(doc, null, 2));
  res.status(201).json(doc);
});

app.get('/api/docs/:id', checkId, (req, res) => {
  const file = docPath(req.params.id);
  if (!fs.existsSync(file)) {
    return res.status(404).json({ error: 'Document not found' });
  }
  res.json(JSON.parse(fs.readFileSync(file, 'utf8')));
});

app.put('/api/docs/:id', checkId, (req, res) => {
  const file = docPath(req.params.id);
  if (!fs.existsSync(file)) {
    return res.status(404).json({ error: 'Document not found' });
  }
  if (typeof req.body.content !== 'string') {
    return res.status(400).json({ error: 'Content must be a string' });
  }
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  doc.content = req.body.content;
  doc.updatedAt = new Date().toISOString();
  // Phase 0: plain write, no atomic rename or locking.
  fs.writeFileSync(file, JSON.stringify(doc, null, 2));
  res.json(doc);
});

app.listen(port, () => {
  console.log('CollabDocs running at http://localhost:' + port);
});
