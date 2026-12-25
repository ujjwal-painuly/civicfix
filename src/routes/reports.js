const express = require('express');
const { ObjectId } = require('mongodb');
const { getMongoDb } = require('../db/mongo');
const { query } = require('../db/postgres');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { auditEvent } = require('../services/audit');
const router = express.Router();
const CATEGORY_ESTIMATES = Object.freeze({
  'Road damage': Object.freeze({ estimatedCost: 18000, estimatedHours: 7 }),
  Streetlight: Object.freeze({ estimatedCost: 8000, estimatedHours: 3 }),
  Waste: Object.freeze({ estimatedCost: 4000, estimatedHours: 2 }),
  'Water leak': Object.freeze({ estimatedCost: 26000, estimatedHours: 9 }),
  Accessibility: Object.freeze({ estimatedCost: 14000, estimatedHours: 6 }),
  Other: Object.freeze({ estimatedCost: 10000, estimatedHours: 4 })
});

function getCategoryEstimate(category) {
  return typeof category === 'string' && Object.hasOwn(CATEGORY_ESTIMATES, category)
    ? CATEGORY_ESTIMATES[category]
    : null;
}

const VALID_STATUSES = new Set(['Open', 'In progress', 'Resolved']);
const MAX_SEARCH_LENGTH = 100;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseStrictInt(raw, fallback) {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return NaN;
  return Number(raw.trim());
}

router.get('/', async (req, res, next) => {
  try {
    const status = req.query.status === undefined || req.query.status === '' ? null : req.query.status;
    if (status !== null && (typeof status !== 'string' || !VALID_STATUSES.has(status))) {
      return res.status(400).json({ error: 'Invalid report status filter.' });
    }
    const category = req.query.category === undefined || req.query.category === '' ? null : req.query.category;
    if (category !== null && !getCategoryEstimate(category)) {
      return res.status(400).json({ error: 'Invalid report category filter.' });
    }
    if (req.query.q !== undefined && typeof req.query.q !== 'string') {
      return res.status(400).json({ error: 'Invalid search query.' });
    }
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (search.length > MAX_SEARCH_LENGTH) {
      return res.status(400).json({ error: `Search query must be at most ${MAX_SEARCH_LENGTH} characters.` });
    }
    const limit = parseStrictInt(req.query.limit, 20);
    const page = parseStrictInt(req.query.page, 1);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return res.status(400).json({ error: 'Page size must be an integer between 1 and 50.' });
    }
    if (!Number.isInteger(page) || page < 1 || page > 10000) {
      return res.status(400).json({ error: 'Page must be an integer between 1 and 10000.' });
    }
    const filter = {};
    if (status) filter.status = status;
    if (category) filter.category = category;
    if (search) {
      // Escape regex metacharacters so user input is matched literally and cannot cause ReDoS.
      const pattern = new RegExp(escapeRegex(search), 'i');
      filter.$or = [
        { title: pattern },
        { description: pattern },
        { category: pattern },
        { locationName: pattern }
      ];
    }
    const collection = getMongoDb().collection('reports');
    const [total, docs] = await Promise.all([
      collection.countDocuments(filter),
      collection.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).toArray()
    ]);
    const names = await query('SELECT id,name,zone FROM graph_nodes');
    const nodeLookup = new Map(names.rows.map((n) => [n.id, n]));
    const isAdmin = req.user?.role === 'admin';
    const totalPages = Math.max(1, Math.ceil(total / limit));
    res.json({
      reports: docs.map(({ createdBy, ...d }) => ({
        ...d, ...(isAdmin ? { createdBy } : {}), _id: String(d._id),
        node: nodeLookup.get(d.nodeId) || null
      })),
      page, limit, total, totalPages, hasMore: page * limit < total
    });
  } catch (error) { next(error); }
});


router.get('/:id', async (req, res, next) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!ObjectId.isValid(id)) return res.status(400).json({ error: 'Enter a valid complaint reference.' });
    const report = await getMongoDb().collection('reports').findOne({ _id: new ObjectId(id) });
    if (!report) return res.status(404).json({ error: 'No complaint was found for that reference.' });
    res.json({
      report: {
        _id: String(report._id),
        title: report.title,
        description: report.description,
        category: report.category,
        locationName: report.locationName,
        status: report.status,
        severity: report.severity,
        createdAt: report.createdAt,
        updatedAt: report.updatedAt
      }
    });
  } catch (error) { next(error); }
});

router.post('/', requireAuth, async (req, res, next) => {
  try {
    const title = String(req.body.title || '').trim();
    const description = String(req.body.description || '').trim();
    const category = typeof req.body.category === 'string' ? req.body.category.trim() : '';
    const nodeId = String(req.body.nodeId || '');
    const severity = Number(req.body.severity);
    const estimate = getCategoryEstimate(category);
    if (title.length < 5 || title.length > 120) return res.status(400).json({ error: 'Title must be 5–120 characters.' });
    if (description.length < 10 || description.length > 1000) return res.status(400).json({ error: 'Description must be 10–1,000 characters.' });
    if (!estimate) return res.status(400).json({ error: 'Choose a supported issue category.' });
    if (!Number.isInteger(severity) || severity < 1 || severity > 5) return res.status(400).json({ error: 'Severity must be 1–5.' });
    const node = await query('SELECT id,name FROM graph_nodes WHERE id=$1', [nodeId]);
    if (!node.rows.length) return res.status(400).json({ error: 'Choose a location from the list.' });
    // Always derive repair cost and hours on the server so clients cannot skew the planner.
    const { estimatedCost, estimatedHours } = estimate;
    const report = { title, description, category, nodeId, locationName: node.rows[0].name, severity, estimatedCost, estimatedHours, status: 'Open', createdBy: Number(req.user.sub), createdAt: new Date(), updatedAt: new Date() };
    const result = await getMongoDb().collection('reports').insertOne(report);
    await auditEvent(req, 'report.create', { resourceType: 'report', resourceId: result.insertedId });
    res.status(201).json({ report: { ...report, _id: String(result.insertedId), node: node.rows[0] } });
  } catch (error) { next(error); }
});

router.patch('/:id/status', requireAdmin, async (req, res, next) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Invalid report ID.' });
    const status = String(req.body.status || '');
    if (!['Open', 'In progress', 'Resolved'].includes(status)) return res.status(400).json({ error: 'Invalid status.' });
    const result = await getMongoDb().collection('reports').findOneAndUpdate({ _id: new ObjectId(req.params.id) }, { $set: { status, updatedAt: new Date() } }, { returnDocument: 'after' });
    if (!result) return res.status(404).json({ error: 'Report not found.' });
    await auditEvent(req, 'report.status.update', { resourceType: 'report', resourceId: req.params.id });
    res.json({ report: { ...result, _id: String(result._id) } });
  } catch (error) { next(error); }
});

router.CATEGORY_ESTIMATES = CATEGORY_ESTIMATES;
router.getCategoryEstimate = getCategoryEstimate;
module.exports = router;
