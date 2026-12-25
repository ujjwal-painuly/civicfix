const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadReportsRouterWithMocks(mocks) {
  const filePath = path.join(__dirname, '..', 'src', 'routes', 'reports.js');
  const source = fs.readFileSync(filePath, 'utf8');
  const mod = { exports: {} };
  const fakeRequire = (id) => {
    if (Object.hasOwn(mocks, id)) return mocks[id];
    return require(id);
  };
  // Use runInThisContext so objects share the test realm's Object.prototype.
  vm.runInThisContext(`(function(require, module, exports) { ${source}\n})`, { filename: filePath })(
    fakeRequire,
    mod,
    mod.exports
  );
  return mod.exports;
}

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

function getPostHandler(router) {
  const layer = router.stack.find((item) => item.route?.path === '/' && item.route.methods.post);
  assert.ok(layer, 'POST / route handler should exist');
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function createHarness() {
  const inserted = [];
  const audits = [];
  const router = loadReportsRouterWithMocks({
    '../db/mongo': {
      getMongoDb: () => ({
        collection: () => ({
          async insertOne(doc) {
            inserted.push(doc);
            return { insertedId: '0123456789abcdef01234567' };
          }
        })
      })
    },
    '../db/postgres': {
      async query(sql, params) {
        if (sql.includes('WHERE id=$1') && params[0] === 'central-square') {
          return { rows: [{ id: 'central-square', name: 'Central Square' }] };
        }
        return { rows: [] };
      }
    },
    '../middleware/auth': {
      requireAuth: (_req, _res, next) => next(),
      requireAdmin: (_req, _res, next) => next()
    },
    '../services/audit': {
      async auditEvent(_req, action, fields) {
        audits.push({ action, fields });
      }
    }
  });
  return { router, handler: getPostHandler(router), inserted, audits };
}

test('getCategoryEstimate returns server values for supported categories and rejects prototype keys', () => {
  const { router } = createHarness();
  assert.deepEqual(router.getCategoryEstimate('Road damage'), { estimatedCost: 18000, estimatedHours: 7 });
  assert.deepEqual(router.getCategoryEstimate('Streetlight'), { estimatedCost: 8000, estimatedHours: 3 });
  assert.deepEqual(router.getCategoryEstimate('Waste'), { estimatedCost: 4000, estimatedHours: 2 });
  assert.deepEqual(router.getCategoryEstimate('Water leak'), { estimatedCost: 26000, estimatedHours: 9 });
  assert.deepEqual(router.getCategoryEstimate('Accessibility'), { estimatedCost: 14000, estimatedHours: 6 });
  assert.deepEqual(router.getCategoryEstimate('Other'), { estimatedCost: 10000, estimatedHours: 4 });
  assert.equal(router.getCategoryEstimate('Unknown'), null);
  assert.equal(router.getCategoryEstimate('toString'), null);
  assert.equal(router.getCategoryEstimate('constructor'), null);
  assert.equal(router.getCategoryEstimate('__proto__'), null);
  assert.equal(router.getCategoryEstimate({}), null);
});

test('POST /api/reports ignores spoofed client cost and hours', async () => {
  const { handler, inserted } = createHarness();
  const req = {
    user: { sub: '42', role: 'citizen' },
    body: {
      title: 'Deep pothole near crossing',
      description: 'Large pothole creating a hazard for cyclists and scooters.',
      category: 'Road damage',
      nodeId: 'central-square',
      severity: 5,
      estimatedCost: 1000,
      estimatedHours: 1
    }
  };
  const res = makeRes();
  let nextErr = null;
  await handler(req, res, (err) => { nextErr = err; });
  assert.equal(nextErr, null);
  assert.equal(res.statusCode, 201);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].estimatedCost, 18000);
  assert.equal(inserted[0].estimatedHours, 7);
  assert.equal(res.body.report.estimatedCost, 18000);
  assert.equal(res.body.report.estimatedHours, 7);
});

test('POST /api/reports assigns estimates even when cost and hours are omitted', async () => {
  const { handler, inserted } = createHarness();
  const req = {
    user: { sub: '42', role: 'citizen' },
    body: {
      title: 'Water pipe burst by lane',
      description: 'Clean water leaking across the road for several hours.',
      category: 'Water leak',
      nodeId: 'central-square',
      severity: 5
    }
  };
  const res = makeRes();
  await handler(req, res, (err) => { throw err; });
  assert.equal(res.statusCode, 201);
  assert.equal(inserted[0].estimatedCost, 26000);
  assert.equal(inserted[0].estimatedHours, 9);
});

test('POST /api/reports rejects prototype key category', async () => {
  const { handler, inserted } = createHarness();
  const req = {
    user: { sub: '42', role: 'citizen' },
    body: {
      title: 'Invalid category report',
      description: 'Testing prototype key rejection in category lookup.',
      category: 'toString',
      nodeId: 'central-square',
      severity: 3
    }
  };
  const res = makeRes();
  await handler(req, res, (err) => { throw err; });
  assert.equal(res.statusCode, 400);
  assert.equal(inserted.length, 0);
});
