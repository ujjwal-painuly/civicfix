# CivicFix — Civic Issue Reporting & Repair Planner

![CI](https://github.com/ujjwal-painuly/civicfix/actions/workflows/ci.yml/badge.svg) ![Node.js](https://img.shields.io/badge/Node.js-20%2B-43853D?logo=node.js&logoColor=white) ![Algorithms](https://img.shields.io/badge/Algorithms-Dijkstra%20%7C%20Knapsack%20DP%20%7C%20Held--Karp-blue)

> **Live demo:** [Open CivicFix](https://civicfix-7q99.onrender.com) · [API health check](https://civicfix-7q99.onrender.com/api/health). This is the canonical Render URL for this repository; older Render slugs may refer to a different/suspended service. The free service can cold-start after inactivity, so use the manual smoke-check workflow before a demo. CivicFix uses fictional seeded data and is a portfolio project, not an official city service.

**Quick links:** [Live app](https://civicfix-7q99.onrender.com) · [API health](https://civicfix-7q99.onrender.com/api/health) · [Public planner preview API](https://civicfix-7q99.onrender.com/api/planning/demo?budget=60000&maxCrewHours=40&startNodeId=depot) · [Architecture](docs/ARCHITECTURE.md) · [Interview guide](docs/INTERVIEW_GUIDE.md) · [API reference](#main-api-routes)

CivicFix is a full-stack demo for submitting local infrastructure reports and planning repairs against a small road graph. The planner has to work within a repair budget, estimated crew hours and road closures. The app uses fictional seed data; it is not an official civic service.

> **Scope:** Severity and cost values are example inputs, not validated public-safety scores or government estimates. The planner handles one crew, an open route (no return to depot), and no time windows.

## What it does

- Citizen registration and sign-in, with passwords hashed using bcrypt and an HttpOnly session cookie containing a signed JWT.
- Report roads, streetlights, waste, water leaks and accessibility issues with location, severity, repair cost and work-hour estimates.
- Admin dashboard to update report statuses and mark road segments as open or closed.
- **Graph / Dijkstra:** models the road network as an adjacency list and uses a binary min-heap priority queue to find shortest paths while skipping closed roads.
- **Dynamic programming / 0/1 knapsack:** chooses reachable repair issues with the highest urgency score while respecting both the repair budget and the single crew's available work hours. Costs are rounded up to ₹1,000 units.
- **Route ordering:** up to 12 stops are ordered *exactly* with Held-Karp bitmask DP over Dijkstra shortest-path distances (open route, no return to depot); beyond 12 it falls back to a nearest-neighbour heuristic and says so in the API response (`routeMethod`).
- **Candidate scope:** each plan evaluates at most 100 active reports, ranked by severity and then age to avoid considering only the newest submissions. The API reports how many candidates were considered and omitted.
- **Work-hour scope:** the hour constraint covers estimated on-site repair labour only. Travel time is not deducted; route distance is reported separately.
- PostgreSQL stores users, crews, graph nodes/edges and planning history. MongoDB stores flexible citizen issue reports.
- Responsive HTML/CSS/vanilla JavaScript frontend with server-backed report pagination, same-origin mutation checks, short versioned sessions, structured audit events and algorithm/API integration tests. Report submission persistence is kept in `src/services/reportSubmission.js`; the route handles HTTP validation and status codes while the service handles duplicate-key races and replay rules. Write endpoints also reject non-JSON content types and JSON values that are not objects before route code reads request fields.
- **Request observability:** every response carries an `X-Request-Id`; API 404s and parser/server errors include the same ID in the JSON response, and unexpected server failures are logged with the ID without logging request bodies, cookies or query strings.
- **Retry-safe report creation:** the browser sends an `Idempotency-Key` for each report submission and reuses it after an uncertain network failure. MongoDB enforces one report per user/key; identical retries replay the original report, while a different payload with the same key returns `409 Conflict`. The browser keeps only a SHA-256 fingerprint and key in tab session storage, not the report text, so the same submission can be retried after a page reload.
- **Request-body validation:** write routes return `415` for non-JSON content types and `400` for JSON arrays/non-object bodies instead of failing with a property-access error.

## Key user flows

1. Create a citizen account and sign in.
2. Submit an infrastructure report tied to a seeded map location.
3. Browse reports and filter by status.
4. Any visitor can preview a read-only repair plan; admins can additionally update report statuses, change road closures and save planning runs.
5. Planner returns a budget-fitting repair selection plus a route through reachable locations.

## Try the live demo without an account

1. Open the [CivicFix live app](https://civicfix-7q99.onrender.com) and scroll to **Make the budget count**.
2. Change the repair budget or crew-hour limit and select **Preview repair plan**. The public preview runs the same graph, selection and route-ordering algorithms without creating a database record.
3. Inspect the selected repairs, remaining budget, crew hours, route distance and route order.
4. Create a citizen account only when you want to submit a report. Admin-only report updates, road closures and saved planning history remain protected.

The [sample planner API response](https://civicfix-7q99.onrender.com/api/planning/demo?budget=60000&maxCrewHours=40&startNodeId=depot) is also available for reviewers who prefer to inspect JSON. The hosted Render service uses a free plan and may need a short cold start after inactivity.

## Technology stack

- Frontend: semantic HTML, CSS, browser JavaScript
- Backend: Node.js, Express
- Data: PostgreSQL (SQL) and MongoDB
- Algorithms: Dijkstra with a min-priority queue; 0/1 knapsack DP; Held-Karp bitmask DP
- Tests: Node's built-in test runner
- Local databases: Docker Compose

## Run locally

Prerequisites: Node.js 20+, Docker Desktop with Compose, and a terminal. Start from the extracted project directory.

1. Copy `.env.example` to `.env` and replace `JWT_SECRET` with a random secret at least 32 characters long. For local-only demo you can keep the other example values.

   PowerShell:
   ```powershell
   Copy-Item .env.example .env
   ```

   macOS/Linux:
   ```bash
   cp .env.example .env
   ```

2. Start PostgreSQL and MongoDB:
   ```bash
   docker compose up -d
   ```

3. Install Node dependencies and seed the local schema, graph, crews, admin and fictional report data:
   ```bash
   npm ci
   npm run db:seed
   ```

4. Start the application:
   ```bash
   npm run dev
   ```

5. Open [http://localhost:4000](http://localhost:4000). Frontend and REST API are served from the same origin. The health endpoint is [http://localhost:4000/api/health](http://localhost:4000/api/health).

### Local demo admin account

The `.env.example` uses a convenience account for local evaluation:

- Email: `admin@civicfix.local`
- Password: `CivicFixDemo!2026`

**Local demo only. Do not deploy these credentials.** Change `ADMIN_PASSWORD`, change `JWT_SECRET`, and use managed databases before any public deployment. The seed command updates that local admin account's password from the environment on each run. Ordinary sign-ups get the `citizen` role; public registration cannot assign admin privileges.

## Tests

The fast suite runs without databases. It checks graph and DP algorithms against reference implementations and tests the report-submission service: key validation, stable payload hashes, successful replay, conflicting payloads, per-user key scope, and propagation of database errors. Run it with:

```bash
npm test
```

The integration suite exercises the actual Express API against PostgreSQL and MongoDB: registration, duplicate email handling, login/session identity, pagination, persisted report creation, CSRF checks, role guards, road closures, repair planning and history, plus token-version revocation. It also verifies request-ID propagation for malformed JSON and unknown API routes, and rejects array/non-JSON bodies on write endpoints. It concurrently submits the same report three times and verifies exactly one insert, two replays, and a conflict when the same key is reused with a changed payload. Run it with both databases available and environment variables configured:

```bash
npm run db:seed
npm run test:integration
```

GitHub Actions provisions disposable PostgreSQL 16 and MongoDB 7 service containers on every push and pull request, seeds them, and runs both suites. The integration suite includes a bcrypt 72-byte password-boundary regression case and checks that failed logins are audited. These tests improve regression coverage; they are not a security audit or proof that the hosted service is production-ready.

A separate **Live deployment smoke check** workflow is available via **Actions → Live deployment smoke check → Run workflow**. It waits for the configured live service to wake up, then checks the health endpoint, homepage, road graph and a paginated report response. It is an on-demand check, not an uptime guarantee.

## Retry-safe report submission

`POST /api/reports` accepts an optional `Idempotency-Key` header (8–128 characters; letters, numbers, dot, underscore, colon and hyphen). The browser creates one key for a new form payload and keeps it when the user retries the same payload after a network failure.

- First accepted request: `201 Created`.
- Retry with the same authenticated user, key and normalized payload: `200 OK`, same report ID, and `Idempotency-Replayed: true` response header.
- Same user and key with a different payload: `409 Conflict`.
- Invalid key format: `400 Bad Request`.

MongoDB's partial unique compound index on `(createdBy, idempotencyKey)` is the concurrency boundary. A read-before-write check would still race; the unique index ensures only one concurrent request can insert. Requests without a key remain supported for API compatibility, but clients should send one when retries are possible. Keys are scoped to the authenticated user and are not exposed in report responses.

## Main API routes

| Method | Route | Access | Purpose |
|---|---|---|---|
| `POST` | `/api/auth/register` | Public | Create a citizen account |
| `POST` | `/api/auth/login` | Public | Verify credentials and set session cookie |
| `POST` | `/api/auth/logout` | Public | Clear session cookie |
| `GET` | `/api/auth/me` | Signed in | Current user |
| `GET` | `/api/dashboard/summary` | Public | Summary metrics |
| `GET` | `/api/reports` | Public | Browse issue reports |
| `POST` | `/api/reports` | Signed in | Submit an issue |
| `PATCH` | `/api/reports/:id/status` | Admin | Change an issue status |
| `GET` | `/api/graph` | Public | Road network nodes and edges |
| `PATCH` | `/api/graph/edges/:id/status` | Admin | Open/close road segment |
| `GET` | `/api/crews` | Public | Crew directory |
| `POST` | `/api/planning/optimize` | Admin | Run DP selection and route planning |
| `GET` | `/api/planning/history` | Admin | Recent plans |

## Architecture and deployment

- [Architecture notes](docs/ARCHITECTURE.md) explain component boundaries, request flows, database responsibilities, security boundaries and algorithm trade-offs.
- [Deployment guide](docs/DEPLOYMENT.md) covers Neon PostgreSQL, MongoDB Atlas, Render Blueprint setup, environment variables and verification steps.
- [Interview guide](docs/INTERVIEW_GUIDE.md) summarises the project pitch, request flow, algorithm trade-offs, security decisions and questions to practise.
- GitHub Actions runs `npm ci` and the Node.js test suite on pushes and pull requests. The badge at the top reflects the most recent workflow status.

## Repository structure

```text
civicfix/
├── public/                 # HTML, CSS and browser JavaScript
├── src/
│   ├── db/                 # SQL schema, Mongo/Postgres connections, seeder
│   ├── middleware/         # Session auth, role guards and JSON body checks
│   ├── routes/             # REST endpoints
│   ├── services/           # Report submission, Dijkstra, knapsack DP, route ordering
│   ├── app.js
│   └── server.js
├── tests/                  # Service, algorithm/property and database API integration tests
├── scripts/                # On-demand live deployment smoke check
├── docs/                   # Architecture and deployment guides
├── render.yaml             # Render Blueprint for the Node service
├── docker-compose.yml
├── .env.example
└── README.md
```

## Security and limitations

- Passwords are stored as bcrypt hashes, never plaintext.
- JWT is stored in an HttpOnly, SameSite=Strict cookie with a 30-minute expiry. The server checks the current database role and `token_version` on each authenticated request so a role change or version bump invalidates old tokens. Logout increments `token_version`, revoking copied cookies and all other active sessions for that account. There is no refresh-token flow; users sign in again after expiry.
- State-changing API calls require a same-origin custom header and reject mismatched `Origin` hosts. This is defense in depth for this single-origin app; reassess it if the frontend and API split across origins or authentication changes.
- This remains a learning project, not a security-audited production service. Implemented controls include same-origin mutation checks, rate limiting, short-lived versioned sessions, database-backed role checks, structured PostgreSQL audit events and PostgreSQL/MongoDB API integration tests. Still outstanding before any real civic-data use: independent security review, account recovery/email verification, reliable backups/restore drills, admin provisioning, monitoring, and privacy/moderation/data-retention policies. Review proxy and rate-limit settings for the actual hosting topology.
- Reports are readable publicly in this demo. Never include private personal data in report text. A real deployment should define moderation, privacy and data-retention policies.
- The admin demo password is intentionally convenient for local development only.
- Map coordinates are schematic, not real geospatial coordinates. The project uses a seeded road graph, not a live map provider or real-time traffic feed.
- DP uses an urgency score (`severity * 100 + up to 30 points for age`). This is a demonstrative scoring rule and should be calibrated with real stakeholders before operational use.

## How to explain the DSA in an interview

**Dijkstra:** each graph node is a mapped location and each weighted edge is a road length. A min-priority queue selects the unprocessed location with the lowest known distance; closed roads are omitted from the graph. With a binary heap the usual bound is `O((V + E) log V)`.

**Two-constraint 0/1 knapsack DP:** each unresolved, reachable report is an item with repair-cost weight (rounded up to ₹1,000 units), work-hour weight (rounded up to whole hours), and an illustrative urgency value. Each report can be selected at most once; the selected set respects both the budget capacity `B` (at most 5,000 units) and crew-hour capacity `H` (1–80 hours). Time and reconstruction memory are `O(n * B * H)` in the worst case; the implementation caps candidates and both capacities to keep the demo bounded.

**Held-Karp (route order):** `dp[mask][last]` = shortest distance that visits the set `mask` of stops and ends at `last`. Transitions add one unvisited stop; the answer is the best `dp[full][last]`. Time `O(2^k * k^2)`, memory `O(2^k * k)`, so it is exact but only practical for small `k` (capped at 12 here). Pairwise distances come from `k + 1` Dijkstra runs, not one per pair. Above the cap a nearest-neighbour heuristic is used and reported as such.

**Honest limits:** knapsack picks repairs by urgency only; route distance is reported but not priced into the selection objective; crew specialty matching, multiple crews, shift calendars and time windows are not modelled. The graph is undirected and uses one starting depot. The report itself lives in MongoDB; its audit event is separately persisted in PostgreSQL, so those writes are not a distributed atomic transaction.

## Roadmap / known gaps

- Add crew-specialty matching, multiple-crew assignment, shift calendars/time windows, and travel-cost-aware selection.
- Add account recovery/email verification only after configuring a trusted email provider and one-time token lifecycle; add report images only with managed object storage, strict size/type limits and content validation.
- Improve cross-store operational reliability with a documented audit-delivery/outbox or reconciliation strategy; the current report + PostgreSQL audit writes are not atomic across MongoDB/PostgreSQL.
- Sessions expire after 30 minutes and there is no refresh-token flow. Report listing is bounded page-based pagination (default 20, max 50 per response); very deep pages may become slower as the dataset grows.

## Resume bullet (use only after you run and validate it yourself)

**CivicFix — Civic Issue Reporting & Repair Planner** | Node.js, Express, PostgreSQL, MongoDB, HTML, CSS, JavaScript

- Built a civic-issue reporting app with citizen/admin role checks, MongoDB report persistence, PostgreSQL graph/planning data, and paginated report browsing.
- Implemented Dijkstra shortest paths, 2-constraint 0/1 knapsack selection (repair budget + crew hours), and Held–Karp route ordering for small repair sets.
- Added unit/property tests plus GitHub Actions integration tests against real PostgreSQL and MongoDB service containers.

---

## Maintainer

**Ujjwal Painuly** · [GitHub](https://github.com/ujjwal-painuly) · [LinkedIn](https://www.linkedin.com/in/code-with-ujjwal-83828a352/) · [YouTube — Code With Ujjwal](https://www.youtube.com/@Ujjwalpainuly09)
