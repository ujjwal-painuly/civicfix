# CivicFix Interview Guide

Use this as a preparation sheet, not as a script to memorise. Be ready to explain any code claim by opening the corresponding source file and walking through a small example.

## Project overview

Use these as facts to explain in your own words. Do not memorise a script.

- Citizens can register and submit an issue linked to one of the seeded road-graph locations.
- Admins can update report status, close/open road edges and save a repair plan.
- A public read-only endpoint lets reviewers try the planner without an account.
- PostgreSQL stores users, the road graph and planning history. MongoDB stores report documents.
- Dijkstra calculates road distances, two-resource knapsack selects repairs under budget and work-hour limits, and Held–Karp orders up to 12 selected stops.
- Report creation supports idempotent retries. The unique MongoDB index prevents concurrent duplicate inserts for the same user and key.
- The project is a learning prototype with fictional data. It does not model multiple crews, time windows, real traffic, or validated urgency policies.

For an interview, choose one request and trace it through the browser, route, service, database and test. Be ready to show the actual source file for each claim.

## Explain the request flow

1. Browser JavaScript calls the same-origin Express API with credentials included.
2. Login validates user input, compares the password with a bcrypt hash, and sets an expiring signed JWT in an HttpOnly cookie.
3. Middleware verifies the cookie and adds the verified identity to the request. Admin routes additionally check the role.
4. A report submission validates the fields and checks that the selected road-graph node exists in PostgreSQL before writing the report to MongoDB.
5. The planner loads reports and road edges, removes closed edges, computes reachability/distances, selects candidate repairs under the budget, orders the chosen stops and returns the plan to the UI.

## Why use two databases?

- PostgreSQL is a good fit for relational data and integrity constraints: users, crews, nodes, edges and saved planning runs.
- MongoDB supports report documents whose fields can vary over time, including report metadata and timestamps.
- Report content is authoritative in MongoDB; PostgreSQL is checked for the selected graph node and a separate PostgreSQL audit event is written after the report insert. There is no atomic distributed transaction across MongoDB and PostgreSQL; the audit service logs persistence failures but does not roll back the report. A production extension that requires guaranteed audit delivery should add an outbox/reconciliation approach. If the schema and team do not need document flexibility, one relational database could be simpler.

## DSA and complexity

### Dijkstra with a binary heap

- **Why:** road lengths are non-negative and the app needs shortest distances between locations.
- **Representation:** adjacency list.
- **Closed roads:** closed edges are excluded while building the graph.
- **Typical time:** `O((V + E) log V)` with a binary heap.
- **Discuss:** unreachable nodes, stale heap entries, same source/destination and why BFS is not correct for arbitrary weighted road lengths.

### 0/1 knapsack DP

- **Why:** each repair is either selected or not selected, and both budget and one crew's working-hour capacity must be respected.
- **Weights:** repair cost rounded up to ₹1,000 units and estimated on-site repair labour hours rounded up to whole hours. Travel time is not included in this hours constraint.
- **Value:** illustrative urgency score based on severity and bounded age.
- **Time:** `O(nBH)`, where `B` is the capped budget capacity in ₹1,000 units (at most 5,000) and `H` is the configured crew-hour capacity (1–80).
- **Memory:** score rows are rolled, while reconstruction decisions are retained per item/cost/hour state, so worst-case memory is `O(nBH)`.
- **Discuss:** rounding up prevents overspending, and the score weights are policy assumptions that should be calibrated rather than treated as objective truth.

### Held–Karp bitmask DP for route order

- **State:** best open-route cost for a set of visited stops ending at a given stop.
- **Time:** `O(2^k * k^2)`.
- **Memory:** `O(2^k * k)`.
- **Limit:** exact ordering is used for up to 12 stops; larger sets use the API-reported nearest-neighbour heuristic.
- **Discuss:** this is a small-stop route-ordering problem, not a full vehicle-routing problem with multiple crews, capacity, time windows or a required return to the depot.

## Code ownership and request flow

Keep the report route focused on HTTP concerns: validate input, check the selected graph node, call the service, write the audit event after a new insert, and choose the response status. The retry rules and MongoDB duplicate-key handling live in `src/services/reportSubmission.js`.

When walking through the code, follow this path:

1. `public/app.js` creates a key for a new form payload and reuses it for a retry of the same payload.
2. `src/routes/reports.js` validates the header and request fields.
3. `src/services/reportSubmission.js` hashes only the user-submitted report fields, then writes or replays the MongoDB document.
4. `src/db/mongo.js` creates the partial unique index that protects concurrent submissions.
5. `tests/reportSubmission.test.js` covers the service rules; `tests/integration.test.js` exercises concurrent requests against a real MongoDB service.

