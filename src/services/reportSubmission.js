const { createHash } = require('node:crypto');

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

function validateIdempotencyKey(value) {
  if (value === undefined || value === null || value === '') {
    return { valid: true, key: null };
  }

  if (typeof value !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
    return { valid: false, key: null };
  }

  return { valid: true, key: value };
}

function hashReportPayload(report) {
  // Use an explicit field order so the same logical report always hashes alike.
  const payload = {
    title: report.title,
    description: report.description,
    category: report.category,
    nodeId: report.nodeId,
    severity: report.severity,
    estimatedCost: report.estimatedCost,
    estimatedHours: report.estimatedHours
  };

  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function createReport(collection, report, idempotencyKey = null) {
  if (!idempotencyKey) {
    const result = await collection.insertOne(report);
    return {
      report: { ...report, _id: result.insertedId },
      replayed: false,
      conflict: false
    };
  }

  const requestHash = hashReportPayload(report);
  const document = { ...report, idempotencyKey, requestHash };

  try {
    const result = await collection.insertOne(document);
    return {
      report: { ...document, _id: result.insertedId },
      replayed: false,
      conflict: false
    };
  } catch (error) {
    // The unique MongoDB index is the concurrency guard. Only handle its
    // duplicate-key error; unrelated database failures must reach the API.
    if (error.code !== 11000) throw error;

    const existing = await collection.findOne({
      createdBy: report.createdBy,
      idempotencyKey
    });

    if (!existing) throw error;

    if (existing.requestHash !== requestHash) {
      return { report: null, replayed: false, conflict: true };
    }

    return { report: existing, replayed: true, conflict: false };
  }
}

function toPublicReport(report, node) {
  const {
    _id,
    createdBy: _createdBy,
    idempotencyKey: _idempotencyKey,
    requestHash: _requestHash,
    ...fields
  } = report;

  return { ...fields, _id: String(_id), node };
}

module.exports = {
  validateIdempotencyKey,
  hashReportPayload,
  createReport,
  toPublicReport
};
