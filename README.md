# Northpoint referral operations workbench — V3
Interview mock demonstrating intake, evidence reconciliation, clinical priority, insurance qualification, PA and EHR handoff for outpatient stress echocardiography. Epic remains clinical system of record. Five queues, a Workflow Dashboard and an Operational Performance Dashboard. SQLite local file is runtime truth; JSON manifests are pre-extracted source facts, not decisions.
## Run locally (V3 build)
Requirements: Node.js LTS (tested on v26.13.1, npm 11.20.0, macOS 13). No Docker, PostgreSQL, network services or secrets are needed. Fixtures: `data/json/*.json` + `data/pdfs/*.pdf` (10 pairs, as supplied).

```bash
npm install                 # once
npm run db:init             # create var/northpoint.db from db/schema.sql
npm run db:stage            # stage the 10 PDF/JSON pairs (hashes only; nothing is loaded)
npm run dev                 # http://localhost:3000 → Workqueues → Incoming Documents → Process remaining
```

| Command | Purpose |
|---|---|
| `npm run db:reset -- --yes` | **Destructive** demo reset: deletes `var/northpoint.db`, then re-initializes and re-stages. Refuses to run without `--yes` |
| `npm run db:load-all` | Optional headless load of all staged packets (same importer as the UI button) |
| `npm test` | Vitest: rule boundary tests, importer, workflow, Epic scenarios, all ten vs independent expected results |
| `npm run test:e2e` | Playwright browser tests (builds and serves on :3200 with isolated `var/e2e.db`; uses installed Google Chrome, override with `PW_CHANNEL`) |
| `npm run validate` | Patient-level validation table: ten packets loaded into a temp DB and compared to `tests/expected/expected-outcomes.json` |
| `npm run verify:pdf` | Checks the decisive evidence phrases behind the expected outcomes directly against the original PDF text layer |
| `npm run typecheck` | TypeScript check |

**Demo roles:** use the selector in the header (Intake coordinator, Clinical user, Authorization specialist, Operations manager, IT user). Permissions are enforced server-side; the matrix is in `docs/14` (D21, building on D8). Use IT user to see rule results, integration messages and the Integration Hub. This is demo-only, with no production auth.

**Workqueues:** single click previews a referral; double click (or Enter twice) opens it. Column headers sort. Authorization & Readiness lists only authorization work that can be done now.

**Environment overrides:** `NORTHPOINT_DB`, `FIXTURE_JSON_DIR`, `FIXTURE_PDF_DIR`, `EARLY_EHR_POLICY=off`, `EPIC_WORKER=off`, `SIMULATION_DATE=YYYY-MM-DD[THH:MM]` (initial operational clock when a database is created; default 2026-10-01 08:00), `BUSINESS_HOLIDAYS=YYYY-MM-DD,…` (none by default), `HANDLING_IDLE_SECONDS` (default 60), `KPI_BACKLOG_THRESHOLD_DAYS` (default 5). The policy evaluation date stays 2026-10-01.

**Inbound Epic appointments (D19, simulated):** IT user → Integration Hub → "Simulate an appointment message from Epic". A database created before D19 must be reset once: `npm run db:reset -- --yes` (the app shows a setup error until then).

**Operational clock and KPIs (D20):** the header shows the simulated operational time. IT user → Integration Hub → "Operational simulation clock" advances it (forward only; reset restarts it). The referral workspace records active handling time and external work. KPI calculations: `GET /api/kpi?period=2026-10` (Operations manager and IT); definitions and services in `docs/13`. A database created before D20 must be reset once: `npm run db:reset -- --yes`.

**Operational Performance Dashboard (D23):** Operations manager or IT → `/performance` (baselines and targets at `/performance/settings`). A database created before D23 must be reset once: `npm run db:reset -- --yes`, then restart the dev server. Definitions, conventions and a demo script: `docs/15`.

**Further reading:** see `BUILD_LOG.md` for test results, validation and known gaps; `docs/07` for approved decisions D1–D23; `docs/14` for dashboards and roles; `docs/13` for KPI definitions and the Dashboard handoff; `docs/08` for the outbound and inbound mock Epic interface; `docs/12` for the adapter mapping.

## Start Claude Code
Extract this package into an empty repository, add the ten PDF/JSON pairs from the patient preparation chat under data/json/ and data/pdfs/ (V3 build location; data/packets/ was the original placeholder), and open Claude Code there. Prompt: Read CLAUDE.md and all referenced files. Implement the complete V3 contract, verify schema and rule logic against source documents, then build the UI and test all ten cases. Report mismatches rather than invent data.
## Environment
Install Claude Code, Node.js LTS and optionally Git/VS Code. No Docker or PostgreSQL. Claude must create npm scripts: dev, db:init, db:stage, db:reset (explicit destructive confirmation), test, test:e2e. Document exact commands after implementation. Default local browser localhost:3000. Use SQLite foreign_keys=ON on every connection, WAL and busy timeout. Keep DB and synthetic packet files outside public web root; serve PDF by validated ID. No secrets needed for application runtime.
## Package map
CLAUDE.md master contract; docs/01–11 detailed specs; rules/catalog.md authoritative implementation mapping; db/schema.sql SQLite bootstrap; sources/ original source Markdown; data/packets/ placeholder for independently prepared fixtures. This is a specification and schema package, not a finished app.