The browser stores the payload fingerprint and key in tab session storage, not the report text. The key is not a security credential; it is a retry identifier scoped to the signed-in user.

## Idempotent report submission

**Problem:** a browser can time out after the server committed a report but before the response reached the user. A blind retry would otherwise create a duplicate.

**Design:** the client sends an `Idempotency-Key` and reuses it only for retries of the same payload. The backend hashes the validated/normalized report fields and stores the key and hash on the report document. A partial unique MongoDB index on `(createdBy, idempotencyKey)` is the concurrency guarantee.

**Responses:** first insert is `201`; same key + same payload returns the existing report with `200` and `Idempotency-Replayed: true`; same key + different payload returns `409`. The key is scoped to a user and internal key/hash fields are not included in API responses.

**Trade-off:** key reservation and report storage are atomic because they are fields on one MongoDB document. The PostgreSQL audit write remains a separate best-effort operation; this is not exactly-once processing across databases or external side effects.

**Questions to practise**
1. Why is a pre-insert lookup not enough to prevent duplicate requests under concurrency?
2. Why store the idempotency key on the report document instead of in a separate collection?
3. What should happen if a client reuses a key for a different payload?
4. What does the unique index guarantee, and what does it not guarantee?

## Request tracing and debugging

- The API assigns a UUID before body parsing and rate limiting, then returns it in the `X-Request-Id` response header.
- The same request ID is written to structured audit events. A caller can share the ID from a failed response so an operator can find the corresponding log entry without asking for request bodies or credentials.
- Central API parser/server errors and unknown API routes return the ID in the JSON error body as well as the header.
- Unexpected 5xx errors are logged with the request ID, method, path, status and error type. Production logs omit stack traces and never include request bodies, cookies or query strings.
- This is correlation at the HTTP boundary, not distributed tracing. A future version could propagate W3C trace context through database or external-service calls.

## Request validation

Write routes use `src/middleware/requireJsonObject.js` before accessing request fields. It rejects a missing/wrong JSON content type with `415` and rejects a parsed array or non-object value with `400`. This is separate from field-level validation: the shared middleware checks the shape of the request, while each route checks the values it needs.

Questions to practise:
1. Why can directly reading `req.body.someField` return a 500 for a JSON array or null-like body?
2. What is the difference between `400 Bad Request` and `415 Unsupported Media Type` here?
3. Why is authentication/authorization still checked separately from body validation?

## Security decisions

- Passwords are bcrypt hashes; never store or log plaintext passwords.
- The session JWT is in an HttpOnly cookie, not browser localStorage.
- Auth endpoints are rate-limited and cookie settings include SameSite; the login path rejects passwords over bcrypt's 72-byte input limit.
- Sessions expire after 30 minutes; protected requests check current role and `token_version` against PostgreSQL. Logout increments `token_version`, invalidating all active sessions for that account. Citizen registration cannot request an admin role.
- State-changing API requests require a same-origin custom header and reject mismatched Origins.
- Structured auth/report/road/planner audit events are persisted in PostgreSQL, with login failures logged without email/password data.
- CI runs algorithm/property tests and API integration tests against disposable PostgreSQL and MongoDB service containers; that is regression coverage, not a security audit.

## Questions to practise

1. Why did you choose Dijkstra instead of BFS or Floyd–Warshall?
2. How does your graph represent an inaccessible or closed road?
3. Why does knapsack match this budget decision? What is its pseudo-polynomial parameter?
4. Why round cost up instead of to the nearest ₹1,000?
5. What happens if a report's location is disconnected from the depot?
6. Why is Held–Karp limited to 12 stops? What does the fallback lose?
7. What consistency guarantee exists between MongoDB report writes and PostgreSQL audit events, and what would an outbox/reconciliation flow improve?
8. How do you stop a citizen from changing a report to Resolved or closing roads?
9. Which tests compare an algorithm against a slower reference implementation?
10. What would you change before using real city data?
11. How would you trace a malformed request or unexpected 500 from a user report? Explain what the request ID does and what it does not do.

## Do not overclaim

- The demo graph and reports are fictional; the map is schematic.
- The urgency weights are an example policy, not a validated safety metric.
- The planner evaluates at most 100 active reports per request, ranked by severity then age; it exposes considered/omitted counts. Its hour limit covers estimated on-site repair labour only, not travel time. It does not optimise travel cost in repair selection, assign specialty-matched crews, or model shifts/time windows.
- Database-backed API integration tests are present in CI. A production security audit, email-based account recovery, reliable backups, file upload/storage and moderation/privacy controls are still outstanding.
- Add a public demo URL to the repository only after deploying and manually verifying login, reports, admin controls and planner behaviour.
