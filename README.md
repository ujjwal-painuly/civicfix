# CivicFix — Civic Issue Reporting & Repair Planner

![CI](https://github.com/ujjwal-painuly/civicfix/actions/workflows/ci.yml/badge.svg) ![Node.js](https://img.shields.io/badge/Node.js-20.19%2B-43853D?logo=node.js&logoColor=white) ![Algorithms](https://img.shields.io/badge/Algorithms-Dijkstra%20%7C%20Knapsack%20DP%20%7C%20Held--Karp-blue)

> **Live demo:** [Open CivicFix](https://civicfix-7q99.onrender.com) · [API health check](https://civicfix-7q99.onrender.com/api/health). This is the canonical Render URL for this repository; older Render slugs may refer to a different/suspended service. The free service can cold-start after inactivity, so use the manual smoke-check workflow before a demo. CivicFix uses fictional seeded data and is a portfolio project, not an official city service.

**Quick links:** [Live app](https://civicfix-7q99.onrender.com) · [API health](https://civicfix-7q99.onrender.com/api/health) · [Public planner preview API](https://civicfix-7q99.onrender.com/api/planning/demo?budget=60000&maxCrewHours=40&startNodeId=depot) · [Architecture](docs/ARCHITECTURE.md) · [Interview guide](docs/INTERVIEW_GUIDE.md) · [API reference](#main-api-routes)

CivicFix is a portfolio-grade full-stack application for reporting local infrastructure issues and planning repair work with limited budget. It is designed around a practical operations problem: *given a set of community-reported issues, a repair budget and some closed roads, which issues should the team prioritise, and how can the team reach those sites?*

> **Demo / scope:** This is a locally runnable portfolio project with seeded fictional demo data. It is not an official city service. Cost estimates and severity scores are example inputs, not government quotes or a validated public-safety scoring system. The planner is a decision aid on a small seeded graph, not a full vehicle-routing solver (single crew, no time windows).

## What it does

- Citizen registration and sign-in, with passwords hashed using bcrypt and an HttpOnly session cookie containing a signed JWT.
- Report roads, streetlights, waste, water leaks and accessibility issues with location and severity; illustrative repair cost and work-hour estimates are assigned server-side from the issue category so clients cannot spoof planner inputs.
- Admin dashboard to update report statuses, close or reopen road segments, and save repair plans.
- **Public demo planner (no login required):** right on the homepage, try different budgets, crew hours and start locations to see selected repairs in visit order, skipped repairs with clear reasons (unreachable, over budget/hours, or lower-priority trade-off), and a schematic SVG shortest-path route map.
- **Graph / Dijkstra:** models the road network as an adjacency list and uses a binary min-heap priority queue to find shortest paths while skipping closed roads.
- **Dynamic programming / 0/1 knapsack:** chooses reachable repair issues with the highest urgency score while respecting both the repair budget and the single crew's available work hours. Costs are rounded up to ₹1,000 units.
- **Route ordering:** up to 12 stops are ordered *exactly* with Held-Karp bitmask DP over Dijkstra shortest-path distances (open route, no return to depot); beyond 12 it falls back to a nearest-neighbour heuristic and says so in the API response (`routeMethod`).
- **Candidate & demo scope:** admin plans evaluate up to 100 active reports (`₹5,000,000` / `80 hrs`). The unauthenticated `/api/planning/demo` endpoint is rate-limited (`20 req/min` per IP) and capped tighter (`₹200,000` / `48 hrs` / `50` candidates) to keep DP memory and CPU bounded on free hosting. Both report considered and omitted counts.
- **Work-hour scope:** the hour constraint covers estimated on-site repair labour only. Travel time is not deducted; route distance is reported separately.
- PostgreSQL stores users, crews, graph nodes/edges, planning history and audit logs. MongoDB stores flexible citizen issue reports.
- Responsive HTML/CSS/vanilla JavaScript frontend with server-backed report search, status/category filtering and pagination, same-origin mutation checks, short versioned sessions, structured audit events and algorithm/route unit/property/integration tests.

## Key user flows

1. Browse recent complaints without signing in, filtering by status or category and searching across the whole database with pagination.
2. Open **Try demo planner** on the homepage without signing in to preview selected/skipped repairs, reasons and the shortest road route.
3. Create a citizen account only when you are ready to submit a report.
4. Submit a short complaint using a category, nearby landmark, urgency and description. The server automatically assigns illustrative repair cost and hour estimates based on category.
5. Keep the full complaint reference shown after submission and use **Track a report** to view its latest status.
6. Administrators use a separate workspace to update complaint statuses, close/reopen road segments and save repair plans.

## Try the live demo

1. Open the [CivicFix live app](https://civicfix-7q99.onrender.com).
2. Try the **Demo planner** on the homepage to test budget, crew hours and start location changes without logging in.
3. Browse the recent sample complaints, filter by status/category, and search across all reports.
4. Select **Report a problem** to create a citizen account, then submit a complaint using one of the sample landmarks.
5. Copy the full complaint reference and use **Track a report** to check its status.
6. Administrator access is configured separately; the admin workspace contains status management, road-closure toggles and saved repair planning.

The [sample planner API response](https://civicfix-7q99.onrender.com/api/planning/demo?budget=60000&maxCrewHours=40&startNodeId=depot) is also available for reviewers who prefer to inspect JSON. The hosted Render service uses a free plan and may need a short cold start after inactivity.

## Technology stack

- Frontend: semantic HTML, CSS, browser JavaScript (with schematic SVG route view)
- Backend: Node.js, Express
- Data: PostgreSQL (SQL) and MongoDB (`mongodb` 7.10.x)
- Algorithms: Dijkstra with a min-priority queue; 0/1 knapsack DP; Held-Karp bitmask DP
- Tests: Node's built-in test runner
- Local databases: Docker Compose

## Run locally

Prerequisites: Node.js 20.19+, Docker Desktop with Compose, and a terminal. Start from the extracted or cloned project directory.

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
   npm install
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

**Local demo only. Do not deploy these credentials.** Change `ADMIN_PASSWORD`, change `JWT_SECRET`, and use managed databases before any public deployment. The seed command compares the configured password against the stored hash and only updates `password_hash` (and increments `token_version`, revoking old admin sessions) when the password actually changes. Ordinary sign-ups get the `citizen` role; public registration cannot assign admin privileges.

## Tests

The fast algorithm suite runs without databases and includes randomized property checks: Dijkstra vs Floyd–Warshall, knapsack DP vs brute-force subsets, and Held–Karp vs brute-force permutations. Run it with:

```bash
npm test
```

The integration suite exercises the actual Express API against PostgreSQL and MongoDB: registration, duplicate email handling, login/session identity, pagination, persisted report creation, CSRF checks, role guards, road closures, repair planning and history, plus token-version revocation. Because `tests/integration.test.js` does not load `.env` before checking its skip condition, it skips unless `RUN_DB_INTEGRATION=1`, `DATABASE_URL`, `MONGO_URI`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` are set in your shell environment (with `JWT_SECRET` also available via `.env` or the shell):

```bash
npm run db:seed
RUN_DB_INTEGRATION=1 npm run test:integration
```

PowerShell:
```powershell
npm run db:seed
$env:RUN_DB_INTEGRATION = '1'
npm run test:integration
```

GitHub Actions provisions disposable PostgreSQL 16 and MongoDB 7 service containers on every push and pull request, seeds them, and runs both suites. The integration suite includes a bcrypt 72-byte password-boundary regression case and checks that failed logins are audited. These tests improve regression coverage; they are not a security audit or proof that the hosted service is production-ready.

A separate **Live deployment smoke check** workflow is available via **Actions → Live deployment smoke check → Run workflow**. It waits for the configured live service to wake up, then checks the health endpoint, homepage, road graph and a paginated report response. It is an on-demand check, not an uptime guarantee.

## Main API routes

| Method | Route | Access | Purpose |
|---|---|---|---|
| `POST` | `/api/auth/register` | Public | Create a citizen account |
| `POST` | `/api/auth/login` | Public | Verify credentials and set session cookie |
| `POST` | `/api/auth/logout` | Public | Clear session cookie |
| `GET` | `/api/auth/me` | Signed in | Current user |
| `GET` | `/api/dashboard/summary` | Public | Summary metrics |
| `GET` | `/api/reports` | Public | Search/filter/paginate reports (`status`, `category`, `q`, `page`, `limit`) |
| `GET` | `/api/reports/:id` | Public | Track a single report by reference ID |
| `POST` | `/api/reports` | Signed in | Submit an issue (cost/hours assigned server-side by category) |
| `PATCH` | `/api/reports/:id/status` | Admin | Change an issue status |
| `GET` | `/api/graph` | Public | Road network nodes and edges |
| `PATCH` | `/api/graph/edges/:id/status` | Admin | Open/close road segment |
| `GET` | `/api/crews` | Public | Crew directory |
| `GET` | `/api/planning/demo` | Public | Rate-limited read-only preview (`budget` ≤ ₹200k, `maxCrewHours` ≤ 48, 50 candidates) |
| `POST` | `/api/planning/optimize` | Admin | Run DP selection, skipped-report analysis, route ordering and save history |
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
│   ├── middleware/         # Session auth and role guards
│   ├── routes/             # REST endpoints
│   ├── services/           # Dijkstra, knapsack DP, route ordering
│   ├── app.js
│   ├── config.js           # Environment variable loading and validation
│   └── server.js
├── tests/                  # Unit/property and database API integration tests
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
