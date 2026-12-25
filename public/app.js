const $ = (selector) => document.querySelector(selector);
const state = {
  user: null, nodes: [], edges: [], reports: [], page: 0, limit: 20, total: 0,
  hasMore: false, filter: 'All', category: '', search: '', authMode: 'register',
  returnToReport: false, lastSubmittedId: null
};
let reportsRequestSeq = 0;
let searchDebounceTimer;
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[char]));
const money = (value) => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', maximumFractionDigits: 0
}).format(Number(value || 0));

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'include',
    ...options,
    headers: {
      'X-CivicFix-Request': '1',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status}).`);
  return body;
}

let toastTimer;
function toast(message, error = false) {
  const element = $('#toast');
  element.textContent = message;
  element.classList.toggle('error', error);
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'), 3500);
}
function dateLabel(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' :
    new Intl.DateTimeFormat('en-IN', { day:'numeric', month:'short', year:'numeric' }).format(date);
}
function statusClass(status) {
  return status === 'Resolved' ? 'resolved' : status === 'In progress' ? 'progress' : 'open';
}
function referenceFor(id) {
  return 'CF-' + String(id || '').toUpperCase();
}
function setUser(user) {
  state.user = user;
  $('#user-chip').textContent = user ? user.name + (user.role === 'admin' ? ' · Admin' : '') : '';
  $('#user-chip').classList.toggle('hidden', !user);
  $('#auth-open').classList.toggle('hidden', !!user);
  $('#logout-button').classList.toggle('hidden', !user);
  $('#report-section').classList.toggle('hidden', !user || user.role !== 'citizen');
  $('#admin-panel').classList.toggle('hidden', user?.role !== 'admin');
  if (!user) {
    state.lastSubmittedId = null;
    state.returnToReport = false;
    $('#submission-success').classList.add('hidden');
    $('#submitted-reference').textContent = '';
    $('#plan-result').classList.add('hidden');
    $('#plan-result').innerHTML = '';
    $('#admin-roads').innerHTML = '';
  } else if (user.role === 'admin') {
    $('#admin-summary').textContent =
      'You are signed in as an administrator. You can update complaint statuses, close or reopen roads, and prepare a repair plan.';
    renderAdminRoads();
  }
  renderReports();
}
function renderAdminRoads() {
  const container = $('#admin-roads');
  if (!container || state.user?.role !== 'admin') return;
  if (!state.edges.length) {
    container.innerHTML = '<p class="plan-empty">No road segments loaded.</p>';
    return;
  }
  const nodesById = new Map(state.nodes.map((node) => [node.id, node.name]));
  container.innerHTML = state.edges.map((edge) => {
    const a = nodesById.get(edge.source_node_id) || edge.source_node_id;
    const b = nodesById.get(edge.target_node_id) || edge.target_node_id;
    const closed = Boolean(edge.is_closed);
    return `<div class="road-row">
      <span><strong>${esc(a)} ↔ ${esc(b)}</strong> <small>${Number(edge.distance_km).toFixed(1)} km</small></span>
      <span class="status-tag ${closed ? 'closed' : 'resolved'}">${closed ? 'Closed' : 'Open'}</span>
      <button class="small-button" type="button" data-toggle-edge="${Number(edge.id)}" data-next-closed="${closed ? 'false' : 'true'}">${closed ? 'Reopen' : 'Close road'}</button>
    </div>`;
  }).join('');
}
function openAuth(mode = 'register') {
  setAuthMode(mode);
  $('#auth-section').classList.remove('hidden');
  setTimeout(() => $('#auth-form input[name="email"]').focus(), 40);
}
function closeAuth() { $('#auth-section').classList.add('hidden'); }
function setAuthMode(mode) {
  state.authMode = mode;
  document.querySelectorAll('[data-auth-mode]').forEach((button) =>
    button.classList.toggle('active', button.dataset.authMode === mode));
  const registering = mode === 'register';
  $('#name-field').classList.toggle('hidden', !registering);
  $('#auth-title').textContent = registering ? 'Create a citizen account' : 'Welcome back';
  $('#auth-subtitle').textContent = registering
    ? 'Create an account to submit a new public issue.'
    : 'Sign in to your CivicFix account.';
  $('#auth-submit').textContent = registering ? 'Create account' : 'Sign in';
  $('#auth-form input[name="name"]').required = registering;
  $('#auth-form input[name="password"]').autocomplete = registering ? 'new-password' : 'current-password';
}
function fillLocationOptions() {
  const select = $('#report-location');
  select.innerHTML = '<option value="" disabled selected>Choose a nearby landmark</option>' +
    state.nodes.map((node) => `<option value="${esc(node.id)}">${esc(node.name)} · ${esc(node.zone)}</option>`).join('');
  const demoStart = $('#demo-start-node');
  if (demoStart && state.nodes.length) {
    const previous = demoStart.value || 'depot';
    demoStart.innerHTML = state.nodes.map((node) =>
      `<option value="${esc(node.id)}" ${node.id === previous ? 'selected' : ''}>${esc(node.name)} · ${esc(node.zone)}</option>`
    ).join('');
  }
}
function renderMetrics(summary) {
  $('#metric-total').textContent = summary.total ?? '—';
  $('#metric-open').textContent = summary.open ?? '—';
  $('#metric-progress').textContent = summary.inProgress ?? '—';
  $('#metric-resolved').textContent = summary.resolved ?? '—';
}
function renderReports() {
  const shown = state.reports;
  const summary = $('#report-summary');
  if (summary) {
    summary.textContent = state.total
      ? `Showing ${shown.length} of ${state.total} matching report${state.total === 1 ? '' : 's'}`
      : 'No matching reports found';
  }
  $('#load-more-button').classList.toggle('hidden', !state.hasMore);
  if (!shown.length) {
    $('#report-grid').innerHTML = '<div class="loading-state">No reports found. Try another search, category or status filter.</div>';
    return;
  }
  $('#report-grid').innerHTML = shown.map((report) => {
    const statusOptions = ['Open','In progress','Resolved'].map((status) =>
      `<option value="${status}" ${status === report.status ? 'selected' : ''}>${status}</option>`).join('');
    const adminControls = state.user?.role === 'admin'
      ? `<div class="report-admin"><select data-status-id="${esc(report._id)}" aria-label="Status for ${esc(report.title)}">${statusOptions}</select><button class="small-button" data-update-status="${esc(report._id)}" type="button">Update status</button></div>`
      : '';
    return `<article class="report-card">
      <div class="report-top"><span class="category-tag">${esc(report.category)}</span><span class="status-tag ${statusClass(report.status)}">${esc(report.status)}</span></div>
      <h3>${esc(report.title)}</h3>
      <p class="description">${esc(report.description)}</p>
      <div class="report-meta"><span>⌖ ${esc(report.locationName || report.node?.name || 'Location unavailable')}</span><button type="button" class="reference-link" data-track-id="${esc(report._id)}">Track · ${esc(referenceFor(report._id))}</button><span>${dateLabel(report.createdAt)}</span></div>
      ${adminControls}
    </article>`;
  }).join('');
}
async function loadReports(reset = true) {
  const requestSeq = ++reportsRequestSeq;
  const page = reset ? 1 : state.page + 1;
  const params = new URLSearchParams({ page:String(page), limit:String(state.limit) });
  if (state.filter !== 'All') params.set('status', state.filter);
  if (state.category) params.set('category', state.category);
  const query = state.search.trim();
  if (query) params.set('q', query);
  const result = await api('/api/reports?' + params.toString());
  if (requestSeq !== reportsRequestSeq) return;
  state.reports = reset ? result.reports : state.reports.concat(result.reports);
  state.page = result.page;
  state.total = result.total;
  state.hasMore = result.hasMore;
  renderReports();
}
async function loadPageData() {
  try {
    const [summary, graph] = await Promise.all([api('/api/dashboard/summary'), api('/api/graph')]);
    renderMetrics(summary);
    state.nodes = graph.nodes || [];
    state.edges = graph.edges || [];
    fillLocationOptions();
    if (state.user?.role === 'admin') renderAdminRoads();
    await loadReports(true);
  } catch (error) {
    $('#report-grid').innerHTML = '<div class="loading-state">' + esc(error.message) + '. Please refresh the page and try again.</div>';
    toast(error.message, true);
  }
}
async function trackReport(idOrReference) {
  const raw = String(idOrReference || '').trim().replace(/^CF-/i, '').replace(/\s/g, '');
  if (!/^[a-f0-9]{24}$/i.test(raw)) {
    throw new Error('Enter the full reference number shown after submitting your report.');
  }
  const result = await api('/api/reports/' + encodeURIComponent(raw));
  const report = result.report;
  const panel = $('#track-result');
  panel.innerHTML = `<div class="report-top"><span class="category-tag">${esc(report.category)}</span><span class="status-tag ${statusClass(report.status)}">${esc(report.status)}</span></div>
    <h3>${esc(report.title)}</h3>
    <p>${esc(report.description)}</p>
    <p>Location: <strong>${esc(report.locationName || 'Not available')}</strong></p>
    <p class="track-reference">${esc(referenceFor(report._id))} · Submitted ${dateLabel(report.createdAt)}</p>`;
  panel.classList.remove('hidden');
}
function focusReportForm() {
  if (!state.user) {
    state.returnToReport = true;
    openAuth('register');
    return;
  }
  if (state.user.role !== 'citizen') {
    toast('Sign in with a citizen account to submit a new report.', true);
    return;
  }
  $('#report-section').scrollIntoView({ behavior:'smooth' });
  $('#report-form input[name="title"]').focus({ preventScroll:true });
}
function buildRouteSvg(plan) {
  if (!state.nodes.length) return '';
  const nodesById = new Map(state.nodes.map((node) => [node.id, node]));
  const routeNodeIds = (plan.routeNodes || []).map((node) => node.id);
  const activeEdges = new Set();
  for (let i = 1; i < routeNodeIds.length; i++) {
    const a = routeNodeIds[i - 1];
    const b = routeNodeIds[i];
    activeEdges.add(a < b ? `${a}|${b}` : `${b}|${a}`);
  }
  const stopNumbersByNode = new Map();
  for (const item of plan.selectedReports || []) {
    const list = stopNumbersByNode.get(item.nodeId) || [];
    list.push(item.stopNumber || list.length + 1);
    stopNumbersByNode.set(item.nodeId, list);
  }
  const edgeLines = state.edges.map((edge) => {
    const a = nodesById.get(edge.source_node_id);
    const b = nodesById.get(edge.target_node_id);
    if (!a || !b) return '';
    const key = edge.source_node_id < edge.target_node_id
      ? `${edge.source_node_id}|${edge.target_node_id}`
      : `${edge.target_node_id}|${edge.source_node_id}`;
    const cls = edge.is_closed ? 'edge-closed' : activeEdges.has(key) ? 'edge-route' : 'edge-open';
    return `<line class="${cls}" x1="${Number(a.map_x)}" y1="${Number(a.map_y)}" x2="${Number(b.map_x)}" y2="${Number(b.map_y)}" />`;
  }).join('');
  const nodeDots = state.nodes.map((node) => {
    const isStart = node.id === plan.startNodeId;
    const stopNums = stopNumbersByNode.get(node.id);
    const cls = isStart ? 'node-start' : stopNums ? 'node-stop' : 'node-plain';
    const label = stopNums ? stopNums.join(',') : isStart ? 'S' : '';
    return `<g>
      <circle class="${cls}" cx="${Number(node.map_x)}" cy="${Number(node.map_y)}" r="${stopNums || isStart ? 13 : 6}" />
      ${label ? `<text class="node-badge-text" x="${Number(node.map_x)}" y="${Number(node.map_y) + 4}" text-anchor="middle">${esc(label)}</text>` : ''}
      <text class="node-label" x="${Number(node.map_x)}" y="${Number(node.map_y) + (stopNums || isStart ? 27 : 18)}" text-anchor="middle">${esc(node.name)}</text>
    </g>`;
  }).join('');
  return `<div class="route-map-wrap">
    <svg class="route-map" viewBox="0 0 800 420" role="img" aria-label="Schematic road network and planned repair route">
      ${edgeLines}
      ${nodeDots}
    </svg>
    <div class="route-legend">
      <span><i class="legend-dot legend-start"></i> Start location (S)</span>
      <span><i class="legend-dot legend-stop"></i> Repair stop (#)</span>
      <span><i class="legend-line legend-route"></i> Planned shortest route</span>
      <span><i class="legend-line legend-closed"></i> Closed road</span>
    </div>
  </div>`;
}
function renderPlan(plan, container = $('#plan-result'), includeExtras = false) {
  const result = container;
  const selected = plan.selectedReports || [];
  const skipped = plan.skippedReports || [];
  const reasonLabels = {
    'unreachable': 'Unreachable',
    'exceeds-budget-and-hours': 'Over budget & hours',
    'exceeds-budget': 'Over budget',
    'exceeds-hours': 'Over hours',
    'lower-priority-tradeoff': 'Priority trade-off'
  };
  const methodLabel = plan.routeMethod === 'held-karp-exact'
    ? 'Held-Karp exact order'
    : 'Nearest-neighbour heuristic';
  const routeChain = (plan.routeNodes || []).map((n) => esc(n.name)).join(' → ');
  const selectedHtml = selected.length ? selected.map((item, idx) =>
    `<div class="plan-item">
      <div class="plan-item-main">
        <span class="stop-pill">${Number(item.stopNumber || idx + 1)}</span>
        <div><strong>${esc(item.title)}</strong><small>${esc(item.locationName || item.nodeId)} · ${esc(item.category)} · Severity ${Number(item.severity || 0)} · Score ${Number(item.priorityScore || 0)}</small></div>
      </div>
      <div class="plan-item-nums"><strong>${money(item.estimatedCost)}</strong><small>${Number(item.estimatedHours || 0)} hrs</small></div>
    </div>`
  ).join('') : '<p class="plan-empty">No open reports fit inside this budget and crew-hour limit.</p>';

  const skippedHtml = skipped.length ? skipped.map((item) =>
    `<div class="plan-item plan-item-skipped">
      <div class="plan-item-main">
        <span class="reason-pill reason-${esc(item.reasonCode)}">${esc(reasonLabels[item.reasonCode] || 'Skipped')}</span>
        <div><strong>${esc(item.title)}</strong><small>${esc(item.locationName || item.nodeId)} · ${esc(item.reason)}</small></div>
      </div>
      <div class="plan-item-nums"><strong>${money(item.estimatedCost)}</strong><small>${Number(item.estimatedHours || 0)} hrs</small></div>
    </div>`
  ).join('') : '<p class="plan-empty">All considered open reports were included in this plan.</p>';

  const omittedNote = Number(plan.candidateReportsOmitted || 0) > 0
    ? `<p class="plan-footnote">${Number(plan.candidateReportsOmitted)} lower-ranked active report(s) were outside the ${Number(plan.candidateLimit || 50)}-report candidate cap.</p>`
    : '';

  result.innerHTML = `<div class="plan-summary-grid">
      <article><span>Budget used</span><strong>${money(plan.totalCost)}</strong><small>${money(plan.budgetRemaining)} left of ${money(plan.budget)}</small></article>
      <article><span>Repair hours</span><strong>${Number(plan.totalHours || 0)} / ${Number(plan.maxCrewHours || 0)} hrs</strong><small>On-site labour only</small></article>
      <article><span>Route distance</span><strong>${Number(plan.totalDistanceKm || 0).toFixed(1)} km</strong><small>${esc(methodLabel)}</small></article>
      <article><span>Urgency score</span><strong>${Number(plan.priorityScore || 0)}</strong><small>${selected.length} selected · ${skipped.length} skipped</small></article>
    </div>
    ${includeExtras ? buildRouteSvg(plan) : ''}
    ${routeChain ? `<p class="route-chain"><strong>Route path:</strong> ${routeChain}</p>` : ''}
    <div class="plan-columns">
      <div><h4>Selected repairs (${selected.length})</h4><div class="plan-items">${selectedHtml}</div></div>
      <div><h4>Skipped repairs (${skipped.length})</h4><div class="plan-items">${skippedHtml}</div></div>
    </div>
    ${omittedNote}
    ${plan.note ? `<p class="plan-footnote">${esc(plan.note)}</p>` : ''}`;
  result.classList.remove('hidden');
}

$('#report-cta').addEventListener('click', focusReportForm);
$('#auth-open').addEventListener('click', () => openAuth('login'));
$('#auth-close').addEventListener('click', closeAuth);
$('#auth-section').addEventListener('click', (event) => { if (event.target.id === 'auth-section') closeAuth(); });
document.querySelectorAll('[data-auth-mode]').forEach((button) =>
  button.addEventListener('click', () => setAuthMode(button.dataset.authMode)));
$('#logout-button').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method:'POST' });
    setUser(null);
    toast('You have signed out.');
  } catch (error) { toast(error.message, true); }
});
$('#auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = Object.fromEntries(new FormData(form).entries());
  const registering = state.authMode === 'register';
  const button = $('#auth-submit');
  button.disabled = true;
  button.textContent = registering ? 'Creating account…' : 'Signing in…';
  try {
    const result = await api(registering ? '/api/auth/register' : '/api/auth/login', {
      method:'POST', body:JSON.stringify(payload)
    });
    setUser(result.user);
    closeAuth();
    form.reset();
    await loadPageData();
    toast('Welcome, ' + result.user.name + '.');
    if (state.returnToReport && result.user.role === 'citizen') {
      state.returnToReport = false;
      $('#report-section').scrollIntoView({ behavior:'smooth' });
      $('#report-form input[name="title"]').focus({ preventScroll:true });
    }
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; setAuthMode(state.authMode); }
});
$('#report-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = Object.fromEntries(new FormData(form).entries());
  payload.severity = Number(payload.severity);
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = 'Submitting…';
  try {
    const result = await api('/api/reports', { method:'POST', body:JSON.stringify(payload) });
    state.lastSubmittedId = result.report._id;
    $('#submitted-reference').textContent = referenceFor(result.report._id);
    $('#submission-success').classList.remove('hidden');
    form.reset();
    await loadPageData();
    toast('Report submitted successfully.');
    $('#submission-success').scrollIntoView({ behavior:'smooth', block:'center' });
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.innerHTML = 'Submit report <span>→</span>'; }
});
$('#track-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try { await trackReport($('#track-reference').value); }
  catch (error) {
    $('#track-result').textContent = error.message;
    $('#track-result').classList.remove('hidden');
  }
  finally { button.disabled = false; }
});
$('#track-new-report').addEventListener('click', async () => {
  if (!state.lastSubmittedId) return;
  $('#track-reference').value = referenceFor(state.lastSubmittedId);
  $('#track').scrollIntoView({ behavior:'smooth' });
  try { await trackReport(state.lastSubmittedId); }
  catch (error) { toast(error.message, true); }
});
$('#report-grid').addEventListener('click', async (event) => {
  const trackButton = event.target.closest('[data-track-id]');
  if (trackButton) {
    const id = trackButton.dataset.trackId;
    $('#track-reference').value = referenceFor(id);
    $('#track').scrollIntoView({ behavior:'smooth' });
    try { await trackReport(id); } catch (error) { toast(error.message, true); }
    return;
  }
  const updateButton = event.target.closest('[data-update-status]');
  if (!updateButton || state.user?.role !== 'admin') return;
  const id = updateButton.dataset.updateStatus;
  const select = document.querySelector('[data-status-id="' + CSS.escape(id) + '"]');
  if (!select) return;
  updateButton.disabled = true;
  try {
    await api('/api/reports/' + encodeURIComponent(id) + '/status', {
      method:'PATCH', body:JSON.stringify({ status:select.value })
    });
    toast('Complaint status updated.');
    await loadPageData();
  } catch (error) { toast(error.message, true); }
  finally { updateButton.disabled = false; }
});
$('#admin-roads').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-toggle-edge]');
  if (!button || state.user?.role !== 'admin') return;
  const edgeId = Number(button.dataset.toggleEdge);
  const isClosed = button.dataset.nextClosed === 'true';
  button.disabled = true;
  try {
    await api('/api/graph/edges/' + encodeURIComponent(edgeId) + '/status', {
      method:'PATCH', body:JSON.stringify({ isClosed })
    });
    toast(isClosed ? 'Road segment closed.' : 'Road segment reopened.');
    await loadPageData();
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
});
document.querySelectorAll('[data-filter]').forEach((button) => button.addEventListener('click', () => {
  state.filter = button.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach((item) =>
    item.classList.toggle('active', item === button));
  loadReports(true).catch((error) => toast(error.message, true));
}));
$('#report-category-filter').addEventListener('change', (event) => {
  state.category = event.target.value;
  loadReports(true).catch((error) => toast(error.message, true));
});
$('#report-search').addEventListener('input', (event) => {
  state.search = event.target.value;
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    loadReports(true).catch((error) => toast(error.message, true));
  }, 250);
});
$('#load-more-button').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try { await loadReports(false); }
  catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
});
$('#refresh-button').addEventListener('click', () => loadPageData());
$('#demo-planner-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = Object.fromEntries(new FormData(form).entries());
  const params = new URLSearchParams({
    budget: String(Number(payload.budget)),
    maxCrewHours: String(Number(payload.maxCrewHours)),
    startNodeId: String(payload.startNodeId || 'depot')
  });
  const button = $('#demo-planner-submit');
  button.disabled = true;
  button.textContent = 'Planning…';
  try {
    const result = await api('/api/planning/demo?' + params.toString());
    renderPlan(result, $('#demo-plan-result'), true);
  } catch (error) {
    toast(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = 'Run demo plan';
  }
});
$('#planner-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.user?.role !== 'admin') return toast('Administrator access required.', true);
  const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
  payload.budget = Number(payload.budget);
  payload.maxCrewHours = Number(payload.maxCrewHours);
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  button.textContent = 'Preparing…';
  try {
    const result = await api('/api/planning/optimize', {
      method:'POST', body:JSON.stringify(payload)
    });
    renderPlan(result, $('#plan-result'), true);
    toast('Repair plan prepared and saved.');
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.textContent = 'Prepare repair plan'; }
});

async function boot() {
  await loadPageData();
  try {
    const result = await api('/api/auth/me');
    setUser(result.user);
  } catch { setUser(null); }
}
boot();
