const express = require('express');
const rateLimit = require('express-rate-limit');
const { getMongoDb } = require('../db/mongo');
const { query } = require('../db/postgres');
const { requireAdmin } = require('../middleware/auth');
const { buildGraph, shortestPathsFrom } = require('../services/graph');
const { selectRepairsWithHoursDP, scoreIssue } = require('../services/optimizer');
const { planCrewRoute } = require('../services/routePlanner');
const { auditEvent } = require('../services/audit');
const router = express.Router();
const MAX_PLANNING_CANDIDATES = 100;
const DEMO_LIMITS = Object.freeze({
  minBudget: 1000,
  maxBudget: 200000,
  minCrewHours: 1,
  maxCrewHours: 48,
  maxCandidates: 50,
  rateLimitPerMinute: 20
});

const demoPlannerLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: DEMO_LIMITS.rateLimitPerMinute,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many demo planner requests. Please wait a minute and try again.' }
});

function parseStrictInt(raw, fallback) {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return NaN;
  return Number(raw.trim());
}

function buildSkippedReports(allCandidates, reachableIds, selectedIds, budget, maxCrewHours) {
  const skipped = [];
  for (const issue of allCandidates) {
    const id = String(issue._id);
    if (selectedIds.has(id)) continue;
    const cost = Number(issue.estimatedCost || 0);
    const hours = Math.max(1, Math.ceil(Number(issue.estimatedHours) || 1));
    let reasonCode = 'lower-priority-tradeoff';
    let reason = 'Fits on its own, but skipped because another combination achieved a higher priority score within the budget and hour limits.';

    if (!reachableIds.has(id)) {
      reasonCode = 'unreachable';
      reason = 'Location cannot be reached from the selected start point (closed or disconnected road).';
    } else if (cost > budget && hours > maxCrewHours) {
      reasonCode = 'exceeds-budget-and-hours';
      reason = 'Alone exceeds both the budget and available repair hours.';
    } else if (cost > budget) {
      reasonCode = 'exceeds-budget';
      reason = 'Repair cost alone exceeds the available budget.';
    } else if (hours > maxCrewHours) {
      reasonCode = 'exceeds-hours';
      reason = 'Repair time alone exceeds the available crew hours.';
    }

    skipped.push({
      id,
      title: issue.title,
      category: issue.category,
      nodeId: issue.nodeId,
      locationName: issue.locationName,
      severity: issue.severity,
      estimatedCost: issue.estimatedCost,
      estimatedHours: issue.estimatedHours,
      priorityScore: scoreIssue(issue),
      reasonCode,
      reason
    });
  }
  return skipped;
}

