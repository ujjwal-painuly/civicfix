const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');

function loadReportsRouterWithDocs(docs) {
  const filePath = path.join(__dirname, '..', 'src', 'routes', 'reports.js');
  const source = fs.readFileSync(filePath, 'utf8');
  const mod = { exports: {} };
  let lastFilter = null;

  const matches = (doc, filter) => {
    if (filter.status && doc.status !== filter.status) return false;
    if (filter.category && doc.category !== filter.category) return false;
    if (filter.$or) {
      return filter.$or.some((clause) => {
        const [[field, regex]] = Object.entries(clause);
        return regex.test(String(doc[field] || ''));
      });
    }
    return true;
  };

  const fakeRequire = (id) => {
    if (id === '../db/mongo') {
      return {
        getMongoDb: () => ({
          collection: () => ({
            async countDocuments(filter) {
              lastFilter = filter;
              return docs.filter((doc) => matches(doc, filter)).length;
            },
            find(filter) {
              lastFilter = filter;
              const filtered = docs.filter((doc) => matches(doc, filter));
              let offset = 0;
              let max = filtered.length;
              return {
                sort() { return this; },
                skip(n) { offset = n; return this; },
                limit(n) { max = n; return this; },
                async toArray() { return filtered.slice(offset, offset + max); }
              };
            }
          })
        })
      };
    }
    if (id === '../db/postgres') {
      return { async query() { return { rows: [{ id: 'central-square', name: 'Central Square', zone: 'Central' }] }; } };
    }
    if (id === '../middleware/auth') {
      return { requireAuth: (_req, _res, next) => next(), requireAdmin: (_req, _res, next) => next() };
    }
    if (id === '../services/audit') {
      return { async auditEvent() {} };
    }
    return require(id);
  };

  vm.runInThisContext(`(function(require, module, exports) { ${source}\n})`, { filename: filePath })(
    fakeRequire,
    mod,
    mod.exports
  );

  const app = express();
  app.use('/api/reports', mod.exports);
  return { app, getLastFilter: () => lastFilter };
}

test('GET /api/reports searches across all records with filters and pagination', async () => {
  const docs = Array.from({ length: 25 }, (_, i) => ({
    _id: `doc-${i}`,
    title: i === 24 ? 'Old C++ (urgent)? pothole' : `Street issue ${i}`,
    description: i === 24 ? 'Found on page two of the dataset' : 'Routine maintenance report',
    category: i % 2 === 0 ? 'Road damage' : 'Streetlight',
    nodeId: 'central-square',
    locationName: 'Central Square',
    status: i % 3 === 0 ? 'Resolved' : 'Open',
    createdAt: new Date(Date.now() - i * 86_400_000)
  }));
  const { app } = loadReportsRouterWithDocs(docs);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;

  try {
    // Regex metacharacters in q must match literally without throwing or over-matching.
    const special = await fetch(`${base}/api/reports?q=${encodeURIComponent('C++ (urgent)?')}`);
    assert.equal(special.status, 200);
    const specialBody = await special.json();
    assert.equal(specialBody.total, 1);
    assert.equal(specialBody.reports[0]._id, 'doc-24');

    const filtered = await fetch(`${base}/api/reports?status=Open&category=${encodeURIComponent('Road damage')}&page=2&limit=3`);
    assert.equal(filtered.status, 200);
    const filteredBody = await filtered.json();
    assert.equal(filteredBody.page, 2);
    assert.equal(filteredBody.limit, 3);
    assert.equal(filteredBody.total, 8);
    assert.equal(filteredBody.totalPages, 3);
    assert.equal(filteredBody.hasMore, true);
    assert.equal(filteredBody.reports.length, 3);

    for (const bad of [
      'status=Unknown',
      'category=toString',
      'category=Nonexistent',
      `q=${'a'.repeat(101)}`,
      'q[]=hello',
      'limit=0',
      'limit=51',
      'limit[]=5',
      'page=0'
    ]) {
      const res = await fetch(`${base}/api/reports?${bad}`);
      assert.equal(res.status, 400, `expected 400 for ${bad}`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
