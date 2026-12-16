# CivicFix Architecture

## Problem statement

Civic teams receive more issue reports than they can repair immediately. They need a way to triage reports, understand which locations are reachable on the road network, and choose a repair set that fits a fixed budget.

CivicFix is an educational decision-support prototype with fictional seeded data. It is not a municipal service and its urgency weights are illustrative, not validated public-safety policy.

## High-level architecture

```mermaid
flowchart TD
  Browser[Browser: HTML / CSS / JavaScript] -->|same-origin HTTP + HttpOnly cookie| Express[Node.js + Express API]
  Express --> Auth[Auth middleware: JWT verify + role checks]
  Express --> Reports[Reports routes]
  Express --> Audit[Structured audit service]
  Express --> Graph[Road graph routes]
  Express --> Planner[Repair planner]
  Auth --> PG[(PostgreSQL)]
  Reports --> Mongo[(MongoDB)]
  Reports --> PG
  Audit --> PG
  Graph --> PG
  Planner --> PG
  Planner --> Mongo
```

## Responsibility by component

| Component | Responsibility |
|---|---|
| `public/` | Responsive UI, report board, SVG road-network view and browser API client |
| `src/routes/auth.js` | Registration, login, logout and current-user endpoint |
| `src/middleware/auth.js` | Optional identity, required login and admin role guard |
| `src/middleware/requireJsonObject.js` | Reject non-JSON and non-object bodies before write routes access fields |
| `src/routes/reports.js` | Public report list, signed-in report submission and admin status updates |
| `src/services/reportSubmission.js` | Idempotency-key validation, payload hashing, MongoDB duplicate-key replay/conflict handling and response sanitisation |
| `src/routes/graph.js` | Fetch road graph and admin road-closure changes |
| `src/routes/planning.js` | Budget-based repair selection and route planning API |
| `src/services/graph.js` | Adjacency-list graph, min-priority queue and Dijkstra |
| `src/services/optimizer.js` | Urgency score and 0/1 knapsack DP |
| `src/services/routePlanner.js` | Exact Held–Karp stop ordering up to 12 stops; nearest-neighbour fallback above the cap |
| `src/db/schema.sql` | Relational schema for users, crews, nodes, edges and planning history |
| `src/db/mongo.js` | MongoDB connection and indexes for reports |
| `src/db/postgres.js` | PostgreSQL connection pool |

## Data ownership

- **PostgreSQL:** users and password hashes, crews, graph nodes/edges, saved planning history, and structured audit events.
- **MongoDB:** variable-shaped civic issue reports and their status/history fields.
- **Browser:** transient UI state. Session identity is held in an HttpOnly cookie, not localStorage.

## Request flows

### Registration / login

1. Browser sends email and password to `POST /api/auth/register` or `POST /api/auth/login`.
2. Server validates input and verifies/stores the password using bcrypt.
3. Server signs an expiring JWT and sends it in a `HttpOnly; SameSite=Strict` cookie (Secure in production).
4. Protected routes verify the cookie and require authentication or the admin role.
5. Logout clears the cookie.

### Issue submission

1. Signed-in citizen submits title, description, category, location node, severity and estimated cost/time. The browser sends an `Idempotency-Key` for that form payload.
2. The route validates the fields and confirms the location node exists in PostgreSQL.
3. `reportSubmission.js` hashes the normalized user-supplied fields and attempts the MongoDB insert. A partial unique index on `(createdBy, idempotencyKey)` is the concurrency guard.
4. A first insert returns `201`. A concurrent or later retry with the same key and payload returns the original report with `200`; a different payload under the same key returns `409`.
5. A report-create audit event is written only after the first insert, not for replays. The audit row is in PostgreSQL and does not contain report text, email, or password fields.
6. The UI refreshes the issue board from the API. The browser keeps the key and a SHA-256 fingerprint in tab session storage, not the report text, so it can reuse the key after a reload.

The report insert and PostgreSQL audit insert are not a distributed transaction. Audit persistence failures are logged and do not undo the already-committed report. A production service needing guaranteed audit delivery should add an outbox/reconciliation design rather than claim cross-store atomicity. For retriable browser submissions, the report document can also carry a user-scoped idempotency key and payload hash; the MongoDB unique index makes the document insert and key reservation atomic.

### Repair planning

1. Planner loads road-network data and at most 100 active reports. Candidates are ordered by severity descending, then oldest first, matching the severity-plus-bounded-age score ordering; the API reports both the evaluated and omitted counts.
2. Dijkstra computes shortest paths while excluding closed roads.
3. Unreachable reports are excluded from the evaluated candidate set.
4. Two-constraint 0/1 knapsack selects a subset whose rounded-up repair costs and estimated on-site labour hours stay under the configured limits.
5. Held–Karp bitmask DP orders up to 12 selected stops exactly using shortest-path distances. Larger stop sets use a reported nearest-neighbour heuristic.
6. The API returns selected repairs, costs, scores, route legs, candidate counts and the route method. Travel time is not part of the repair-hour constraint; distance is reported separately.

## Algorithm trade-offs