router.get('/demo', demoPlannerLimiter, async (req, res, next) => {
  try {
    const budget = parseStrictInt(req.query.budget, 50000);
    const maxCrewHours = parseStrictInt(req.query.maxCrewHours, 40);
    const startNodeId = req.query.startNodeId === undefined ? 'depot' : req.query.startNodeId;
    if (typeof startNodeId !== 'string' || !startNodeId.trim()) {
      return res.status(400).json({ error: 'Select a valid crew start location.' });
    }
    if (!Number.isInteger(budget) || budget < DEMO_LIMITS.minBudget || budget > DEMO_LIMITS.maxBudget) {
      return res.status(400).json({ error: 'Demo budget must be an integer between ₹1,000 and ₹2,00,000.' });
    }
    if (!Number.isInteger(maxCrewHours) || maxCrewHours < DEMO_LIMITS.minCrewHours || maxCrewHours > DEMO_LIMITS.maxCrewHours) {
      return res.status(400).json({ error: 'Demo crew hours must be an integer between 1 and 48.' });
    }

    const [nodeResult, edgeResult] = await Promise.all([
      query('SELECT id,name,zone,kind,map_x,map_y FROM graph_nodes'),
      query('SELECT source_node_id,target_node_id,distance_km,is_closed FROM graph_edges')
    ]);
    if (!nodeResult.rows.some((node) => node.id === startNodeId)) {
      return res.status(400).json({ error: 'Select a valid crew start location.' });
    }

    const graph = buildGraph(nodeResult.rows, edgeResult.rows);
    const activeReportFilter = { status: { $in: ['Open', 'In progress'] } };
    const reportCollection = getMongoDb().collection('reports');
    const [totalCandidateReports, reports] = await Promise.all([
      reportCollection.countDocuments(activeReportFilter),
      reportCollection.find(activeReportFilter)
        // scoreIssue is severity * 100 + an age bonus capped at 30;
        // severity descending, then oldest first, keeps the highest-scoring candidates.
        .sort({ severity: -1, createdAt: 1, _id: 1 })
        .limit(DEMO_LIMITS.maxCandidates)
        .toArray()
    ]);
    const candidateReportsOmitted = Math.max(0, totalCandidateReports - reports.length);
    const fromStart = shortestPathsFrom(graph, startNodeId).distances;
    const reachableReports = reports.filter((issue) => Number.isFinite(fromStart.get(issue.nodeId) ?? Infinity));
    const reachableIds = new Set(reachableReports.map((issue) => String(issue._id)));
    const optimised = selectRepairsWithHoursDP(reachableReports, budget, maxCrewHours);
    const plannedRoute = planCrewRoute(graph, startNodeId, optimised.selected);
    const selectedIds = new Set(plannedRoute.orderedReports.map((issue) => String(issue._id)));
    const selectedReports = plannedRoute.orderedReports.map((issue, index) => ({
      id: String(issue._id),
      stopNumber: index + 1,
      title: issue.title,
      category: issue.category,
      nodeId: issue.nodeId,
      locationName: issue.locationName,
      severity: issue.severity,
      estimatedCost: issue.estimatedCost,
      estimatedHours: issue.estimatedHours,
      priorityScore: scoreIssue(issue)
    }));
    const skippedReports = buildSkippedReports(reports, reachableIds, selectedIds, budget, maxCrewHours);
    const nodesById = new Map(nodeResult.rows.map((node) => [node.id, node]));
    const routeNodes = plannedRoute.routeNodeIds.map((id) => nodesById.get(id)).filter(Boolean);

    // This endpoint is intentionally read-only: it neither saves a planning run nor writes audit events.
    res.json({
      demo: true,
      startNodeId,
      budget,
      totalCost: optimised.totalCost,
      budgetRemaining: budget - optimised.totalCost,
      maxCrewHours,
      totalHours: optimised.totalHours,
      hoursRemaining: maxCrewHours - optimised.totalHours,
      priorityScore: optimised.priorityScore,
      totalDistanceKm: plannedRoute.totalDistanceKm,
      selectedReports,
      skippedReports,
      routeNodes,
      legs: plannedRoute.legs,
      excludedUnreachable: reports.length - reachableReports.length,
      candidateReportsConsidered: reports.length,
      candidateReportsOmitted,
      candidateLimit: DEMO_LIMITS.maxCandidates,
      limits: {
        minBudget: DEMO_LIMITS.minBudget,
        maxBudget: DEMO_LIMITS.maxBudget,
        minCrewHours: DEMO_LIMITS.minCrewHours,
        maxCrewHours: DEMO_LIMITS.maxCrewHours
      },
      workHoursModel: 'repair-labour-only',
      routeMethod: plannedRoute.method,
      note: plannedRoute.method === 'held-karp-exact'
        ? 'Read-only preview: repairs are selected with 0/1 knapsack DP, then ordered exactly with Held-Karp bitmask DP over Dijkstra shortest-path distances. The route is open and does not return to the depot.'
        : 'Read-only preview: repairs are selected with 0/1 knapsack DP. Too many stops for exact search, so the order uses a nearest-neighbour heuristic and is not guaranteed optimal.'
    });
  } catch (error) { next(error); }
});

