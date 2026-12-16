const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateIdempotencyKey,
  hashReportPayload,
  createReport,
  toPublicReport
} = require('../src/services/reportSubmission');

function createMemoryCollection() {
  const documents = [];
  return {
    documents,
    async insertOne(document) {
      const duplicate = document.idempotencyKey && documents.some((item) =>
        item.createdBy === document.createdBy
        && item.idempotencyKey === document.idempotencyKey
      );

      if (duplicate) {
        const error = new Error('duplicate key');
        error.code = 11000;
        throw error;
      }

      const saved = { ...document, _id: String(documents.length + 1) };
      documents.push(saved);
      return { insertedId: saved._id };
    },
    async findOne(filter) {
      return documents.find((item) =>
        item.createdBy === filter.createdBy
        && item.idempotencyKey === filter.idempotencyKey
      ) || null;
    }
  };
}

function sampleReport(overrides = {}) {
  return {
    title: 'Broken road near library',
    description: 'A pothole has damaged the road surface near the library entrance.',
    category: 'Road damage',
    nodeId: 'library',
    severity: 4,
    estimatedCost: 12000,
    estimatedHours: 3,
    status: 'Open',
    createdBy: 42,
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    updatedAt: new Date('2026-12-01T10:00:00.000Z'),
    ...overrides
  };
}

test('idempotency key validation accepts absent and valid keys only', () => {
  assert.deepEqual(validateIdempotencyKey(undefined), { valid: true, key: null });
  assert.deepEqual(validateIdempotencyKey('abc12345'), { valid: true, key: 'abc12345' });
  assert.equal(validateIdempotencyKey('short').valid, false);
  assert.equal(validateIdempotencyKey('contains spaces').valid, false);
  assert.equal(validateIdempotencyKey('x'.repeat(129)).valid, false);
  assert.equal(validateIdempotencyKey(123).valid, false);
});

test('report payload hash is stable and only changes when a submitted field changes', () => {
  const report = sampleReport();
  const samePayloadDifferentPropertyOrder = {
    estimatedHours: report.estimatedHours,
    estimatedCost: report.estimatedCost,
    severity: report.severity,
    nodeId: report.nodeId,
    category: report.category,
    description: report.description,
    title: report.title,
    createdBy: 999,
    status: 'Resolved'
  };

  assert.equal(hashReportPayload(report), hashReportPayload(samePayloadDifferentPropertyOrder));
  assert.notEqual(hashReportPayload(report), hashReportPayload({ ...report, severity: 5 }));
});

test('first report submission stores a key and an identical retry replays the same report', async () => {
  const collection = createMemoryCollection();
  const report = sampleReport();

  const first = await createReport(collection, report, 'retry-key-0001');
  const retry = await createReport(collection, report, 'retry-key-0001');

  assert.equal(first.conflict, false);
  assert.equal(first.replayed, false);
  assert.equal(retry.conflict, false);
  assert.equal(retry.replayed, true);
  assert.equal(first.report._id, retry.report._id);
  assert.equal(collection.documents.length, 1);

  const publicReport = toPublicReport(retry.report, { id: 'library', name: 'Public Library' });
  assert.equal(publicReport._id, first.report._id);
  assert.equal(Object.hasOwn(publicReport, 'createdBy'), false);
  assert.equal(Object.hasOwn(publicReport, 'idempotencyKey'), false);
  assert.equal(Object.hasOwn(publicReport, 'requestHash'), false);
});

test('reusing a key with a different payload returns a conflict without inserting', async () => {
  const collection = createMemoryCollection();
  const report = sampleReport();

  await createReport(collection, report, 'retry-key-0002');
  const replay = await createReport(
    collection,
    { ...report, title: 'Different title for the same key' },
    'retry-key-0002'
  );

  assert.equal(replay.conflict, true);
  assert.equal(replay.report, null);
  assert.equal(collection.documents.length, 1);
});

test('idempotency keys are scoped to the authenticated user', async () => {
  const collection = createMemoryCollection();

  const first = await createReport(collection, sampleReport({ createdBy: 42 }), 'shared-key-0001');
  const second = await createReport(collection, sampleReport({ createdBy: 99 }), 'shared-key-0001');

  assert.equal(first.replayed, false);
  assert.equal(second.replayed, false);
  assert.notEqual(first.report._id, second.report._id);
  assert.equal(collection.documents.length, 2);
});

test('requests without an idempotency key retain normal insert behaviour', async () => {
  const collection = createMemoryCollection();
  const report = sampleReport();

  const first = await createReport(collection, report);
  const second = await createReport(collection, report);

  assert.notEqual(first.report._id, second.report._id);
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, false);
  assert.equal(collection.documents.length, 2);
});

test('database errors other than duplicate-key errors are not swallowed', async () => {
  const collection = {
    async insertOne() {
      throw new Error('database unavailable');
    }
  };

  await assert.rejects(
    () => createReport(collection, sampleReport(), 'retry-key-0003'),
    /database unavailable/
  );
});
