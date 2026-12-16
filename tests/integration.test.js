const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { ObjectId } = require('mongodb');

const enabled = process.env.RUN_DB_INTEGRATION === '1'
  && Boolean(process.env.DATABASE_URL && process.env.MONGO_URI && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD);

test('CivicFix API end-to-end against PostgreSQL and MongoDB', { skip: !enabled }, async (t) => {
  const { connectMongo, getMongoDb, closeMongo } = require('../src/db/mongo');
  const { query, closePostgres } = require('../src/db/postgres');
  const app = require('../src/app');
  await connectMongo();
  await query('SELECT 1');

  const server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  const base = 'http://127.0.0.1:' + address.port;
  const email = 'integration-' + randomUUID() + '@example.test';
  // Exact 72-byte password makes the bcrypt truncation boundary a meaningful regression case.
  const password = ('E2E-' + randomUUID() + 'X'.repeat(72)).slice(0, 72);
  let userId = null;
  let reportId = null;
  let citizenCookie = null;
  let adminCookie = null;

  async function call(path, options = {}) {
    const method = options.method || 'GET';
    const headers = {};
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      if (options.csrf !== false) headers['x-civicfix-request'] = '1';
      if (options.origin !== null) headers.origin = options.origin || base;
    }
    if (options.cookie) headers.cookie = options.cookie;
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
    const response = await fetch(base + path, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    });
    let body = null;
    try { body = await response.json(); } catch {}
    const setCookie = response.headers.get('set-cookie');
    return { response, body, cookie: setCookie ? setCookie.split(';')[0] : null };
  }

  try {
    await t.test('request IDs trace normal responses, parser failures and API 404s', async () => {
      const health = await call('/api/health');
      const healthRequestId = health.response.headers.get('x-request-id');
      assert.match(healthRequestId || '', /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

      const malformed = await fetch(base + '/api/reports', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-civicfix-request': '1',
          origin: base
        },
        body: '{'
      });
      const malformedBody = await malformed.json();
      const malformedRequestId = malformed.headers.get('x-request-id');
      assert.equal(malformed.status, 400);
      assert.match(malformedRequestId || '', /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      assert.notEqual(malformedRequestId, healthRequestId);
      assert.equal(malformedBody.error, 'Request body must be valid JSON.');
      assert.equal(malformedBody.requestId, malformedRequestId);

      const missingRoute = await call('/api/route-that-does-not-exist');
      assert.equal(missingRoute.response.status, 404);
      assert.equal(missingRoute.body.requestId, missingRoute.response.headers.get('x-request-id'));
    });

    await t.test('write endpoints reject non-object and non-JSON request bodies', async () => {
      const arrayBody = await call('/api/auth/register', {
        method: 'POST',
        body: []
      });
      assert.equal(arrayBody.response.status, 400);
      assert.equal(arrayBody.body.error, 'Request body must be a JSON object.');

      const missingContentType = await fetch(base + '/api/auth/register', {
        method: 'POST',
        headers: {
          'x-civicfix-request': '1',
          origin: base
        },
        body: JSON.stringify({ name: 'Integration User', email, password })
      });
      const missingContentTypeBody = await missingContentType.json();
      assert.equal(missingContentType.status, 415);
      assert.equal(missingContentTypeBody.error, 'Content-Type must be application/json.');
      assert.ok(missingContentType.headers.get('x-request-id'));
    });

    await t.test('health and database-backed read APIs work', async () => {
      const health = await call('/api/health');
      assert.equal(health.response.status, 200);
      assert.equal(health.body.status, 'ok');
      assert.match(health.response.headers.get('cache-control') || '', /no-store/);
      const summary = await call('/api/dashboard/summary');
      assert.equal(summary.response.status, 200);
      assert.ok(summary.body.mappedLocations >= 10);
      const page1 = await call('/api/reports?page=1&limit=2');
      assert.equal(page1.response.status, 200);
      assert.equal(page1.body.reports.length, 2);
      assert.ok(page1.body.total >= 8);
      assert.equal(page1.body.hasMore, true);
      const page2 = await call('/api/reports?page=2&limit=2');
      assert.equal(page2.response.status, 200);
      assert.equal(page2.body.reports.length, 2);
      assert.ok(!page1.body.reports.some((a) => page2.body.reports.some((b) => a._id === b._id)));
      const badLimit = await call('/api/reports?page=1&limit=0');
      assert.equal(badLimit.response.status, 400);
      const badStatus = await call('/api/reports?status=Unknown&page=1&limit=2');
      assert.equal(badStatus.response.status, 400);

      const runsBefore = await query('SELECT COUNT(*)::int AS count FROM planning_runs');
      const preview = await call('/api/planning/demo?budget=60000&maxCrewHours=40&startNodeId=depot');
      assert.equal(preview.response.status, 200, JSON.stringify(preview.body));
      assert.equal(preview.body.demo, true);
      assert.ok(preview.body.totalCost <= preview.body.budget);
      assert.ok(preview.body.totalHours <= preview.body.maxCrewHours);
      assert.ok(Array.isArray(preview.body.selectedReports));
      assert.ok(preview.body.selectedReports.every((report) => !Object.hasOwn(report, 'createdBy')));
      assert.ok(['held-karp-exact', 'nearest-neighbour-heuristic'].includes(preview.body.routeMethod));
      const activeReports = await getMongoDb().collection('reports').countDocuments({ status: { $in: ['Open', 'In progress'] } });
      assert.equal(preview.body.candidateReportsConsidered + preview.body.candidateReportsOmitted, activeReports);
      assert.equal(preview.body.candidateLimit, 100);
      assert.equal(preview.body.workHoursModel, 'repair-labour-only');
      const runsAfter = await query('SELECT COUNT(*)::int AS count FROM planning_runs');
      assert.equal(runsAfter.rows[0].count, runsBefore.rows[0].count, 'public preview must not persist a planning run');

      const invalidPreview = await call('/api/planning/demo?budget=500&maxCrewHours=40&startNodeId=depot');
      assert.equal(invalidPreview.response.status, 400);
    });

    await t.test('unsafe requests require a same-origin header', async () => {
      const blockedHeader = await call('/api/auth/register', {
        method: 'POST', csrf: false,
        body: { name: 'Integration User', email, password }
      });
      assert.equal(blockedHeader.response.status, 403);
      const blockedOrigin = await call('/api/auth/register', {
        method: 'POST', origin: 'https://attacker.example',
        body: { name: 'Integration User', email, password }
      });
      assert.equal(blockedOrigin.response.status, 403);
    });

    await t.test('registration, duplicate detection, login and session identity work', async () => {
      const register = await call('/api/auth/register', {
        method: 'POST', body: { name: 'Integration User', email, password }
      });
      assert.equal(register.response.status, 201, JSON.stringify(register.body));
      assert.equal(register.body.user.role, 'citizen');
      assert.ok(register.cookie);
      citizenCookie = register.cookie;
      userId = register.body.user.id;
      const audit = await query("SELECT id FROM audit_logs WHERE actor_id=$1 AND event_type='auth.register'", [userId]);
      assert.equal(audit.rowCount, 1, 'registration should persist an audit event');

      const duplicate = await call('/api/auth/register', {
        method: 'POST', body: { name: 'Integration User', email: email.toUpperCase(), password }
      });
      assert.equal(duplicate.response.status, 409);

      const wrongPassword = await call('/api/auth/login', {
        method: 'POST', body: { email, password: randomUUID() }
      });
      assert.equal(wrongPassword.response.status, 401);

      // bcrypt considers only the first 72 bytes. A suffix must not be accepted as the same password.
      const overlongPassword = await call('/api/auth/login', {
        method: 'POST', body: { email, password: password + '-suffix' }
      });
      assert.equal(overlongPassword.response.status, 401);
      assert.equal(overlongPassword.cookie, null);

      const failedAudits = await query(
        "SELECT COUNT(*)::int AS count FROM audit_logs WHERE event_type='auth.login.failure' AND outcome='failure'"
      );
      assert.ok(failedAudits.rows[0].count >= 2, 'failed login attempts should have persisted audit events');

      const login = await call('/api/auth/login', {
        method: 'POST', body: { email: email.toUpperCase(), password }
      });
      assert.equal(login.response.status, 200);
      assert.equal(login.body.user.email, email);
      citizenCookie = login.cookie;
      const me = await call('/api/auth/me', { cookie: citizenCookie });
      assert.equal(me.response.status, 200);
      assert.equal(me.body.user.id, userId);
    });

    await t.test('citizen report creation persists in MongoDB and admin-only actions are blocked', async () => {
      const unauthenticated = await call('/api/reports', {
        method: 'POST',
        body: { title: 'Anonymous test report', description: 'This report must not be accepted.', category: 'Road damage', nodeId: 'depot', severity: 2, estimatedCost: 5000, estimatedHours: 2 }
      });
      assert.equal(unauthenticated.response.status, 401);

      const title = 'E2E test report ' + randomUUID();
      const idempotencyKey = randomUUID();
      const reportPayload = {
        title,
        description: 'A durable integration test report for database persistence.',
        category: 'Road damage',
        nodeId: 'central-square',
        severity: 4,
        estimatedCost: 5000,
        estimatedHours: 2
      };

      // Simulate a browser retrying after an uncertain network result. MongoDB's
      // unique index must allow exactly one insert for concurrent same-key calls.
      const submissions = await Promise.all(Array.from({ length: 3 }, () => call('/api/reports', {
        method: 'POST', cookie: citizenCookie, idempotencyKey, body: reportPayload
      })));
      const created = submissions.find((result) => result.response.status === 201);
      assert.ok(created, JSON.stringify(submissions.map((result) => ({ status: result.response.status, body: result.body }))));
      assert.equal(submissions.filter((result) => result.response.status === 201).length, 1);
      assert.equal(submissions.filter((result) => result.response.status === 200).length, 2);
      reportId = created.body.report._id;
      assert.ok(submissions.every((result) => result.body.report._id === reportId));
      assert.equal(submissions.filter((result) => result.response.headers.get('idempotency-replayed') === 'true').length, 2);
      assert.ok(await getMongoDb().collection('reports').findOne({ _id: new ObjectId(reportId), title }));
      const createAudits = await query(
        "SELECT COUNT(*)::int AS count FROM audit_logs WHERE event_type='report.create' AND resource_id=$1",
        [reportId]
      );
      assert.equal(createAudits.rows[0].count, 1, 'only the first successful insert should create a report audit event');

      const conflictingReplay = await call('/api/reports', {
        method: 'POST', cookie: citizenCookie, idempotencyKey,
        body: { ...reportPayload, title: title + ' changed' }
      });
      assert.equal(conflictingReplay.response.status, 409);
      assert.match(conflictingReplay.body.error, /different report payload/);

      const invalidKey = await call('/api/reports', {
        method: 'POST', cookie: citizenCookie, idempotencyKey: 'bad key',
        body: reportPayload
      });
      assert.equal(invalidKey.response.status, 400);

      const listed = await call('/api/reports?page=1&limit=50');
      const listedReport = listed.body.reports.find((report) => report._id === reportId);
      assert.ok(listedReport);
      assert.equal(Object.hasOwn(listedReport, 'idempotencyKey'), false);
      assert.equal(Object.hasOwn(listedReport, 'requestHash'), false);

      const forbiddenStatus = await call('/api/reports/' + reportId + '/status', {
        method: 'PATCH', cookie: citizenCookie, body: { status: 'Resolved' }
      });
      assert.equal(forbiddenStatus.response.status, 403);
      const forbiddenPlanner = await call('/api/planning/optimize', {
        method: 'POST', cookie: citizenCookie, body: { budget: 60000, maxCrewHours: 40, startNodeId: 'depot' }
      });
      assert.equal(forbiddenPlanner.response.status, 403);
    });

    await t.test('admin can change road/report status and persist a repair plan', async () => {
      const login = await call('/api/auth/login', {
        method: 'POST',
        body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }
      });
      assert.equal(login.response.status, 200, JSON.stringify(login.body));
      assert.equal(login.body.user.role, 'admin');
      adminCookie = login.cookie;

      const graph = await call('/api/graph');
      assert.equal(graph.response.status, 200);
      const edge = graph.body.edges[0];
      const previous = Boolean(edge.is_closed);
      const updateEdge = await call('/api/graph/edges/' + edge.id + '/status', {
        method: 'PATCH', cookie: adminCookie, body: { isClosed: !previous }
      });
      assert.equal(updateEdge.response.status, 200);
      assert.equal(Boolean(updateEdge.body.edge.is_closed), !previous);
      const restoreEdge = await call('/api/graph/edges/' + edge.id + '/status', {
        method: 'PATCH', cookie: adminCookie, body: { isClosed: previous }
      });
      assert.equal(restoreEdge.response.status, 200);

      const status = await call('/api/reports/' + reportId + '/status', {
        method: 'PATCH', cookie: adminCookie, body: { status: 'In progress' }
      });
      assert.equal(status.response.status, 200, JSON.stringify(status.body));
      assert.equal(Object.hasOwn(status.body.report, 'idempotencyKey'), false);
      assert.equal(Object.hasOwn(status.body.report, 'requestHash'), false);
      const inProgress = await call('/api/reports?status=In%20progress&page=1&limit=50');
      assert.ok(inProgress.body.reports.some((report) => report._id === reportId));

      const plan = await call('/api/planning/optimize', {
        method: 'POST', cookie: adminCookie,
        body: { budget: 60000, startNodeId: 'depot' }
      });
      assert.equal(plan.response.status, 200, JSON.stringify(plan.body));
      assert.ok(plan.body.planId);
      assert.ok(plan.body.totalCost <= plan.body.budget);
      assert.ok(plan.body.totalHours <= plan.body.maxCrewHours);
      assert.ok(Array.isArray(plan.body.selectedReports));
      assert.ok(['held-karp-exact', 'nearest-neighbour-heuristic'].includes(plan.body.routeMethod));
      const history = await call('/api/planning/history', { cookie: adminCookie });
      assert.equal(history.response.status, 200);
      assert.ok(history.body.runs.some((run) => Number(run.id) === plan.body.planId));
    });

    await t.test('logout revokes copied session cookies', async () => {
      const copiedCookie = citizenCookie;
      const logout = await call('/api/auth/logout', { method: 'POST', cookie: citizenCookie });
      assert.equal(logout.response.status, 204);
      const replay = await call('/api/auth/me', { cookie: copiedCookie });
      assert.equal(replay.response.status, 401, 'a copied JWT must stop working after logout');
    });
  } finally {
    if (reportId) await getMongoDb().collection('reports').deleteOne({ _id: new ObjectId(reportId) }).catch(() => {});
    if (userId) {
      await query('DELETE FROM planning_runs WHERE created_by=$1', [userId]).catch(() => {});
      await query('DELETE FROM users WHERE id=$1', [userId]).catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
    await Promise.allSettled([closeMongo(), closePostgres()]);
  }
});