router.post('/optimize', requireAdmin, async (req, res, next) => {
  try {
    const budget = Number(req.body.budget);
    const maxCrewHours = req.body.maxCrewHours === undefined ? 40 : Number(req.body.maxCrewHours);
    const startNodeId = String(req.body.startNodeId || 'depot');
    if (!Number.isInteger(budget) || budget < 1000 || budget > 5000000) return res.status(400).json({ error: 'Budget must be an integer between ₹1,000 and ₹5,000,000.' });
    if (!Number.isInteger(maxCrewHours) || maxCrewHours < 1 || maxCrewHours > 80) return res.status(400).json({ error: 'Crew hours must be an integer between 1 and 80.' });
    const [nodeResult, edgeResult, startResult] = await Promise.all([
      query('SELECT id,name,zone,kind,map_x,map_y FROM graph_nodes'),
      query('SELECT source_node_id,target_node_id,distance_km,is_closed FROM graph_edges'),
      query('SELECT id FROM graph_nodes WHERE id=$1', [startNodeId])
    ]);
    if (!startResult.rows.length) return res.status(400).json({ error: 'Select a valid crew start location.' });
    const graph = buildGraph(nodeResult.rows, edgeResult.rows);
    const activeReportFilter = { status: { $in: ['Open', 'In progress'] } };
    const reportCollection = getMongoDb().collection('reports');
    const [totalCandidateReports, reports] = await Promise.all([
      reportCollection.countDocuments(activeReportFilter),
      reportCollection.find(activeReportFilter)
        // Keep the bounded candidate set aligned with the urgency score, not newest-first.
        .sort({ severity: -1, createdAt: 1, _id: 1 })
        .limit(MAX_PLANNING_CANDIDATES)
        .toArray()
    ]);
    const candidateReportsOmitted = Math.max(0, totalCandidateReports - reports.length);
    // One single-source Dijkstra from the depot answers reachability for every report at once.
    const fromStart = shortestPathsFrom(graph, startNodeId).distances;
    const reachableReports = reports.filter((issue) => Number.isFinite(fromStart.get(issue.nodeId) ?? Infinity));
    const reachableIds = new Set(reachableReports.map((issue) => String(issue._id)));
    const optimised = selectRepairsWithHoursDP(reachableReports, budget, maxCrewHours);
    const plannedRoute = planCrewRoute(graph, startNodeId, optimised.selected);
    const selectedIds = new Set(plannedRoute.orderedReports.map((r) => String(r._id)));
    const selected = plannedRoute.orderedReports.map((r, index) => ({ ...r, _id: String(r._id), stopNumber: index + 1, priorityScore: scoreIssue(r) }));
    const skippedReports = buildSkippedReports(reports, reachableIds, selectedIds, budget, maxCrewHours);
    const nodesById = new Map(nodeResult.rows.map((n) => [n.id, n]));
    const routeNodes = plannedRoute.routeNodeIds.map((id) => nodesById.get(id)).filter(Boolean);
    const saved = await query(
      'INSERT INTO planning_runs (created_by,start_node_id,budget_limit,total_cost,priority_score,selected_report_ids,route_node_ids,distance_km) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8) RETURNING id,created_at',
      [Number(req.user.sub), startNodeId, budget, optimised.totalCost, optimised.priorityScore, JSON.stringify(selected.map((r) => r._id)), JSON.stringify(plannedRoute.routeNodeIds), plannedRoute.totalDistanceKm]
    );
    await auditEvent(req, 'planning.optimize', { resourceType: 'planning_run', resourceId: saved.rows[0].id });
    res.json({
      planId: Number(saved.rows[0].id), createdAt: saved.rows[0].created_at,
      startNodeId,
      budget, totalCost: optimised.totalCost, budgetRemaining: budget - optimised.totalCost,
      maxCrewHours, totalHours: optimised.totalHours, hoursRemaining: maxCrewHours - optimised.totalHours,
      priorityScore: optimised.priorityScore, totalDistanceKm: plannedRoute.totalDistanceKm,
      selectedReports: selected, skippedReports, routeNodes, legs: plannedRoute.legs,
      excludedUnreachable: reports.length - reachableReports.length,
      candidateReportsConsidered: reports.length,
      candidateReportsOmitted,
      candidateLimit: MAX_PLANNING_CANDIDATES,
      workHoursModel: 'repair-labour-only',
      routeMethod: plannedRoute.method,
      note: plannedRoute.method === 'held-karp-exact'
        ? 'Repairs are selected with 0/1 knapsack DP. The visiting order is solved exactly with Held-Karp bitmask DP over Dijkstra shortest-path distances (open route, no return to depot).'
        : 'Repairs are selected with 0/1 knapsack DP. Too many stops for exact search, so the order uses a nearest-neighbour heuristic over Dijkstra distances and is not guaranteed optimal.'
    });
  } catch (error) { next(error); }
});

router.get('/history', requireAdmin, async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT p.id,p.start_node_id,p.budget_limit,p.total_cost,p.priority_score,p.selected_report_ids,p.route_node_ids,p.distance_km,p.created_at,u.name AS created_by_name
       FROM planning_runs p LEFT JOIN users u ON u.id=p.created_by ORDER BY p.created_at DESC LIMIT 20`
    );
    res.json({ runs: rows });
  } catch (error) { next(error); }
});

router.DEMO_LIMITS = DEMO_LIMITS;
module.exports = router;
