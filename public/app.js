const $ = (selector) => document.querySelector(selector);
const state = {
  user: null, nodes: [], reports: [], page: 0, limit: 20, total: 0,
  hasMore: false, filter: 'All', search: '', authMode: 'register',
  returnToReport: false, lastSubmittedId: null
};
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
  if (user?.role === 'admin') $('#admin-summary').textContent =
    'You are signed in as an administrator. You can update complaint statuses and prepare a repair plan.';
  renderReports();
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
}
function renderMetrics(summary) {
  $('#metric-total').textContent = summary.total ?? '—';
  $('#metric-open').textContent = summary.open ?? '—';
  $('#metric-progress').textContent = summary.inProgress ?? '—';
  $('#metric-resolved').textContent = summary.resolved ?? '—';
}
function renderReports() {
  const query = state.search.trim().toLowerCase();
  const shown = state.reports.filter((report) => {
    const matchesSearch = !query || [report.title, report.description, report.category, report.locationName]
      .some((value) => String(value || '').toLowerCase().includes(query));
    return matchesSearch;
  });
  $('#report-count'); // no count element on purpose: the list stays uncluttered.
  $('#load-more-button').classList.toggle('hidden', !state.hasMore || state.filter !== 'All');
  if (!shown.length) {
    $('#report-grid').innerHTML = '<div class="loading-state">No reports found. Try another search or status filter.</div>';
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
  const page = reset ? 1 : state.page + 1;
  const params = new URLSearchParams({ page:String(page), limit:String(state.limit) });
  if (state.filter !== 'All') params.set('status', state.filter);
  const result = await api('/api/reports?' + params.toString());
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
    fillLocationOptions();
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
  $('#report-section').scrollIntoView({ behavior:'smooth' });
  $('#report-form input[name="title"]').focus({ preventScroll:true });
}
function renderPlan(plan) {
  const result = $('#plan-result');
  const selected = plan.selectedReports || [];
  const items = selected.length ? selected.map((item) =>
    `<div class="plan-item"><span>${esc(item.title)} <small>· ${esc(item.locationName || item.nodeId)}</small></span><strong>${money(item.estimatedCost)}</strong></div>`).join('') : '<p>No open reports fit the budget and available hours.</p>';
  result.innerHTML = `<h3>Suggested repair plan</h3>
    <p>Selected ${selected.length} job(s), costing ${money(plan.totalCost)} out of ${money(plan.budget)}. Estimated repair work: ${Number(plan.totalHours || 0)} of ${Number(plan.maxCrewHours || 0)} hours. Route distance: ${Number(plan.totalDistanceKm || 0).toFixed(1)} km.</p>
    <div class="plan-items">${items}</div>`;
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
  // Keep a stable reference: Event.currentTarget becomes null after the handler yields.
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
  // Keep a stable reference: Event.currentTarget becomes null after the handler yields.
  const form = event.currentTarget;
  const payload = Object.fromEntries(new FormData(form).entries());
  const estimates = {
    'Road damage':{ cost:18000, hours:7 },
    'Streetlight':{ cost:8000, hours:3 },
    'Waste':{ cost:4000, hours:2 },
    'Water leak':{ cost:26000, hours:9 },
    'Accessibility':{ cost:14000, hours:6 },
    'Other':{ cost:10000, hours:4 }
  };
  const estimate = estimates[payload.category] || estimates.Other;
  payload.severity = Number(payload.severity);
  payload.estimatedCost = estimate.cost;
  payload.estimatedHours = estimate.hours;
  const button = event.currentTarget.querySelector('button[type="submit"]');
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
document.querySelectorAll('[data-filter]').forEach((button) => button.addEventListener('click', () => {
  state.filter = button.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach((item) =>
    item.classList.toggle('active', item === button));
  loadReports(true).catch((error) => toast(error.message, true));
}));
$('#report-search').addEventListener('input', (event) => {
  state.search = event.target.value;
  renderReports();
});
$('#load-more-button').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try { await loadReports(false); }
  catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
});
$('#refresh-button').addEventListener('click', () => loadPageData());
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
    renderPlan(result);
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
