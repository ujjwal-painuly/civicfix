const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');

function loadPlanningRouterWithMocks(mocks) {
  const filePath = path.join(__dirname, '..', 'src', 'routes', 'planning.js');
  const source = fs.readFileSync(filePath, 'utf8');
  const mod = { exports: {} };
  const fakeRequire = (id) => {
    if (Object.hasOwn(mocks, id)) return mocks[id];
    if (id.startsWith('../services/')) {
      return require(path.join(__dirname, '..', 'src', 'routes', id));
    }
    return require(id);
  };
  vm.runInThisContext(`(function(require, module, exports) { ${source}\n})`, { filename: filePath })(
    fakeRequire,
    mod,
    mod.exports
  );
  return mod.exports;
}

function createServer(reportDocs = []) {
  let limitSeen = null;
  const router = loadPlanningRouterWithMocks({
    '../db/mongo': {
      getMongoDb: () => ({
        collection: () => ({
          async countDocuments() { return reportDocs.length; },
          find() {
            return {
              sort() { return this; },
              limit(n) { limitSeen = n; return this; },
              async toArray() { return reportDocs.slice(0, limitSeen); }
            };
          }
        })
      })
    },
    '../db/postgres': {
      async query(sql) {
        if (sql.includes('FROM graph_nodes')) {
          return {
            rows: [
              { id: 'depot', name: 'Repair Depot', zone: 'Central', kind: 'depot', map_x: 50, map_y: 225 },
              { id: 'central-square', name: 'Central Square', zone: 'Central', kind: 'junction', map_x: 300, map_y: 225 }
            ]
          };
        }
        if (sql.includes('FROM graph_edges')) {
          return {
            rows: [{ source_node_id: 'depot', target_node_id: 'central-square', distance_km: 0.8, is_closed: false }]
          };
        }
        return { rows: [] };
      }
    },
    '../middleware/auth': { requireAdmin: (_req, res) => res.status(403).json({ error: 'forbidden' }) },
    '../services/audit': { async auditEvent() {} }
  });

  const app = express();
  app.use('/api/planning', router);
  return { app, router, getLimitSeen: () => limitSeen };
}

test('GET /api/planning/demo enforces tighter budget, hour, candidate and query validation limits', async () => {
  const docs = Array.from({ length: 65 }, (_, i) => ({
    _id: `r${i}`,
    title: `Report ${i}`,
    category: 'Road damage',
    nodeId: 'central-square',
    locationName: 'Central Square',
    severity: 3,
    estimatedCost: 10000,
    estimatedHours: 3,
    status: 'Open',
    createdAt: new Date('2026-12-01T00:00:00Z')
  }));
  const { app, router, getLimitSeen } = createServer(docs);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;

  try {
    assert.deepEqual(router.DEMO_LIMITS, {
      minBudget: 1000,
      maxBudget: 200000,
      minCrewHours: 1,
      maxCrewHours: 48,
      maxCandidates: 50,
      rateLimitPerMinute: 20
    });

    for (const qs of [
      'budget=500&maxCrewHours=10&startNodeId=depot',
      'budget=200001&maxCrewHours=10&startNodeId=depot',
      'budget=10000.5&maxCrewHours=10&startNodeId=depot',
      'budget[]=60000&maxCrewHours=10&startNodeId=depot',
      'budget=60000&maxCrewHours=0&startNodeId=depot',
      'budget=60000&maxCrewHours=49&startNodeId=depot',
      'budget=60000&maxCrewHours=12.5&startNodeId=depot',
      'budget=60000&maxCrewHours=10&startNodeId[]=depot'
    ]) {
      const response = await fetch(`${base}/api/planning/demo?${qs}`);
      assert.equal(response.status, 400, `expected 400 for ${qs}`);
    }

    const ok = await fetch(`${base}/api/planning/demo?budget=200000&maxCrewHours=48&startNodeId=depot`);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(getLimitSeen(), 50);
    assert.equal(body.candidateLimit, 50);
    assert.equal(body.candidateReportsConsidered, 50);
    assert.equal(body.candidateReportsOmitted, 15);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/planning/demo returns 429 after exceeding per-minute rate limit', async () => {
  const { app, router } = createServer([]);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;

  try {
    let lastStatus = 0;
    for (let i = 0; i < router.DEMO_LIMITS.rateLimitPerMinute; i++) {
      const res = await fetch(`${base}/api/planning/demo?budget=50000&maxCrewHours=20&startNodeId=depot`);
      lastStatus = res.status;
      assert.equal(lastStatus, 200, `request ${i + 1} should succeed`);
    }
    const blocked = await fetch(`${base}/api/planning/demo?budget=50000&maxCrewHours=20&startNodeId=depot`);
    assert.equal(blocked.status, 429);
    const payload = await blocked.json();
    assert.match(payload.error, /Too many demo planner requests/i);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/planning/demo reports skipped reasons for unreachable, over-limit, and trade-off repairs', async () => {
  const docs = [
    { _id: 'sel', title: 'Urgent central pothole', category: 'Road damage', nodeId: 'central-square', locationName: 'Central Square', severity: 5, estimatedCost: 18000, estimatedHours: 7, status: 'Open', createdAt: new Date('2026-12-01T00:00:00Z') },
    { _id: 'tradeoff', title: 'Minor lamp issue', category: 'Streetlight', nodeId: 'central-square', locationName: 'Central Square', severity: 1, estimatedCost: 6000, estimatedHours: 2, status: 'Open', createdAt: new Date('2026-12-10T00:00:00Z') },
    { _id: 'too-costly', title: 'Big pipe replacement', category: 'Water leak', nodeId: 'central-square', locationName: 'Central Square', severity: 4, estimatedCost: 26000, estimatedHours: 4, status: 'Open', createdAt: new Date('2026-12-02T00:00:00Z') },
    { _id: 'too-long', title: 'Multi-day road rebuild', category: 'Road damage', nodeId: 'central-square', locationName: 'Central Square', severity: 4, estimatedCost: 10000, estimatedHours: 20, status: 'Open', createdAt: new Date('2026-12-03T00:00:00Z') },
    { _id: 'both-over', title: 'Major bridge repair', category: 'Road damage', nodeId: 'central-square', locationName: 'Central Square', severity: 5, estimatedCost: 40000, estimatedHours: 25, status: 'Open', createdAt: new Date('2026-12-04T00:00:00Z') },
    { _id: 'island', title: 'Disconnected zone leak', category: 'Water leak', nodeId: 'isolated-node', locationName: 'Isolated Zone', severity: 5, estimatedCost: 5000, estimatedHours: 2, status: 'Open', createdAt: new Date('2026-12-05T00:00:00Z') }
  ];
  const { app } = createServer(docs);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;

  try {
    const res = await fetch(`${base}/api/planning/demo?budget=20000&maxCrewHours=8&startNodeId=depot`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.selectedReports.length, 1);
    assert.equal(body.selectedReports[0].id, 'sel');
    assert.equal(body.selectedReports[0].stopNumber, 1);
    const reasons = new Map(body.skippedReports.map((item) => [item.id, item.reasonCode]));
    assert.equal(reasons.get('tradeoff'), 'lower-priority-tradeoff');
    assert.equal(reasons.get('too-costly'), 'exceeds-budget');
    assert.equal(reasons.get('too-long'), 'exceeds-hours');
    assert.equal(reasons.get('both-over'), 'exceeds-budget-and-hours');
    assert.equal(reasons.get('island'), 'unreachable');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