- **Dijkstra:** with a binary heap, typically `O((V + E) log V)`; appropriate because all road lengths are non-negative.
- **Two-constraint 0/1 knapsack:** `O(nBH)` time, where `B` is the budget in ₹1,000 units (capped at 5,000) and `H` is crew-hour capacity (1–80). Reconstruction decisions also use `O(nBH)` memory. Repair costs are rounded up to avoid exceeding the budget.
- **Held–Karp:** `O(2^k k^2)` time and `O(2^k k)` memory. It is exact for small `k), so the app caps exact ordering at 12 stops and discloses the heuristic fallback.
- **Current simplifications:** urgency is based on severity plus a bounded age bonus. Only the 100 highest-ranked active candidates are evaluated per run. The DP constrains estimated repair cost and one crew's estimated on-site repair labour hours; travel time is not deducted from that hour budget. It does not optimise travel cost in the repair-selection objective or enforce crew-specialty constraints, multiple-crew schedules or time windows.

## Retry-safe report creation

1. The browser creates an opaque `Idempotency-Key` for a new report payload. It retains that key if the request fails ambiguously and the user retries without changing the form values.
2. The API validates and normalizes the report fields, then hashes the normalized payload with SHA-256. The key is scoped to the authenticated user's ID.
3. MongoDB stores the key and payload hash on the report. A partial unique compound index on `(createdBy, idempotencyKey)` is the atomic concurrency guard; no read-before-write check is relied on for uniqueness.
4. The first insert returns `201 Created`. A duplicate-key race loads the existing report: matching hash returns the same report with `200 OK` and `Idempotency-Replayed: true`; a different hash returns `409 Conflict`.
5. The internal key and hash are omitted from report responses. Requests without a key remain supported for backwards compatibility, but are not protected from client retries.

The idempotency record and report live in the same MongoDB document, so the report insert and key reservation are atomic within MongoDB. The separate PostgreSQL audit write is still best-effort and is not part of a distributed transaction. This design prevents duplicate report documents; it does not claim exactly-once delivery to external systems.

## API request-body contract

Write routes that expect fields use `requireJsonObject` after authentication/authorization and before reading `req.body`. It returns `415 Unsupported Media Type` when the request is not `application/json`, and `400 Bad Request` when the parsed value is an array or is otherwise not a JSON object. This prevents malformed client input from turning into an unhandled property-access error and an accidental 500 response. The auth, report, road-closure and saved-planning write routes use the same middleware.

## Request tracing and operational diagnostics

- A UUID request ID is generated before JSON parsing, rate limiting and route execution, then returned on every response as `X-Request-Id`. This makes even malformed JSON and rate-limited requests traceable.
- The same ID is attached to structured audit events. API not-found responses and errors handled by the central error middleware include the ID in their JSON body so a user can share it when reporting a failure. The browser also shows the reference ID for server errors, so the user can pass it to the maintainer.
- Unexpected server errors are logged as structured JSON with the request ID, method, path, status and error type. Production logs omit stack traces; request bodies, cookies and query strings are never copied into the diagnostic log.
- This is request correlation, not distributed tracing: it does not yet propagate trace context to MongoDB/PostgreSQL drivers or external services.

## Security boundaries

- Passwords are stored as bcrypt hashes, not plaintext.
- Signed session JWT is in an HttpOnly cookie, inaccessible to ordinary browser JavaScript.
- Authentication routes are rate limited and Helmet adds security headers; bcrypt inputs are bounded to avoid accepting passwords through bcrypt's 72-byte truncation behaviour.
- Sessions expire after 30 minutes. Each authenticated request reloads the user's current role and token version from PostgreSQL, enabling immediate revocation after role/version changes. Logout increments the account's token version, invalidating copied cookies and all other active sessions for that account.
- State-changing requests require a same-origin custom header and reject mismatched Origin hosts. Structured audit events are written to PostgreSQL; persistence failures are logged but do not roll back business data.
- Regular sign-up can only create a citizen account; admin-only endpoints have a separate role guard.
- Environment secrets must never be committed. Production must use fresh values for `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`, plus least-privilege database credentials.
- This project is a learning prototype, not security-audited production software. Account recovery/email verification, independent review, moderation/privacy policy, backups/restore drills and monitoring remain outstanding before real public use.

## Verification

The Node test runner includes focused service tests for report submission and algorithm/property tests that compare Dijkstra, knapsack and route ordering against reference implementations, plus an API integration suite that starts Express against disposable PostgreSQL and MongoDB databases. The integration suite also checks request-ID headers and verifies that malformed JSON and unknown API routes return traceable error responses. It checks that write routes reject array bodies and requests without a JSON content type. Integration coverage includes auth/session rules, overlong-password rejection, audit persistence, pagination, report persistence, role guards, road changes and planning/history. GitHub Actions runs both suites with PostgreSQL 16 and MongoDB 7 service containers.

Run with both databases and test environment variables configured:

```bash
npm ci
npm run db:seed
npm test
npm run test:integration
```

An on-demand live smoke workflow separately checks the deployed HTTP endpoints. Passing CI is not equivalent to verifying the public Render URL or completing a security audit.
