# TenderIQ — Project Documentation

> One-file reference for the TenderIQ project: what it is, how it is built, how it runs locally and in production, and everything that was built or changed along the way.
>
> **No secrets in this file.** Passwords, API keys, the database connection string and the JWT secret live only in `.env` files (git-ignored) and in the Vercel / Render dashboards. This document lists setting *names* only.

---

## Table of contents

1. [What TenderIQ is](#1-what-tenderiq-is)
2. [Live system at a glance](#2-live-system-at-a-glance)
3. [Architecture](#3-architecture)
4. [Repository structure](#4-repository-structure)
5. [Tech stack](#5-tech-stack)
6. [Backend (API)](#6-backend-api)
7. [Database](#7-database)
8. [Tender data: GeM scraping and live sync](#8-tender-data-gem-scraping-and-live-sync)
9. [Categories and priority tenders](#9-categories-and-priority-tenders)
10. [Frontend (web app)](#10-frontend-web-app)
11. [Features by page](#11-features-by-page)
12. [Alerts and notifications](#12-alerts-and-notifications)
13. [Tender documents (Documents tab)](#13-tender-documents-documents-tab)
14. [Authentication and roles](#14-authentication-and-roles)
15. [Configuration (environment variables)](#15-configuration-environment-variables)
16. [Running locally](#16-running-locally)
17. [Deployment (free tier)](#17-deployment-free-tier)
18. [Admin scripts](#18-admin-scripts)
19. [Security](#19-security)
20. [Operations and troubleshooting](#20-operations-and-troubleshooting)
21. [Project history — what was done, step by step](#21-project-history--what-was-done-step-by-step)
22. [Roadmap / pending work](#22-roadmap--pending-work)

---

## 1. What TenderIQ is

TenderIQ is a **tender intelligence web app for Indian government tenders**, built for a bid team whose core business is **dredging, marine construction and pipelines**.

It:

- **Collects tenders automatically** from government portals — mainly **GeM** (Government e-Marketplace, all-India bids), plus CPPP / eTenders, IREPS and individual port trust sites.
- **Shows Europe's, the UK's and World Bank (worldwide) tenders live** — from **TED** (the EU's official tender journal), **Find a Tender** (the UK government's tender service) and the **World Bank** procurement notices — in the same Tenders tab, chosen through the Region filter, **never stored in the database**. French / Spanish / Portuguese notices are matched to the English categories (and translated when an OpenAI key with credit is set).
- **Keeps only relevant tenders**, sorting each one into the team's **45 categories / sectors** (Port, Jetty, Dredging, Reclamation, Tunnelling, HDD, Pipeline, Railway, Electrical, …).
- **Smart search** — the header search understands the company's keyword list ("Shore/coastal protection", "HDD / horizontal directional drilling" …), synonyms, abbreviations and plurals (see §9).
- **Shows dredging / marine / pipeline / shipping tenders first**.
- **Stays live** — new GeM bids appear in the app within about 5 minutes, and open pages refresh by themselves.
- Lets the team **shortlist**, comment, tag, assign and track tenders, see **upcoming deadlines**, read the **required documents and bid terms** parsed from the GeM bid PDF, get **alerts**, and generate **AI tender notes**.

---

## 2. Live system at a glance

| Part | Where | Hosting |
|---|---|---|
| Web app (frontend) | https://tenderiq-theta.vercel.app | Vercel (Hobby, free) |
| API (backend) | https://tenderiq-api-emx0.onrender.com (health: `/health`) | Render (Free web service, Singapore) |
| GeM relay | https://tenderiq-theta.vercel.app/api/gem-proxy (key-protected) | Vercel serverless function, **Mumbai (bom1)** |
| Database | TiDB Cloud Starter (MySQL-compatible, TLS) | TiDB Cloud (free) |
| Europe tenders | TED search API (`api.ted.europa.eu`), read live — no key, nothing stored | EU Publications Office (free) |
| UK tenders | Find a Tender OCDS API (`find-tender.service.gov.uk/api/1.0`), working copy in server memory — no key, nothing stored | UK Government (free) |
| Worldwide tenders | World Bank procurement notices API (`search.worldbank.org/api/v2/procnotices`), working copy in server memory — no key, nothing stored | World Bank (free) |
| Translation (optional) | OpenAI (`OPENAI_API_KEY`, model `gpt-4o-mini`) — English titles / notice texts, cached in memory | Needs credit on the OpenAI account |
| Source code | https://github.com/aniket7334/TenderIQ (branch `main`) | GitHub |

Pushing to `main` redeploys **both** Vercel (frontend) and Render (backend) automatically.

---

## 3. Architecture

```
                    ┌────────────────────────────────────────────┐
  Browser  ───────► │  Vercel: React app (static, Vite build)    │
                    └───────────────┬────────────────────────────┘
                                    │ HTTPS  /api/v1/*  (JWT in header)
                                    ▼
                    ┌────────────────────────────────────────────┐
                    │  Render: Node.js / Express API             │
                    │   • REST routes   • node-cron scheduler    │
                    │   • GeM sync every 5 min                   │
                    │   • keep-awake self ping (10 min)          │
                    └──────┬──────────────────────┬──────────────┘
                           │ MySQL over TLS       │ GeM requests (listings, CSRF
                           ▼                      │ session, bid PDFs)
                ┌──────────────────────┐          ▼
                │ TiDB Cloud (MySQL)   │   ┌────────────────────────────────┐
                │  tenders, tags, users│   │ Vercel function (Mumbai, bom1) │
                │  alerts, runs, …     │   │ /api/gem-proxy  (needs key)    │
                └──────────────────────┘   └───────────────┬────────────────┘
                                                           ▼
                                               bidplus.gem.gov.in (GeM)
```

**World Bank:** when the Region filter is *World Bank* or *World Bank: <country>*, the API answers from an in-memory working copy of the currently open World Bank notices (loaded at start, refreshed every 30 minutes).

**Middle East:** Region *Middle East* or *Middle East: <country>* (Saudi Arabia, Kuwait, Qatar, Bahrain) → an in-memory copy of the open tenders of four government portals (`sources/middleeast.js`, reloaded about every hour) — not the database.

**UK (Find a Tender):** when the Region filter is *United Kingdom* or England / Scotland / Wales / Northern Ireland, the API answers from an in-memory working copy of the UK's open tenders (loaded at start, refreshed every 30 minutes) — not the database.

**Europe (TED):** when the Region filter is *Europe* or a European country, the API asks TED live instead of the database and maps the answer to the normal tender shape — nothing is written to the database; answers are kept in server memory for 10 minutes only.

**One address for site and API:** the browser calls the API on the website's own address — `https://tenderiq-theta.vercel.app/api/v1/...`. Vercel forwards `/api/v1/*` to Render (`vercel.json` rewrite), and Vite does the same locally (`vite.config.js` proxy). That keeps the HttpOnly login cookies first-party in every browser (Safari / Firefox block cookies between different sites).

**Why the relay?** GeM **refuses connections from Render's Singapore servers** (`ECONNREFUSED`) but accepts connections from India. A small Vercel function running in **Mumbai** forwards Render's GeM requests. Locally (in India) the backend calls GeM directly.

---

## 4. Repository structure

```
D:\tenderiq-main\                      ← git repository root
├── PROJECT_DOCUMENTATION.md           ← this file
├── DEPLOY.md                          ← step-by-step free deployment guide
├── render.yaml                        ← Render blueprint (backend service + env var names)
├── .gitignore                         ← keeps .env files, keys, zips, backups out of git
└── tenderiq-main\
    ├── backend-js\                    ← Node.js / Express API  (the backend in use)
    │   ├── index.js                   ← server entry point (the one `npm start` runs)
    │   ├── migrate.js                 ← creates tables / columns / indexes
    │   ├── prisma\seed.js             ← demo users + tender sources (local)
    │   ├── scripts\                   ← admin & data scripts (see §18)
    │   └── src\
    │       ├── config.js, db.js       ← settings, MySQL pool (TLS for TiDB)
    │       ├── routes\                ← REST endpoints (see §6)
    │       ├── services\              ← business logic (tenders, alerts, categories, priority, documents…)
    │       ├── workers\               ← scheduler + scrape / alert / extraction jobs
    │       ├── scrapers\              ← portal adapters (GeM, CPPP, eTenders, IREPS, generic), gemHttp relay client
    │       ├── sources\              ← live regions, never stored: index.js (registry), ted.js (Europe), fts.js (UK), worldbank.js (worldwide), translate.js (glossary + OpenAI translation)
    │       ├── extraction\            ← text extraction + LLM providers (OpenAI / Claude / Ollama)
    │       ├── tenderNotes\           ← AI tender-note generation from templates
    │       ├── notifications\         ← in-app + email senders
    │       └── middleware\            ← JWT auth, role checks, error handler
    ├── frontend-react\                ← React (Vite, JSX) web app  (the frontend in use)
    │   ├── api\                       ← Vercel serverless functions: gem-proxy.js, gem-check.js
    │   ├── public\                    ← favicon, design / dashboard sample pages
    │   ├── src\
    │   │   ├── App.jsx, main.jsx      ← routes
    │   │   ├── pages\                 ← dashboard, tenders, tender-detail, shortlisted, alerts, settings, admin/*
    │   │   ├── components\            ← layout (sidebar/header), ui kit, documents panel, how-to-apply, live status
    │   │   ├── hooks\                 ← useAuth, useAlertNotifications, useLiveTenders
    │   │   └── lib\                   ← api client, utils, countries list
    │   ├── tailwind.config.js         ← classic navy / warm grey palette
    │   └── vercel.json                ← SPA rewrites, caching, functions region bom1
    ├── docs\                          ← original PRD.md and ARCHITECTURE.md
    ├── frontend\                      ← older Next.js frontend (not used)
    └── tenderintro\                   ← intro / marketing material (not used by the app)
```

Folders such as `frontend-react-backup-*` and `ci-test` at the repo root are local leftovers and are not part of the app.

---

## 5. Tech stack

**Backend** — Node.js 22 (22.12 or newer — required by openai 7 and puppeteer-core 25), Express 4, mysql2 (promise pool), node-cron, axios, cheerio (HTML parsing), pdf-parse (GeM bid PDFs), bcryptjs + jsonwebtoken (auth), multer 2 (uploads), docx / exceljs / mammoth (exports & templates), openai / @anthropic-ai/sdk (AI notes), nodemailer, puppeteer-core (optional browser fallback), zod.

**Frontend** — React 18 (JSX), Vite 5, React Router 6, Tailwind CSS 3 (+ forms plugin), zustand (auth store), axios, recharts (charts), lucide-react (icons), react-hot-toast, date-fns, clsx.

**Infrastructure** — Vercel (frontend + Mumbai relay function), Render (API), TiDB Cloud Starter (database), GitHub (source). Local development uses XAMPP MySQL.

---

## 6. Backend (API)

Base path: **`/api/v1`**. All routes except auth and `/health` need a `Authorization: Bearer <token>` header.

### Health
| Method | Path | Notes |
|---|---|---|
| GET | `/health` | **Public, status only:** `{ status, database, sources: { gem, ted, uk, worldbank } }` with ok / syncing / loading / error — no counts, timings or error texts |
| GET | `/api/v1/admin/system-health` | **Admin only:** full details — `gem_sync` (running, last run, last success, new tenders, listings read, last error) `ted_live` (Europe: open tenders from TED, last TED error — checks Render can reach TED), `uk_live` (UK snapshot: ready/loading, open tenders, last sync), `worldbank_live` (open notices, non-English, translated) and `translation` (OpenAI on/paused, last error) |

### Auth — `/auth`
`POST /register` (creates a **pending** account — no sign-in; `{ pending, message }`), `POST /login` (sets the `tiq_access` / `tiq_refresh` HttpOnly cookies; body = user only), `POST /refresh` (new access cookie from the refresh cookie), `POST /logout` (ends the session on the server, clears cookies), `GET /me`, `POST /oauth/:provider`

### Tenders — `/tenders`
| Method | Path | Purpose |
|---|---|---|
| GET | `/` | List with filters (`search`, `internal_status`, `source_id`, `category`, `country`, `min_value`, `max_value`, `date_from`, `date_to`), paging (`page`, `page_size`), sort (`sort_by`, `sort_order`) and **`priority_first=1`**. **`country=Europe` or a European country → live from TED; `country=United Kingdom`/England/Scotland/Wales/Northern Ireland → live from Find a Tender; `country=World Bank` or `World Bank: <country>` → live from the World Bank** (also `city`, `category`, `search`, `page`, `sort_by`); response adds `live_source` |
| GET | `/updates?since=ISO` | New-tender count since a time + GeM sync status (polled by pages every minute) |
| GET | `/facets` | Category and region counts for filter dropdowns, plus `europe_total` (TED), `uk_total` (Find a Tender), `worldbank_total` and `worldbank_countries` (countries with open World Bank notices) — live, not stored |
| GET | `/:id` | Tender detail. Ids starting `ted-` (e.g. `ted-766488-2026`, TED), `uk-` (e.g. `uk-111450-2026`, Find a Tender) or `wb-` (e.g. `wb-OP00482140`, World Bank) are read live and include `how_to_apply` (deadline, procedure, submission/documents links, buyer contact) |
| PATCH | `/:id` | Update (status/shortlist, assignee, fields) |
| POST | `/:id/shortlist` | Toggle shortlist flag |
| POST / DELETE | `/:id/tags`, `/:id/tags/:tag` | Add / remove tags |
| POST | `/:id/comments` | Add comment |
| GET | `/:id/documents` | Documents bundle (fetches & parses the GeM bid PDF; `?refresh=1` re-fetches). For `ted-`/`uk-`/`wb-` ids: official notice (PDF for TED), notice page, buyer's documents & submission links; World Bank adds the full notice text (`notice_text`) |
| GET | `/:id/history` | Audit trail |
| POST | `/:id/fetch-details` | Re-fetch details from the source portal |

Changes to live (`ted-`/`uk-`/`wb-`) tenders (shortlist, tags, comments, edits) are refused with a clear message — they aren't stored.

### Sources — `/sources` (scraping portals)
`GET /`, `PATCH /live/:id` (admin: `{ is_active, sync_minutes }` for `ted` / `fts` / `worldbank`), `POST /live/:id/sync` (admin: refresh now), `GET /live` (live sources — TED, Find a Tender, World Bank — with status, on/off, interval,, open tenders, success rate, response time; `?fresh=1` asks again), `POST /`, `POST /scrape-all` (Scrape Now), `POST /scrape-type/:adapter` (GeM Now = `gem`), `GET|PATCH|DELETE /:id`, `POST /:id/scrape`, `GET /:id/runs`

### Alerts — `/alerts`
`GET /` (feed), `GET /unread-count`, `GET /today` (today's new tenders, by category), `PATCH|POST /:id/read`, `POST /mark-all-read`, `POST /:id/delete`, `GET|PATCH /settings` (per-user notification settings)

### Others
- `/keywords` — keyword CRUD, bulk add, test matching
- `/templates` — tender-note templates (upload Word templates — admin only, `.docx` up to 10 MB; placeholders; `GET /:id/file` downloads the Word file for signed-in users)
- `/tender-notes` — generate AI notes for a tender, edit, export
- `/admin/users/:id/approve` (`{ role }`) and `/admin/users/:id/reject` — sign-up approval; changing a user's password, deactivating or rejecting them ends all their sessions
- `/admin` — everything is **admin only**, except `GET /dashboard`, which any signed-in user can read (it feeds the Dashboard page; `recent_scrape_runs` is empty for non-admins). `GET /dashboard` (stats, upcoming deadlines, monthly trend; `europe_live_total` / `uk_live_total` / `worldbank_live_total` = live counts added to Total tenders, `stored_tenders` = India tenders in the database), `GET /audit-logs` (filters: `entity_type`, `user_id`, `action`, `date_from` / `date_to` as YYYY-MM-DD; `page_size` up to 1000), user management (`/users`, roles)
- Extra routes in `routes/index.js`: `/dashboard`, `/extract-costs`, `/tenders/:id/infographic`, `/live-tenders`, `/live-tenders/import`

### Scheduler (`src/workers/scheduler.js`)
| When | Job |
|---|---|
| On start | Create/compute **priority flags**; close runs cut off by a restart; **catch-up GeM sync** looking back 8 h |
| Every 5 min (`GEM_SYNC_MINUTES`) | **GeM live sync** (only bids since the last run; 4-minute limit) |
| Every hour (:00) | Scrape **all** active sources (2-hour overlap) |
| Every hour (:20) | Re-check every tender's priority flag |
| Every 15 min | New-tender alerts |
| Every 30 min | Pending AI extractions |
| Daily 8 AM | Closing-soon (deadline) alerts |
| Weekly (Sun 3 AM) | Clean up old scrape runs |
| Every 10 min (Render only) | Keep-awake ping of its own `/health` |
| Every 5 min (`LIVE_SYNC_MINUTES`) | **Live sources:** TED default Europe view + count refreshed; Find a Tender changes merged; World Bank newest notices merged (full World Bank reload every 2 h) |

---

## 7. Database

MySQL-compatible (XAMPP locally, **TiDB Cloud** in production). Tables are created by `migrate.js`; columns added later are created automatically on server start where needed (Render does not run migrations).

| Table | Holds |
|---|---|
| `users` | Accounts (email, bcrypt password hash, full name, role, active) |
| `tender_sources` | Portals to scrape (name, base URL, adapter type, config, `last_scraped_at`) |
| `tenders` | Tenders: reference, title, name of work, client, location/state, estimated cost, EMD, fee, dates (issue, submission start/end, opening), scope & criteria texts, `source_url`, `status` (new / interested = shortlisted / …), `is_shortlisted`, `doc_details` (parsed bid terms JSON), `docs_fetched_at`, `title_sort` (sortable title), **`is_priority`** |
| `tender_tags` | Category tags per tender |
| `tender_comments` | Comments |
| `tender_documents` | Bid document + attachments (from GeM) and team uploads |
| `corrigenda` | Corrigendum notices |
| `scrape_runs` | Every scrape run: status, listings read, new tenders, heartbeat, error |
| `keywords` | Team keywords (for matching & alerts); `priority` 1–5 (default 3, column added at start-up if missing) |
| `alerts` | In-app alerts per user |
| `user_preferences` | Notification settings (new tenders, deadlines, reminder days, keywords-only, categories) |
| `note_templates`, `tender_notes` | AI tender-note templates and generated notes |
| `audit_logs` | Who did what, when, from which IP. `entity_id` = database ID of the item acted on (a UUID for users / tenders / templates / keywords / sources / notes, `ted` / `fts` / `worldbank` for live sources, the user for sign-ins; `''` when there is none, e.g. Scrape all). For creations it is taken from the API's answer. Times to the second |
| `user_sessions` | One row per sign-in (session id, user, created / last used / expires / revoked, IP, browser) — tokens carry the session id; logout / password change / deactivation revoke it. Never stores the token |
| `app_migrations` | One-time data changes already done (id, time, note) — e.g. `company_keywords_2026_11`, `company_keywords_2026_11b`, `source_mumbai_port_2026_11`, `identifiers_backfill_2026_11`, `cleanup_header_rows_2026_11` |
| `tender_identifiers` | Official IDs of each tender (GeM bid numbers, CPPP Tender IDs) — finds the same tender on another source |
| `tender_aliases` | Where else a tender is published: source, its number, link, closing date, first / last seen ("Also published on") |
| `users.user_code` | Readable unique user ID — `USR-0001`, `USR-0002` … in order of joining (unique index; given at sign-up / admin create, and to existing users at start-up). Shown on the Users page and in the Audit Log; `users.id` (UUID) stays the real key |
| `users.signup_status` | `pending` / `approved` / `rejected` for self sign-ups (NULL = older accounts = approved) |
| `live_source_settings` | On/off and refresh interval of the live sources (TED, Find a Tender, World Bank) — settings only, never tenders; created on start |

Notable indexes: `title_sort`, `created_at`, cost, tag name, `(is_priority, created_at)`, `(is_priority, submission_end_date)`.

TiDB specifics handled in code: TLS required; no FULLTEXT index (skipped); a STORED generated column can't be added by ALTER (falls back); a column can't be indexed in the same ALTER that adds it (separate statements).

---

## 8. Tender data: GeM scraping and live sync

**Source:** GeM all-bids search API (`bidplus.gem.gov.in/all-bids-data`), which needs a session cookie and a CSRF token taken from the all-bids page. Listings come **newest first** (sorted by bid start date). Bids are about 10 per page.

**Only relevant tenders are kept:** each GeM bid is matched to TenderIQ's categories; bids matching none are skipped (GeM never creates new categories).

**Incremental sync:** a run stops once a whole page is older than the previous run (minus an overlap: 10 min for the 5-minute sync, 2 h for the hourly scrape, 8 h after a restart). Details that make this work:
- GeM's dates are **Indian time marked as UTC** — corrected by 5 h 30 m when deciding where to stop.
- GeM lists ~50 pages of **future-dated** (scheduled) bids first, so every sync reads at least ~60 pages (~45 s).
- Undated listings don't block the stop check.
- The HTML / browser fallbacks only work for page 1, so they're never used past page 1 (they used to loop forever).
- The 5-minute sync has a 4-minute limit; a run that hits it doesn't move the "caught up" mark.
- A run that reads nothing is marked **failed** with GeM's response, so problems show in `/health`.

**Live updates in the app:** the Dashboard and Tenders page call `/tenders/updates` every minute (while the tab is visible) and refresh themselves when new tenders arrive ("N new tenders added"), with a **"Live · GeM synced x min ago"** label.

**Other adapters:** CPPP / eTenders (the eTenders table's own header row is skipped — it was once saved as a fake tender "Title and Ref.No./Tender ID" on four port sources; those were removed once at server start), IREPS, generic listing pages (port trusts). eTenders documents require a captcha on the portal, so the app links to their search page instead.

**Mumbai Port Authority** (`adapter_type = 'mbpt'`, `src/scrapers/adapters/mbptAdapter.js`) — the port's own site, **mumbaiport.gov.in**, stored like the other port sources:
- **Listing:** one public HTML table per department — `show_tenders.php?lang=1&depid=1…13&catid=3` (Civil Engineering, Mechanical & Electrical, Materials, EDP/Telecom, Marine, Traffic, General Administration, Medical, Estate, Legal, Welfare, Tender Cell, Finance). Columns: tender number, title, closing date and time (IST), published date (its header wrongly says "closing date"), corrigenda. The site lists only **current** tenders (~20). Read hourly with the other sources, one page at a time with a 1.2 s pause (~25 s per run).
- **Details** (`tender_details.php?t_id=…&catid=3`, fetched only for tenders not stored yet): PDF documents (`WriteReadData/RTFTender/*.pdf` — technical bid, financial bid, BoQ…; `showfile.php` links are skipped, they only redirect to the homepage) and the **CPP Tender ID** (e.g. `2026_MBPT_935770_1`, stored in the scope text so it is searchable). The popup answers only with a Referer from the list page (HTTP 403 otherwise), as a browser sends.
- **Stored as:** buyer Mumbai Port Authority, issued by "Mumbai Port Authority — <department>", Mumbai, Maharashtra; "View on source" opens the department's list page.
- **GeM duplicates skipped:** about a third of the rows are GeM bids (`GEM/2026/B/…`) the GeM sync already stores — the adapter passes them as `alsoKnownAs` and the scrape skips any tender already stored under one of those numbers.
- Mumbai Port also publishes on CPPP, but TenderIQ's CPPP reader had none of them — this site is the reliable route. No robots.txt (no crawling rules published).
- **First run (local, 27 Nov 2026):** 22 rows read, 14 new tenders stored (8 GeM duplicates skipped), each with its PDFs; a second run adds nothing.
- The source row is added automatically once per database at server start (`ensureBuiltInSources` in `scrapeTasks.js`, recorded in `app_migrations` as `source_mumbai_port_2026_11`) — an admin can switch it off or delete it in Admin → Sources and it won't come back.

**Cochin Port Authority** (`adapter_type = 'copa'`, `src/scrapers/adapters/copaAdapter.js`) — the port's own list on **cochinport.gov.in** (without "www.": `www.cochinport.gov.in` redirects to itself forever). `/tenders/<code>?page=N`, 10 a page; the `<code>` is a token from the site menu, read from the homepage each run. Each tender has a hidden details card on the same page (department, number, description, category, tender value, EMD, document cost, last date, opening date, contact, attachments), so one request per page gives everything. Amounts are written many ways ("Rs.22,200.00", "Rs 11,68,000/-", "Nil"). Bids: e-tenders on the port's Tender Wizard portal, land leases on MSTC (numbers "MSTC/…"), budgetary offers as the notice says. Added automatically (`source_cochin_port_2026_11`). First run (local, 27 Nov 2026): 15 tenders (14 open) with 1–4 files each; none also on GeM (the Kochi GeM bids are Hooghly Cochin Shipyard's and DCI's); a second run adds nothing.

**State e-procurement portals** (`adapter_type = 'nic_state'`, `NicStateAdapter` in `etendersAdapter.js`) — mahatenders.gov.in, tntenders.gov.in, etenders.kerala.gov.in and tendersodisha.gov.in run the same NIC software as CPPP under `/nicgep/app` (config `host`, `org`, `state`; `appPath` defaults to `/nicgep/app`). Their tables also hold announcement banners ("« Bidders who are using …"): only rows with a published date are read. Bids: "Bid here" points at that state portal's search page with the Tender ID. Sources (added automatically, `source_<key>_2026_11`): **Maharashtra Maritime Board** (mahatenders), **Tamil Nadu Minor Ports** (the TN Maritime Board's ports, tntenders), **Kerala Harbour Engineering Department**, **Kerala Maritime Board**, **Vizhinjam International Seaport**, **Kerala Coastal Area Development Corp.**, **Kerala State Water Transport** (etenders.kerala), **Odisha Ports and Inland Water Transport** (tendersodisha). First run (local, 27 Nov 2026): 106 open tenders (MMB 62 — 42 at the top level, mostly jetties; Kerala Harbour Engineering 30 — 16 top level), none also on GeM. The state fisheries departments were tried and left out: their tenders are leases of fishing rights in lakes and reservoirs, not harbour works.

**Gujarat Maritime Board** (`adapter_type = 'gmb'`, `src/scrapers/adapters/gmbAdapter.js`) — the board's own "Live Tenders" on **gmbports.org**, loaded by its Tenders page from `POST /ajaxpages/whatsnewajax.aspx` (plain form fields; one request with a large page size). It gives title, last submission date and opening date only — no tender number (the reference is `GMB-` + a short hash of the title, stable between runs) and no files. The board's full notices and bidding are on **nProcure** (gmbtender.nprocure.com, about 17 tenders), but nProcure's list is requested by its page script in an AES-encrypted form, so it is not read. Where to apply: "Bid here" → the board's nProcure portal, "View" → the board's tenders page. Added automatically (`source_gmb_2026_11`). First run (local, 27 Nov 2026): 6 tenders (5 open — the board still lists one from September), none on GeM.

**Karnataka ports (KPPP)** (`adapter_type = 'kppp'`, `src/scrapers/adapters/kpppAdapter.js`) — the Karnataka Public Procurement Portal is an Angular app over a JSON API: `POST …/supplier-registration-service/v1/api/portal-service/{works/|''|services/}search-eproc-tenders?page&size` with `{ category, status: 'PUBLISHED', tenderType: 'OPEN', deptId }` (total in `x-total-count`). `config.deptIds` picks the departments: **43 = Infrastructure Development, Ports and Inland Water Transport Department** (Karnataka's ports and the Maritime Board's works; offices in Karwar and Udupi). Rows give number, title, description, value, office, published and closing dates. Bids on KPPP ("Bid here" → its Live Tenders search with the number). The Department of Fisheries was left out (sale of fishing rights in tanks). Added automatically (`source_karnataka_ports_2026_11`). First run (local, 27 Nov 2026): 10 tenders (Greenfield shipbuilding yard at Gangolli, island and lighthouse tourism, coastal transaction advisor …), none on GeM.

**Gujarat Maritime Board certificate:** gmbports.org sometimes sends its certificate without the intermediate that signed it, and Node then refuses it (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`; browsers fetch the missing piece themselves). The reader trusts the normal roots plus that one public intermediate, kept in `src/scrapers/certs/rapidsslG5Intermediate.js` (a .js file because `*.pem` is git-ignored to keep private keys out) (DigiCert RapidSSL G5 TLS RSA4096 SHA384 2022 CA1, signed by DigiCert TLS RSA4096 Root G5, valid to 2032) — certificate checking stays on.

**Source not working → admins are told** (`services/sourceHealth.service.js`, called after every scrape run). A run counts as failing when it read nothing and the reader recorded an error (refused, timed out, HTTP 403, certificate …), when it threw, or when a source that had tenders before reads none with no error (usually a website change; not counted for GeM's frequent sync). After **2 failing runs in a row** every active admin gets **one** in-app alert (bell + Alerts page, type `source_failed`, red "Source not working") naming the source and the problem in plain words — e.g. "refused our connection — the website may be blocking servers outside India", "is not responding (the request timed out)", "denied access (HTTP 403)", "has a security certificate problem" — plus the technical detail. No repeats while it stays broken; the first run that works again sends "Source working again" (`source_recovered`, with since when it was down). Admin → Sources shows a red **Not working** badge (hover: the reason) from `health` in `GET /sources`. State per source in the `source_health` table (created automatically). Clicking either alert opens Admin → Sources. In-app only for now (e-mail alerts are deferred).

**Portal notices recognised:** the NIC readers (CPPP / eTenders / state portals) report `MAINTENANCE:` when CPPP redirects to its "Portal Under Maintenance" page, and `HTTP 503 PORTAL DOWN:` when a portal answers with "Problem in accessing the portal". The Sources tab shows a short label under "Not working" (Portal under maintenance, Portal down on its side, Site not responding, Blocked by bot check, Access denied …; full reason on hover).

**Source access status (checked 27 Nov 2026, from India):**

| Body | How TenderIQ gets its tenders | Access problem on its own site |
|---|---|---|
| Mumbai Port | Own site (`mbpt`) + CPPP | — |
| JNPA | CPPP | — (own site readable too) |
| Deendayal (Kandla) | Own site JSON API (`dpa`) | Site is a JavaScript app — read through its API |
| Paradip | CPPP (under "Ministry of Shipping") | — |
| Visakhapatnam | eTenders | — |
| Chennai | CPPP | — |
| Kamarajar (Ennore) | CPPP (under "Ministry of Shipping") | — |
| V.O. Chidambaranar | eTenders | — |
| Cochin Port | Own site (`copa`) | `www.` address loops forever — use cochinport.gov.in |
| New Mangalore | CPPP | Site's HTTPS certificate chain is incomplete (strict clients refuse it) |
| Mormugao | CPPP | Old address mptgoa.gov.in no longer exists — now mormugaoport.gov.in |
| Kolkata / Haldia (SMP) | CPPP | kolkataporttrust.gov.in has a certificate error; newer addresses not found |
| Vadhvan Port | eTenders | vadhvanport.com does not connect; vadhavanport.in is an empty page |
| Indian Ports Association | CPPP | ipa.nic.in does not connect |
| Sagarmala | — (no tenders found on CPPP / eTenders) | sagarmala.gov.in does not connect |
| DCI (Dredging Corporation) | CPPP (under "Ministry of Shipping") | — |
| IWAI | CPPP | iwai.nic.in does not connect |
| Gujarat Maritime Board | Own site list (`gmb`): titles + dates only; nProcure list is encrypted | gmbports.org: certificate chain incomplete |
| Maharashtra Maritime Board | MahaTenders (`nic_state`) | Site is a JavaScript app (738-byte page) |
| Kerala Maritime Board | Kerala e-Tenders (`nic_state`), plus Harbour Engineering Dept | Readable at kmb.kerala.gov.in |
| Tamil Nadu Maritime Board | TN Tenders, "Minor Ports" (`nic_state`) | tnmaritime.in does not connect — now tnmaritime.tn.gov.in |
| Karnataka Maritime Board | KPPP, Ports and Inland Water Transport Dept (`kppp`) | Readable at karnatakaports.in |
| Andhra Pradesh Maritime Board | AP eProcurement portal, "PORT DEPARTMENT" + AP Inland Waterways (`apeproc`) | apmaritime.in exposes downloaders' personal data — not read (see note below) |
| Odisha (ports / waterways) | Odisha tenders, "Directorate of Ports and IWT" (`nic_state`) | Address not found; odishatransport.gov.in has a certificate error |
| State portals: MahaTenders, TN Tenders, Kerala, Odisha | Maritime organisations read (`nic_state`) | Readable at `/nicgep/app` (same NIC software as CPPP) |
| Gujarat nProcure | Not yet | www.nprocure.com does not connect; tender.nprocure.com answers |
| Karnataka KPPP | Read through its JSON API (`kppp`) | Readable (needs a closer look) |

**Andhra Pradesh Maritime Board (not added):** apmaritime.in is a JavaScript app over `/api/tenders`. The list gives only a notice number per tender (no work title, no closing date, back to 2018); each tender's detail (`/api/tenders/<id>`) has the description and dates **but also a `visitors` list with the names, phone numbers and e-mail addresses of the people / companies who downloaded the documents**. TenderIQ does not read that endpoint (it would pull other people's personal data every hour). The board's tenders are read from the AP e-procurement portal instead (next paragraph).

**Andhra Pradesh Maritime Board (AP eProcurement)** (`adapter_type = 'apeproc'`, `src/scrapers/adapters/apeprocAdapter.js`) — the state portal **tender.apeprocurement.gov.in**. Its "Current Tenders → More…" table is filled by a plain `GET /TenderDetailsHomeJson.html?<empty search form>&iDisplayStart&iDisplayLength…` whose answer is base64-encoded JSON (`aaData` rows: department-office, Tender ID, notice number, category, name of work, estimated value, start, closing). It needs a portal session first: `GET /` → `POST login.html` → `POST TenderDetailsHome.html` (the pages a browser opens, each with its CSRF token; no sign-in). One request returns every current tender on the portal (≈1,040 on 28 Nov 2026), filtered by the reader: all tenders of `config.departments` — **"PORT DEPARTMENT"** (the Andhra Pradesh Maritime Board, offices "…, APMB, …"; shown with buyer "Andhra Pradesh Maritime Board" via `config.buyers`) and the **Andhra Pradesh Inland Waterways Authority** — plus, with `config.marineFromAll`, other departments' tenders whose work is clearly marine (dredging, harbour, fishing harbour, jetty, breakwater, groyne, sea wall, wharf, berth, quay, coastal / shore protection, marine, inland waterway …; town water / sewer works that only mention a jetty are left out; bare "port" and "desilting" are not used — substations and drains). The notice number is the reference; the Tender ID goes in the scope. Where to apply: "Bid on AP eProcurement" (search the tender there, sign in as a contractor). Other parts of the site (tender details, the search button, the Excel export) send their form AES-encrypted by the page script — not used. Added automatically (`source_ap_eproc_2026_11`). First run (local, 28 Nov 2026): 2 tenders (Maritime Board: State Logistics Master Action Plan consultant; APIWA: Machilipatnam port connectivity waterway, PPP); a second run adds nothing.

Not tested yet: whether each works from Render (Singapore) — some Indian government sites refuse foreign servers.

**Deendayal Port Authority, Kandla** (`adapter_type = 'dpa'`, `src/scrapers/adapters/dpaAdapter.js`) — the port's own site **deendayalport.gov.in** is a JavaScript app fed by a public JSON API (`/api/tender-active-and-archives`, filtered to tenders still open). One request lists every open tender with number, subject, department, dates, type (NIT / E-tender / EOI / E-Auction) and its documents (tender file + corrigenda, often ZIPs), stored as source files. Stored with buyer Deendayal Port Authority, issued by "<department>, Deendayal Port Authority", Kandla, Gujarat; the type goes to the scope. Unfinished numbers on the site ("MR/WK/") get the record ID ("MR/WK/ (DPA-15940)") so two of them are never taken for one tender. The port takes e-tender bids on nProcure, CPPP or GeM (its E-Tender page links them). Added automatically (`source_deendayal_port_2026_11`). First run (local, 27 Nov 2026): 20 open tenders (3 company-keyword, 6 other marine), none also on GeM; a second run adds nothing.

**Port tenders on CPPP / eTenders, organisation by organisation** (`adapter_type = 'cppp_org'` on **eprocure.gov.in**, `'etenders'` on **etenders.gov.in**; both `etendersAdapter.js`, the same NIC software on two hosts). The source's config names the organisation exactly as the portal lists it (`org`), plus its city and state. Each row reads "[work] [office ref][Tender ID]": stored with the **work as title**, the **Tender ID** (e.g. `2026_JNPT_935034_1`) as reference, the **port as buyer** and the office in "issued by" ("Materials - CME - JNPT, Jawaharlal Nehru Port Trust"). Bids go through CPPP / eTenders with the Tender ID (Where to view and apply).
- **JNPA — Jawaharlal Nehru Port** (`cppp_org`, org "Jawaharlal Nehru Port Trust", Navi Mumbai): added automatically (`source_jnpa_cppp_2026_11`). First run (local, 27 Nov 2026): 11 open tenders, none also on GeM (GeM lists only the ministry; the JNPA rows are works, leases and services that go through CPPP).
- Other ports and maritime bodies listed on CPPP by organisation (counts on 27 Nov 2026): Kolkata Port Trust 23, Ministry of Shipping 26, Andaman Lakshadweep Harbour Works 21, New Mangalore Port Trust 19, IWAI 12, Mumbai Port Trust 9, DG Lighthouses 9, DG Shipping 5, Chennai Port Trust 3, Mormugao 2, Indian Ports Association 1. On eTenders: Cochin Shipyard 28, Visakhapatnam 15, Indian Port Rail Corp 7, VOC 5, Vadhvan 1.
- **All port sources (added automatically, `source_<name>_2026_11` in `app_migrations`):** on CPPP — Syama Prasad Mookerjee Port (Kolkata / Haldia), New Mangalore Port, Chennai Port, Mormugao Port, Mumbai Port (CPPP), IWAI, Indian Ports Association, Andaman Lakshadweep Harbour Works, DG Lighthouses and Lightships, DG Shipping, and **Paradip Port, DCI and Kamarajar Port (CPPP)**; on eTenders — Cochin Shipyard (plus the earlier Vizag, VOC, Vadhvan, Indian Port Rail Corp). National bodies have no fixed city: theirs comes from the tender text.
- **Umbrella organisations:** CPPP lists Paradip Port ("…,PPT"), Dredging Corporation of India and Kamarajar (Ennore) Port under "Ministry of Shipping". The source's `config.buyers` (`[{ match, buyer, location, state }]`, `match` a regular expression tested on the office) stores each tender with its real buyer and place.
- **Pages:** the organisation page shows 20 tenders; pages 2+ are links that only work in the session page 1 opened, so the reader keeps that cookie and follows "next" only when the page links to it.
- **First full run (local, 27 Nov 2026):** 17 CPPP / eTenders port sources, 192 open tenders (67 at the top "company keyword" level). Mumbai Port (CPPP): 5 of its 9 were already stored from Mumbai Port's own site and were linked to them ("Also published on", both bid / view links), 4 new. None of the port tenders was also on GeM: GeM shows only the ministry, and these works / services / leases go through CPPP. Every later run links instead of duplicating.
- One-time tidy-up `tidy_portal_tenders_2026_11`: eTenders tenders stored earlier get the clean title, the Tender ID as reference and the port as buyer.

**One tender, several sources** (`services/crossSource.service.js`): the same tender is often published in more than one place (a port's site, GeM, CPPP …). TenderIQ keeps **one entry** and records where else it is published.
- **Same tender** when it shares an **official ID** — a GeM bid number (`GEM/2026/B/…`) or a CPPP Tender ID (`2026_MBPT_935770_1`) — found in its reference, title, work, scope or details (index: `tender_identifiers`, filled once for all stored tenders, then on every import); or, **on a different source**, exactly the same work title + buyer + closing day. Local reference numbers ("CE.T.85/2026") are only used within their own source (two buyers can use the same numbering); GeM bids with the same generic title but different numbers or buyers are different tenders and are never merged.
- When a source shows a tender already stored (from itself or another source), the entry is **brought up to date**: a **later closing date** (corrigendum / extension — only later, by more than an hour), missing value / EMD / fee / place / state / issuing office, extra facts for the scope (e.g. the CPPP Tender ID), **extra documents** (added once per source, named with the source). Every change is in the Audit Log as **"Updated from source"**.
- `tender_aliases`: where else each tender is published (source, its number, its link, its closing date, first / last seen). The tender page shows **"Also published on: <source> · <number>"** (linked); the list shows **"Also on <source>"**. Another source's details are fetched once (first time it is seen) for its documents and IDs.
- **Where to view and apply** (**Overview tab** only, below the tender details; `links` in `GET /tenders/:id`, `whereToApply` in `crossSource.service.js`): one row per place — **"Bid here"** for the bidding portal (GeM bid page; CPPP `eprocure.gov.in` or eTenders `etenders.gov.in` search page plus the **Tender ID** to search — their direct links expire with the session), **"View"** for buyers' own pages (e.g. Mumbai Port's department page); each with its number / Tender ID, a **Copy** button and **Open**. The Overview's **Source** field names every source ("Sources: GeM, Mumbai Port Authority"); the text export lists the sources and links too. (The Documents tab keeps only the documents.) Built from the tender's own source, the other sources it is also published on, and its official IDs (a CPPP Tender ID adds "Bid on CPPP" even when no CPPP source is configured).
- First run with Mumbai Port (local): its 8 GeM rows were linked to the stored GeM bids (Mumbai's documents added to 5, state filled in) — no duplicate entries; a second run changes nothing.

**Scrape pipeline (all sources):** a listing may carry `detailUrl` (details fetched from there when `sourceUrl` is the human-facing page) and `alsoKnownAs` (other official numbers, e.g. a GeM bid number shown on a port's site). Scraped documents are saved as **source** documents (`storage_key = 'source'`, shown under "Buyer's attachments", not "Uploaded by your team") with `ocr_status = 'skipped'`, so the AI extraction job (paid API calls) doesn't process them.

### India — national portals checked against the project (30 Nov 2026)

| # | Portal | In the project? | Status |
|---|---|---|---|
| 1 | CPPP eProcure (eprocure.gov.in) | ✅ 15 organisations (JNPA, Kolkata, Paradip / DCI / Kamarajar, IWAI, DG Shipping, DG Lighthouses …) **+ new: all organisations, keyword-filtered** | NIC "Portal Under Maintenance" today — reads again when back |
| 2 | GeM (gem.gov.in / bidplus) | ✅ Full sync (~17,900 bids, ~12,000 open) | Working (through the Vercel Mumbai relay in production) |
| 3 | IREPS (Indian Railways) | ⛔ Was added, **now switched off** | robots.txt forbids all robots; it read nothing |
| 4 | Defence eProcurement (defproc.gov.in) | ✅ **New**, keyword-filtered | HTTP 500 today |
| 5 | eTenders for CPSEs (etenders.gov.in) | ✅ 7 organisations (Vizag, VOC, Cochin Shipyard, IPRCL, Vadhvan …) **+ new: all organisations, keyword-filtered** | Did not answer today |
| 6 | Coal India (coalindiatenders.nic.in) | ✅ **New**, keyword-filtered | NIC maintenance today |
| 7 | NTPC (eprocurentpc.nic.in) | ✅ **New**, keyword-filtered | NIC maintenance today |
| 8 | Indian Oil (iocletenders.nic.in) | ✅ **New**, keyword-filtered | NIC maintenance today |
| 9 | Maharashtra eTendering (mahatenders.gov.in) | ⛔ **Switched off** (Maharashtra Maritime Board; the all-departments source is not added any more) | robots.txt forbids all robots since 1 Dec 2026 |
| 10 | Karnataka (eproc.karnataka.gov.in) | ❌ Not added | robots.txt forbids all robots (KPPP — the Karnataka Public Procurement Portal — is read for the ports / water-transport departments) |

**How the new whole-portal sources work:** `nic_state` / `etenders` adapters with `config.allOrgs` read the portal's whole "Latest Active Tenders" list (`page=FrontEndLatestActiveTenders`, newest first, 20 a page, newest 25 pages = 500 tenders a run, every 2 hours); with `config.keywordsOnly` the scrape keeps only tenders that match the company keyword list (`keyword.service` `filterTender`, the same matching as the search box, "exclude" words drop a tender). The buyer is each row's organisation. A tender already stored from a port's own source is merged, not stored twice (`crossSource`). Added once per database by `ensureBuiltInSources` (migration ids `source_*_all_2026_11`, `source_coalindia_2026_11` …). While NIC shows its maintenance page each run is recorded as "not working: MAINTENANCE" and admins are told (existing source-health alerts).

### Not accessible — every region in one list (checked 30 Nov 2026)

Countries / portals that are **not** read, and why. **Re-checked 2 Dec 2026** (from India): still none usable. Changed but still not readable: Bulgaria's app.eop.bg now answers and its robots.txt allows robots, but it is an app on an internal API (page shows only "Loading…"); Cal eProcure now answers (was HTTP 403) but is also an app on an internal API; snc.gob.ve answers but lists only the SNC office's own purchases. Unchanged: Romania, Ecuador, Argentina, Bolivia (time-outs), Peru, Kuwait, Malaysia, Indonesia, Cambodia (403 / bot check), Cyprus and Gujarat nProcure (bot check), Sell2Wales API (HTTP 500), Myanmar (address not found); robots.txt still forbids everything on Croatia, Hungary, Slovakia, Iceland, BC Bid, Thailand, Mahatenders, IREPS and Karnataka eProc. India: the NIC portals (CPPP, Kerala, Odisha, Coal India, NTPC, IOCL) still show "Portal Under Maintenance" (day 3), etenders.gov.in still does not answer within 25 s, Defence HTTP 500, tntenders.gov.in resets the connection; the port websites vadhvanport.com, ipa.nic.in, sagarmala.gov.in, tnmaritime.in, iwai.nic.in and smp.smportkolkata.in still time out. **Mahatenders sources (2 Dec check):** "Maharashtra Maritime Board" (org "Maharashtra Maritime Board Mumbai") and "Maharashtra eTendering (all departments)" both read mahatenders.gov.in. Its robots.txt still forbids every page to every robot (`User-agent: * / Disallow: /`), so TenderIQ switched both off on 1 Dec — but on the local copy an admin switched both back on by hand the same day (Audit Log, 1 Dec 10:36–11:27); since then they try every hour and fail (portal did not answer, ECONNABORTED). Locally the Maritime Board still has 62 stored tenders (7 open) from before. The board's own site mahammb.maharashtra.gov.in is a JavaScript app (738-byte page, content from an internal API) with no readable tender list. **Decision (2 Dec 2026):** the owner chose to **leave both sources switched on** on the local copy, against the recommendation to switch them off again (robots.txt). **Visakhapatnam Port (vpt.shipping.gov.in):** its Tenders page and the department pages (Marine, Civil, Mechanical, Materials, Medical, Finance, R&P, nomination basis — plain tables, robots.txt absent) answer, but list **only closed tenders** (newest last date 21 Oct 2026, 2 Dec check); the port publishes its open tenders on CPPP (eprocure.gov.in) and GeM, which its own page links to. So the "Vizag Port Trust" source shows "Not working" because it reads etenders.gov.in, which did not answer — not because Vizag is down; its GeM tenders keep coming through the GeM source. **Re-checked 1 Dec 2026:** none of them opened up — UNGM's robots.txt allows its notice page, but the notices load only through a script under a disallowed path (`/Scripts/`), so it stays out; Cal eProcure, Peru, Malaysia, Indonesia, Cambodia still answer 403; Cyprus still rejects the request; Romania, Ecuador, Argentina, Bolivia time out; Myanmar's domain no longer resolves; Venezuela's public calls list (sistemaintegrado.snc.gob.ve) is an app on an internal API; Guyana's list is still not updated (newest deadline 18 Feb 2026); NIC (CPPP, Coal India, NTPC, IOCL) still shows its maintenance page; Defence still HTTP 500; and **Mahatenders' robots.txt now forbids all robots** (its sources switched off). TenderIQ never gets around a robots.txt ban, a CAPTCHA / bot check, a login or a consent banner, and never calls a site's internal (unpublished) API. Re-check this list after each deploy (Render, Singapore, may reach sites that India can't) and when a portal publishes an open feed; the user wants to be told when any of them opens up.

| Region | Country / portal | Why not | Covered meanwhile by |
|---|---|---|---|
| Europe | Romania — SEAP / e-licitatie.ro | Every connection timed out from India | TED (EU-level tenders), World Bank |
| Europe | Belgium — publicprocurement.be | Its search API needs a login token | TED |
| Europe | Croatia — EOJN RH | robots.txt forbids every page but the home page; no open-data copy | TED |
| Europe | Hungary — EKR / kozbeszerzes.hu | robots.txt forbids the notice pages | TED |
| Europe | Slovakia — uvo.gov.sk | robots.txt forbids generic robots | TED |
| Europe | Bulgaria — aop.bg / app.eop.bg | robots.txt forbids generic robots; app.eop.bg did not answer | TED |
| Europe | Iceland — utbodsvefur.is | robots.txt forbids robots | TED |
| Europe | Slovenia — enarocanje.si | Search behind reCAPTCHA | TED |
| Europe | Cyprus — eprocurement.gov.cy | Bot defence rejects automated requests | TED |
| Europe | Luxembourg — pmp.b2g.etat.lu | Allowed, but no feed / open data; ~1,800 pages of form posts — possible later | TED |
| Europe | Liechtenstein | No national portal found | TED |
| Middle East | Kuwait — CAPT | Cloudflare bot check (HTTP 403) | World Bank |
| Middle East | Dubai — eSupply | robots.txt forbids `/esop` (the opportunities list) | UAE federal (mof.gov.ae) |
| Middle East | Turkey — EKAP | Per-IP quota (HTTP 429) + human verification, needs sign-in | World Bank |
| South America | Chile — Mercado Público | Open calls only in the API, which needs a registered ticket (account); open-data files hold closed tenders only; website 403 | — |
| South America | Peru — SEACE / OECE | HTTP 403 from India | World Bank |
| South America | Ecuador — SERCOP | Did not answer from India | World Bank |
| South America | Argentina — COMPR.AR / CONTRAT.AR | Did not answer from India; datos.gob.ar API HTTP 500 | World Bank |
| South America | Bolivia — SICOES | HTTP 403 (even robots.txt) | World Bank |
| South America | Venezuela — SNC | Nothing usable answered | — |
| South America | Guyana — NPTAB | Allowed, but its list is not updated (newest deadline early 2026) | World Bank |
| North America | Mexico — ComprasMX | Public site is an app on an internal API; no open feed of open calls | — |
| North America | USA — DIBBS | Entering needs accepting a DoD consent banner; military spare parts | SAM.gov |
| North America | USA — NY State Contract Reporter | Notice details need a registered account | — |
| North America | USA — Cal eProcure | HTTP 403 | — |
| North America | USA — OpenGov Procurement | One portal per local government, no single list | — |
| North America | Canada — MERX | Allowed by robots.txt, but a private paid service — waiting for the user's go-ahead | CanadaBuys |
| North America | Canada — BC Bid | robots.txt forbids everything | CanadaBuys (some BC buyers) |
| North America | Canada — Ontario Tenders (Jaggaer) | robots.txt forbids `/esop` (the listings) | CanadaBuys (some Ontario buyers) |
| United Kingdom | Wales — Sell2Wales | Its public API answers every request with HTTP 500 (a database error on their side) | Find a Tender (Welsh above-threshold tenders) |
| United Kingdom | Crown Commercial Service | Frameworks / agreements catalogue, not tender notices | Find a Tender, Contracts Finder (CCS publishes its tenders there) |
| United Kingdom | Jaggaer / In-Tend / Atamis / Proactis | Software vendors: one e-tendering site per buyer, no single list; UK buyers must publish their tenders on Find a Tender / Contracts Finder anyway | Find a Tender, Contracts Finder |
| Southeast Asia | Malaysia — ePerolehan | HTTP 403 (refused) from India | World Bank |
| Southeast Asia | Indonesia — INAPROC / SPSE (LKPP) | HTTP 403 (refused) from India | World Bank |
| Southeast Asia | Vietnam — VNEPS (muasamcong.mof.gov.vn) | The public site is an app on an internal API; no open feed of open calls | World Bank |
| Southeast Asia | Thailand — e-GP (gprocurement.go.th) | robots.txt forbids everything | World Bank |
| Southeast Asia | Cambodia — Ministry of Economy and Finance | HTTP 403 (refused) | World Bank |
| Southeast Asia | Laos — Ministry of Finance | No procurement / tender list on the site | World Bank |
| Southeast Asia | Myanmar — Ministry of Planning and Finance | Did not answer from India | World Bank |
| Southeast Asia | Brunei — gov.bn / MoF "Tender and Quotation" | Only links to each ministry's own tender page — no single list or feed | — |
| Worldwide | UNGM (UN agencies) | Blocks automated access | World Bank |
| India | IREPS (Indian Railways, ireps.gov.in) | robots.txt forbids all robots — its source is switched off (it read nothing anyway) | — |
| India | Karnataka e-Procurement (eproc.karnataka.gov.in) | robots.txt forbids all robots | KPPP (kppp.karnataka.gov.in, port / water-transport tenders) |
| India | CPPP, Coal India, NTPC, IOCL (NIC portals) | **Temporarily:** every page redirects to NIC's "Portal Under Maintenance" notice (30 Nov 2026). Sources are added and start reading by themselves when NIC is back | GeM, the ports' own sites |
| India | Defence eProcurement (defproc.gov.in) | **Temporarily:** HTTP 500 (30 Nov 2026). Source added | — |
| India | Mahatenders (mahatenders.gov.in) | robots.txt forbids all robots (since 1 Dec 2026) — its sources (Maharashtra Maritime Board, all departments) are switched off; tenders already stored stay | — |
| India | eTenders (etenders.gov.in) | **Temporarily:** did not answer from India (30 Nov – 1 Dec 2026). Sources added | Ports' own eTenders sources (when back) |
| India | Andhra Pradesh Maritime Board | The list gives no title / closing date per tender (see the India sources) | — |

### Europe — live from TED (not stored)

**Source:** TED (Tenders Electronic Daily), the EU's official journal — every EU public tender above the EU value thresholds, from the 27 EU countries plus Norway, Iceland, Switzerland and Liechtenstein, and EU-funded projects abroad. Free API, **no key**: `POST https://api.ted.europa.eu/v3/notices/search` with an *expert query*, the fields wanted, `limit` and `page`. Code: `backend-js/src/sources/ted.js`.

**How a list request is built:**
- open calls only: `notice-type IN (cn-standard cn-social cn-desg)` and deadline ≥ today;
- region: `buyer-country=NLD` (or all 31 Europe countries for *All Europe*); city: `buyer-city="Rotterdam"` (case-insensitive);
- sector: TenderIQ categories mapped to **CPV codes** (TED matches a code and all its sub-codes), e.g. Dredging 45252124, Harbour 45241000, Marine/Maritime 45244000, Coastal 45243000/45246000, Pipeline 45231100/45231200/45231300/44160000, Ship Repair 50240000, Vessel 34500000; a few use text search (`FT~"lighthouse"`). **No sector chosen → the dredging / marine / pipeline / shipping group**;
- search box → `FT~"…"`; sort: newest (`SORT BY publication-date DESC`) or deadline.

**Mapping:** titles in English (TED's translated title), buyer, city, country, deadline (earliest lot), estimated value (token amounts under 1,000 treated as not disclosed), categories from CPV codes. Tender ids look like `ted-766488-2026`.

**Detail & how to apply:** procedure, lot titles/descriptions (buyer's language), submission URL, documents URL, buyer email/phone/address/website, English notice PDF (`ted.europa.eu/en/notice/<id>/pdf`) and notice page.

**Background sync:** every `LIVE_SYNC_MINUTES` (default 5; each live source can have its own interval or be switched off in Admin → Sources → Edit / Deactivate) the server refreshes the default Europe view and count, so results are never more than ~5 minutes old (the memory cache lasts the same time). While a live region is open, the Tenders page re-checks every minute (served from that cache — no extra load on TED), shows **"Live · TED synced x min ago"** and announces new tenders.

**Totals without storage:** TED returns the number of matching notices with every search, so counts are asked live (cached 10 minutes, never more than 6 s of waiting): the Dashboard's **Total tenders** = India tenders (stored) + Europe tenders (live), shown as "India N · Europe N (live)"; the Region dropdown shows **All Europe (N)** and the Sector field shows the live total for the Europe view or the chosen sector (e.g. Pipeline (312)).

**Sources tab:** TED is a row in the same sources table as GeM. It is added by the page from `GET /sources/live` — not stored in the database, so Scrape All never tries to scrape it and it has no edit/delete. Its status and success rate come from the real TED calls the server makes.

**Limits:** TED rate-limits busy clients (HTTP 429) — answers are cached in memory for 10 minutes and retried briefly. Europe tenders can't be shortlisted, tagged, commented or counted on the Dashboard (that needs storage). The UK is not on TED since Brexit (planned next: Find a Tender).

### United Kingdom — live from Find a Tender (not stored)

**Source:** Find a Tender (find-tender.service.gov.uk), the UK government's official service for public tenders (UK tenders left TED after Brexit). Free OCDS API, **no key**: `GET https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages?stages=tender&updatedFrom=…&limit=100` (cursor paging via `links.next`). Code: `backend-js/src/sources/fts.js`.

**Why a memory copy:** the API can't filter by category, region or keyword — only "updated since". So the server keeps the UK's open tender notices **in memory** (≈200, a few MB): full load of the last 180 days at start (~1 minute, one page per ~1 s because the API rate-limits with HTTP 429), then only changes every 30 minutes; closed/cancelled notices are dropped. Nothing goes to the database; the copy is rebuilt after a restart (`/health` → `uk_live` shows it).

**Filtering:** region from the official UK region code on the notice (UKM Scotland, UKL Wales, UKN Northern Ireland, UKC–UKK England); city = buyer's town; sectors use the **same CPV mapping as TED** (CPV codes first, category words only on the title and the start of the description — long descriptions list every eligible public body). No sector → the dredging / marine / pipeline / shipping group. Search box matches title, description and buyer.

**Detail & how to apply:** buyer, contact person, email, phone, address, website; value (GBP), deadline, procedure; submission portal (e.g. Public Contracts Scotland); notice page `find-tender.service.gov.uk/Notice/<id>`. Ids look like `uk-111450-2026`.

**Example:** "Provision of dry docking facilities for refit/maintenance of marine vessels" — Shetland Islands Council, Lerwick, £6,000,000, deadline 11 Jan 2027.

**The UK's other official sources (added 30 Nov 2026), merged into the same UK views:** read by `europe.js` (rows `contractsfinder`, `scotland`, `nireland`, marked `uk` — they are left out of the Europe views) and added to Find a Tender's list in `fts.js` `searchTenders`. Only tenders that match the company keyword list are kept — matched on the **title + CPV codes** only (their long descriptions made lasers, pipettes and refrigerators look like navigation / marine work), and UK town names ending in -haven (Stonehaven) are not read as the Dutch "haven" = port; without a search or sector the UK view shows the marine / dredging / pipeline group, so only their priority tenders then. **One entry per tender:** many above-threshold tenders are on Find a Tender *and* Contracts Finder / PCS / eTendersNI — `dedupe.js` (title + closing day) keeps Find a Tender's entry. Each tender carries its nation, so England / Scotland / Northern Ireland views include them.

| Source | How it is read | Open (30 Nov 2026) | Match the keywords |
|---|---|---|---|
| **Contracts Finder** (England + UK central government) | Public OCDS search API `contractsfinder.service.gov.uk/Published/Notices/OCDS/Search?stages=tender&limit=100&publishedFrom=<60 days ago>` (cursor paging); kept while `active` with a deadline ahead; newest release per notice. Includes the smaller (below-threshold) contracts that never go to Find a Tender. Contact points never read. | 94 (the API lists only ~20–25 tender-stage notices a week — partial coverage of Contracts Finder) | 27 |
| **Public Contracts Scotland** | The official public API `api.publiccontractsscotland.gov.uk/v1/Notices?dateFrom=<MM-YYYY>&noticeType=2|102&outputType=0` (OCDS, one month a request): contract notices (2) and below-threshold site notices (102) of this month and last month, kept while the deadline is ahead. The website itself forbids robots; the API host (no robots rules) is the published route for reuse. Link `publiccontractsscotland.gov.uk/search/show/search_view.aspx?ID=<ref>`. | 221 | 71 |
| **eTendersNI** (Northern Ireland) | European Dynamics ePPS — the shared reader used for Lithuania / Malta: public "latest CfTs" list (~1,070, 10 a page) + each matching notice's page (CPV, value); GMT / BST times. | ~1,070 calls (49 matching opened) | 49 |

### Worldwide — live from the World Bank (not stored)

**Source:** World Bank procurement notices for World Bank–financed projects in 100+ countries. Free API, **no key**: `GET https://search.worldbank.org/api/v2/procnotices?format=json&notice_type=…&srt=noticedate&order=desc&rows=500&os=…&fl=…`; one notice: `?id=OP00482140` (includes the full `notice_text` and contact fields). Code: `backend-js/src/sources/worldbank.js`.

**Memory copy:** most of the ~428,000 notices are old awards, so the server loads only **open** notices — Invitation for Bids, Request for Expression of Interest, Invitation for Prequalification — with a future deadline (~600 across ~100 countries, ~12 requests). Reloaded every 30 minutes; nothing in the database (`/health` → `worldbank_live`).

**Languages:** ~37% of open notices are French, Portuguese or Spanish. `sources/translate.js`:
1. **Glossary (always on, free):** French/Spanish/Portuguese procurement words → English keywords before category matching (dragage → dredging, quai → quay/berth, jetée/muelle → jetty, oléoduc/conduites/tuberías → pipeline, routes/carreteras → road, eau potable → water supply, …). Port-named places (Porto Alegre, Port Moresby, Port-au-Prince, …) are removed first.
2. **Full English (optional):** with `OPENAI_API_KEY` set **and credit on the account**, titles are translated in batches and notice texts on demand (`gpt-4o-mini`, `TRANSLATE_MODEL` to change), cached in memory. If OpenAI answers "no credits", translation pauses for an hour and original-language titles are shown with a "French notice" label; matching still works through the glossary.

**Categories** come from each notice's own title (never the project name — that tagged every notice of a waterways project as "Waterway"). No sector → the dredging / marine / pipeline / shipping group (priority phrases + priority categories).

**Region values:** `World Bank` (all countries) and `World Bank: <country>` for the 100+ countries with open notices (list comes from `/tenders/facets`). City filter matches the contact address. World Bank also funds projects in India — those are separate World Bank notices, not GeM duplicates.

**Detail & how to apply:** procurement method, works/goods/consulting, project, bid reference, full notice text (HTML entities decoded), contact person, organisation, email, phone, address, website/portal found in the text; notice page `projects.worldbank.org/en/projects-operations/procurement-detail/<id>`.

**Examples:** Majunga port rehabilitation (quays), Madagascar; maritime tug with azimuth thrusters; coastal erosion control (The Gambia); new water intake on the Congo River incl. delivery pipelines (DR Congo).

---

### Middle East — live from government portals (not stored)

`sources/middleeast.js`, live source id `mideast` (one row in Admin → Sources; its Coverage shows each portal's count or "not working"). Region values `Middle East` (all) and `Middle East: <country>`. Nothing is stored: each portal's open tenders are kept in memory and reloaded every 60 minutes (never more often than 30 — the portals are slow), quickest portal first; a portal that fails keeps its last list and its error shows in Admin → Sources. Checked 28 Nov 2026 from India (Render not yet checked).

| Portal | How it is read | Open tenders (28 Nov 2026) |
|---|---|---|
| **Etimad** (Saudi Arabia, tenders.etimad.sa) | Visitor JSON API `GET /Tender/AllSupplierTendersForVisitorAsync?PageSize=24&PublishDateId=5&PageNumber=N&MultipleSearch=<word>` (`X-Requested-With: XMLHttpRequest`). Visitors get only 3 pages (72) of any list (page 4 → HTTP 400), so it is read as **one search per keyword** (≈34 Arabic + English port / marine / dredging / pipeline / tunnel … words); rows flagged `isUGRP` (another platform, don't match) are dropped; only titles containing the word are kept. Link: `/Tender/DetailsForVisitor?STenderId=…`. ~100 requests, ~10 minutes per load, **one search at a time** (parallel searches get HTTP 429 "too many requests"; a 429 waits 30 s and retries; a failed keyword is skipped, the load fails only if most fail). Arabic. | 122 (~100 in the marine sectors — many are Navy / Border Guard purchases at ports and naval bases) |
| **Monaqasat** (Qatar, monaqasat.mof.gov.qa) | Server pages `GET /TendersOnlineServices/AvailableMinistriesTenders/<page>` (20 cards each, ~13 pages). Number, subject, buyer, type, published / closing date, bid bond and document fee (QAR), link `/TendersOnlineServices/TenderDetails/<id>`. Arabic. Some of its servers leave the DigiCert intermediate certificate out of the chain (Node: UNABLE_TO_VERIFY_LEAF_SIGNATURE), so the reader supplies it (`src/scrapers/certs/digicertGlobalG2Intermediate.js`, a public certificate). | ≈235 (7 marine) |
| **Tender Board** (Bahrain, tenderboard.gov.bh) | The page's own web service: `POST /Templates/TenderBoardWebService.aspx/GetCurrentPublicTenderPageCount` then `…/GetCurrentPublicTenderByPage` (single-quoted JSON body exactly as the page sends it, session cookie, `X-Requested-With`, Referer). ~47 pages; the list also carries already-closed tenders (dropped). English. | 129 (1 marine) |
| **CAPT** (Kuwait, capt.gov.kw) | `GET /en/tenders/opening-tenders/?page=N` (5 pages, Arabic subjects). **Not working:** the site's Cloudflare bot check answers TenderIQ's server with "Just a moment…" (HTTP 403). TenderIQ does not try to get around it; the portal shows as "not working". | — |
| **Ministry of Finance** (UAE, mof.gov.ae) | `GET /en/public-finance/government-procurement/current-business-opportunities/` — one plain table of the federal government's current tenders (RFQ number, entity, title in English or Arabic, open / close date and time, link to the Digital Procurement Platform procurement.gov.ae where bids are made). Emirate-level buyers (Dubai, Abu Dhabi, DP World, AD Ports) are not on it. | 9 (0 marine) |
| **Tender Board** (Oman, etendering.tenderboard.gov.om) | `GET /product/publicDash?viewFlag=NewTenders&CTRL_STRDIRECTION=LTR&pageNo=N` (English, ~52 rows a page, ~41 pages, cookie kept between pages; past the last page the portal repeats it, so reading stops when a page adds no new rows). The table cuts titles to ~28 characters but each row carries the full title in a hidden `tendDesc` field. The list also holds old closed tenders (dropped). Search, filters and tender details need a hash made by the page script — not used; links go to the list. | 562 (17 marine: ASYAD port inspections, Asyad Shipping dry-docking, fishery harbours …) |
| **JONEPS** (Jordan, www.joneps.gov.jo) | Session page `GET /ep/invt/selectListTendInvitAL.do?menuId=EP03000000&upperMenuId=EP03020000&subMenuId=EP03020100` (cookie + `_csrf`), then the same address as a form POST with `searchStartSubmDlineDt` / `searchEndSubmDlineDt` (today … +1 year, dd/mm/yyyy), `recordCountPerPage=100`, `currentPageNo=N` (~4 pages). Row: tender no., title, buyer, type, published, deadline. Use **www.** (the bare host is very slow). Details open through the page's own form, so links go to the list. Mostly Arabic. Aqaba port work is not tendered here. | 361 (few marine) |
| **Government Procurement Administration** (Israel, mr.gov.il) | Server pages `GET /ilgstorefront/he/search/?q=%3AupdateDate%3Aarchive%3Afalse&s=TENDER&page=N` (20 notices, newest update first; ~9,000 notices including closed ones), read until 4 pages in a row have nothing still open (max 40). Card: title, publisher (buyer), publication no., procedure no., publication date, deadline (Israel time); link `/ilgstorefront/he/p/<no>`. Hebrew. Israel's ports tender on their own sites. | 179 (few marine) |
| **EKAP** (Turkey, ekapv2.kik.gov.tr) | **Not added:** its search API (`POST /b_ihalearama/api/Ihale/GetListByParameters`) answers the very first request with HTTP 429 `API_QUOTA_EXCEEDED` ("KURUM_IP_KOTASI", suggestSignIn) and the site runs a human-verification check (re-checked 28 Nov 2026). It needs a signed-in account. | — |

**Arabic titles:** matched to TenderIQ's English categories by an Arabic glossary in `sources/translate.js` (تجريف → dredging, ميناء/موانئ → port, رصيف بحري → jetty/berth, كاسر الأمواج → breakwater, خط أنابيب → pipeline, مآخذ → intake/outfall …). Arabic attaches "the / and / for" to words, so these match inside words; some phrases are read first and removed: "البحرين" (Bahrain) contains بحري, "القوات البحرية" (the Navy) → "navy" not marine works, "الوسائط البحرية" (Border Guard craft) → vessel, "النشاط" (activity) is not "لنش" (launch boat), "تعميق" is dredging only for channels / basins / ports (not wells). The list shows "Arabic notice · about: port, dredging …"; the detail shows the English keywords, document fee and bid bond. Full English titles need an OpenAI key with credit (same as the World Bank). Searching in Arabic matches the text as typed.

**Hebrew titles (Israel):** a Hebrew glossary in `sources/translate.js` (נמל → port, מזח / מרינה / מעגן → jetty, שובר גלים → breakwater, ימית → marine, חוף → coastal, צנרת → pipeline, התפלה → desalination, מנהרה → tunnel, כלונסאות → piling …). Hebrew puts "the / and / in / to / from / that" (ה ו ב ל מ ש) in front of words, so each word may carry up to two of those letters and must end there ("ימים" days ≠ "ימית" marine; "כימיים" chemical ≠ marine). "נמל תעופה" (airport) is read first and is not a port; "העמקת" is dredging only for a port / channel / basin. Arabic "حاويات" alone (Jordan's municipal garbage containers) is not cargo.

**What is listed:** every open tender of every portal (marine-sector ones first, then the newest), so "All Middle East" = the sum of the countries in the Region dropdown. **Country words:** typing a country in the search or City box ("saudi", "ksa", "qatar", "bahrain", "uae", "emirates", "oman", "kuwait", "jordan", "israel", or Arabic السعودية / قطر / البحرين / الكويت / الإمارات / الأردن, Hebrew ישראל) picks that country, and the other words stay the search ("saudi port"). With Region "All Regions", a search that names one of these countries answers from the live Middle East list (a note on the page says so), and the plain country names in the full country list (Saudi Arabia, Qatar, Bahrain, Kuwait, United Arab Emirates / UAE, Oman) are read live too.

**Spelling and cities:** country names are matched with one wrong, missing, extra or swapped letter for names of 5+ letters ("jorden", "baharain", "bahrian", "qattar", "kuwiat", "isreal"; common spellings like saudia / katar / bahrein / jordon / israil are listed too; not "oman", since "woman" is one letter away). Main cities and ports pick their country (Riyadh, Jeddah, Dammam, Jubail, Jazan, NEOM · Kuwait City, Shuwaikh, Shuaiba · Doha, Hamad Port, Ras Laffan, Mesaieed · Manama, Muharraq, Sitra · Abu Dhabi, Dubai, Sharjah, Fujairah · Muscat, Sohar, Duqm, Salalah · Amman, Aqaba, Irbid, Zarqa · Tel Aviv, Jerusalem, Haifa, Ashdod, Eilat …), and tenders naming the city (English, Arabic or Hebrew spelling) are listed first, e.g. "amman" → Jordan with the Amman airport ILS tender first.

**Loading speed (28 Nov 2026):** (1) every portal is read **in parallel** (each is a different site; Kuwait's refusal and UAE show in seconds instead of waiting behind Oman); (2) **disk cache** — after each good load the lists are saved to a small gzip file (`LIVE_CACHE_DIR`, default the system temp folder, `tenderiq-live-cache/middleeast.json.gz`, ~100 KB; **not the database**); after a restart they are shown at once (tested: 1,471 tenders 12 s after a restart, list answer 185 ms) and replaced as each portal is read again; lists older than 24 h and tenders closed since are not used. Render's free plan wipes its disk when it sleeps, so there the first load after waking is still read live; (3) **Oman** stops after 3 pages in a row with nothing open (open tenders sit in the first ~18 of ~43 pages): ~4 min → under 2 min; (4) **Etimad** skips pages 2–3 of a word whose page 1 has nothing open (every page is full of old closed matches; most words find nothing on a given day): ~100 requests → ~60; page 2 / 3 answering HTTP 400 now just ends that word. One search at a time is still needed (parallel searches get HTTP 429).

**Not added (checked 28 Nov 2026):** Dubai eSupply (its robots.txt disallows `/esop`, where the public opportunities list is), Turkey EKAP (per-IP quota HTTP 429 + human-verification, needs sign-in).

### South America — live from government portals (not stored)

`sources/southamerica.js` (live source id `southamerica`, one row in Admin → Sources; added 30 Nov 2026). Region **South America** (all) or **South America: <country>** (one portal; the plain country name works too) in the Region dropdown, with a count after each country; the World Bank's notices for these countries are shown inside the country's view (each tender once — `dedupe.js`) and no longer repeated in the World Bank group. Like Europe's national portals, **only tenders that match the company keyword list are kept** (Admin → Keywords, include / exclude); Portuguese and Spanish titles go through the Spain / Portugal entries of `europeGlossary.js`, plus a South America ignore list: town names with "Puerto" / "Porto" (Puerto Asís, Puerto Boyacá, Porto Alegre … — "puerto de …", "puerto pesquero" still count), the "Litoral Norte / Sur" regions, and renewals of licences / subscriptions / insurance. Kept in memory, reloaded every 3 hours (never more often than every 2), with a disk cache (`southamerica.json.gz`). Smart search: "south america" / "latin america", the country names, main cities and ports (São Paulo, Santos, Itajaí, Bogotá, Cartagena, Buenaventura, Montevideo, Asunción …) and the portal names (pncp, secop, compras estatales, dncp). Currencies BRL / COP / UYU / PYG are converted to USD on the page.

| Portal | How it is read | Open (30 Nov 2026) | Match the keywords |
|---|---|---|---|
| **PNCP** (Brazil) | The official public "consulta" API `pncp.gov.br/api/consulta/v1/contratacoes/proposta?dataFinal=<+1 year>&codigoModalidadeContratacao=<4,5,6,7>` (calls whose proposal period is open, 50 a page): Concorrência (works / large services) and Pregão (goods and common services incl. engineering), ~23,000 calls, ~460 requests. The API is slow (15–60 s a page, sometimes HTTP 500): 4 pages are read at a time, a page that still fails after the retries is skipped, and matching tenders are shown while the first load is still running (the dropdown shows "N so far, loading…"). Direct awards (dispensa / inexigibilidade) and accreditation calls (credenciamento) are not read. Link `pncp.gov.br/app/editais/<cnpj>/<year>/<seq>`. | ~23,000 | first full load still running at commit time |
| **SECOP II** (Colombia) | Open data on datos.gov.co (dataset `p6dx-8zbt`, Socrata API, no key, 1,000 a request): status Publicado / Abierto, offer deadline (`fecha_de_recepcion_de`) still ahead, competitive procedures only (licitación pública, selección abreviada, concurso de méritos, mínima cuantía). Direct contracting / "régimen especial" rows are not read — their "process name" is often a person's name; supplier / person columns are never asked for (`$select`). Link = the process page on community.secop.gov.co. | ~2,600 | 420 |
| **Compras Estatales** (Uruguay, ARCE) | The publications RSS `comprasestatales.gub.uy/consultas/rss` (~790 newest calls, one request); kept when "Recepción de ofertas hasta" is still ahead. | ~790 (newest) | 58 |
| **DNCP** (Paraguay) | OCDS API `contrataciones.gov.py/datos/api/v3/doc/search/processes?tender.statusDetails=En Convocatoria (Abierta)` (~950 marked open; only ~80 have a tender period still ahead). Contact points are not read. | ~80 | 1 |

**Not added yet (checked 30 Nov 2026), to try again later:** Chile — Mercado Público's API needs a registered "ticket" (an account) and its website answered 403; Peru — OECE / SEACE open-data API answered 403 from India; Ecuador — SERCOP open data did not answer from India; Argentina — COMPR.AR / CONTRAT.AR did not answer from India; Brazil's Compras.gov.br — federal calls are also published on PNCP (covered there). Ecuador, Peru and Argentina to be checked from Render after the next deploy. **Batch 2 checked (30 Nov 2026), nothing added:** Chile's open-data monthly files (`transparenciachc.blob.core.windows.net/lic-da/<yyyy-mm>.zip`) only hold tenders already closed / awarded — open calls are only in the ticket API; Guyana's NPTAB opportunities table and feed are not updated (newest deadline early 2026); Bolivia (SICOES, robots.txt 403), Venezuela (SNC), Argentina's datos.gob.ar API (HTTP 500), Ecuador and Peru again did not answer from India.

### Southeast Asia — live from government portals (not stored)

`sources/southeastasia.js` (live source id `southeastasia`, one row in Admin → Sources; added 30 Nov 2026; built like the North America module). Region **Southeast Asia** (all) or **Southeast Asia: Singapore / Philippines** (the plain country names work too), with counts; the World Bank's notices for the region's countries are shown inside it (the Philippines, Indonesia, Vietnam … — one entry per tender) and Singapore / the Philippines are no longer repeated in the World Bank group. Only tenders that match the company keyword list are kept (English titles matched directly). Reloaded every hour, disk cache `southeastasia.json.gz`. Smart search: "southeast asia" / "asean", the country names, cities (Manila, Cebu, Davao, Iloilo, Subic, Batangas, Jurong, Tuas …), "gebiz", "philgeps". Currencies SGD / PHP are converted to USD on the page.

| Portal | How it is read | Open (30 Nov 2026) | Match the keywords |
|---|---|---|---|
| **GeBIZ** (Singapore) | The public Business Opportunity listing `gebiz.gov.sg/ptn/opportunity/BOListing.xhtml` (robots.txt allows it; ~620 open). Its paging works only inside the page's own script session (JSF), so the **first page — the 10 newest calls — is read every hour** and each call is kept until it closes (GeBIZ publishes ~50 a day; the hourly reads see ~240), with the disk cache keeping them across restarts. So coverage starts from the day it was added and grows. Each call: type, document number, title, agency, published, procurement category, closing date; link `gebiz.gov.sg/ptn/opportunity/directlink.xhtml?docCode=<code>`. | 10 newest per hour (grows) | 1 on the first read |
| **PhilGEPS** (Philippines) | The public "Open Opportunities" list `notices.philgeps.gov.ph/GEPSNONPILOT/Tender/SplashOpenOpportunitiesUI.aspx`, by business category (~50 categories on 3 pages; the page's own ASP.NET form posts, like a visitor clicking each category and "Next"). Each row: published, closing, title, category, agency; link to the bid-notice abstract. This public list is small (~160 open calls) — the rest of PhilGEPS needs a login. | 159 | 32 |

### North America — live from official sources (not stored)

`sources/northamerica.js` (live source id `northamerica`, one row in Admin → Sources; added 30 Nov 2026; built like the South America module). Region **North America** (all) or **North America: United States / Canada** (the plain country names work too) in the Region dropdown, with counts. Only tenders that match the company keyword list are kept (English titles and descriptions matched directly, plus an ignore list: "Port Hope" / "Port Hueneme" / Portsmouth / Portland … town and base names, airports, "transport", "support", "reports", network / USB "ports", data / sales "pipelines", docking stations). Kept in memory, re-checked every 3 hours, disk cache `northamerica.json.gz`. Smart search: "north america", the country names, main cities and ports (Seattle, Norfolk, Houston, New Orleans, Halifax, Vancouver, Esquimalt …), "sam.gov", "canadabuys". The World Bank does not lend to the USA / Canada, so no World Bank notices here.

| Source | How it is read | Open (30 Nov 2026) | Match the keywords |
|---|---|---|---|
| **SAM.gov** (USA, federal) | The official public data extract on data.gov: `s3.amazonaws.com/falextracts/Contract Opportunities/datagov/ContractOpportunitiesFullCSV.csv` (~220 MB, every notice; no API key), streamed and parsed while it downloads, read at most twice a day. Kept: `Active` = Yes, `ResponseDeadLine` still ahead, type Solicitation / Combined Synopsis-Solicitation / Presolicitation; one entry per solicitation number (a solicitation replaces its presolicitation). Matched on the title + the NAICS industry code (construction, heavy civil, ports / harbors, ship building / repair …), not the long description (parts orders mention ports of delivery, shipping, storage). Agency + office as the buyer, place of performance as the city, link `sam.gov/opp/<NoticeId>/view`. The contact columns (names, e-mails, phones) and awardee are never read. (The SAM.gov search API needs a registered API key — not used.) | ~6,650 (one per solicitation) | ~770 (matched on title + NAICS industry) |
| **CanadaBuys** (Canada) | Open data: `canadabuys.canada.ca/opendata/pub/openTenderNotice-ouvertAvisAppelOffres.csv` (~6 MB, every open notice, English + French columns). Kept: status Open, closing date still ahead. Buyer, city / province, UNSPSC / GSIN description, link to the notice. The contact person's name, e-mail and phone columns are never read. | 866 | 299 |

**Checked and not added (30 Nov 2026):**
- **DIBBS** (US Defense Logistics Agency) — entering the site means accepting a DoD consent banner (not accepted on the user's behalf); its solicitations are military spare parts (mostly not the company's sectors).
- **New York State Contract Reporter** — notice details need a registered account.
- **Cal eProcure** (California) — answered 403.
- **OpenGov Procurement** — one portal per local government (no single list or feed); possible later per buyer.
- **MERX** (Canada) — its public open-solicitations list (3,307) is allowed by its robots.txt, but MERX is a private paid service: not added without the user's go-ahead (federal Canada is covered by CanadaBuys).
- **BC Bid** — robots.txt forbids everything.
- **Ontario Tenders Portal** (Jaggaer) — robots.txt forbids `/esop`, where the listings are.
- **Mexico ComprasMX** — the public site is an app on an internal API; no open-data feed of open calls was found (its open data is about contracts). Region list keeps Mexico for later.

### Europe — national portals, merged with TED (not stored)

`sources/europe.js` (live source id `eunational`, one row in Admin → Sources) + `sources/europeGlossary.js`. TED has every tender above the EU thresholds; these portals add the **smaller national tenders that never go to TED**. Each portal marks which of its notices are on TED and those are left out, so every tender appears once (TED's entry is the reference). Kept in memory, reloaded every 60 minutes (all portals in parallel), with a disk cache like the Middle East (`europe-national.json.gz`). Checked 28 Nov 2026 from India.

**Only tenders that match the company keyword list are kept** — every active "include" keyword in Admin → Keywords (marine ones and broad ones: building, construction, road, bridge, railway, metro, water supply, plumbing, tunnelling, piling …; re-read every 10 minutes), using the smart search (synonyms); an "exclude" keyword (cancelled, corrigendum, withdrawn) drops a tender. Titles are in French / German / Dutch / Norwegian / Finnish / Polish: `europeGlossary.js` turns their words and the tenders' CPV codes into English keywords for the matching (whole words for short / French / Norwegian words, word starts for Polish, word parts for German / Dutch / Finnish compounds; airports, street names, town names such as Bremerhaven / Båtsfjord, "transport", "Feuerwehr", "alustava", "Uniwersytet Morski" … are not read as port / weir / vessel / marine). Each tender shows "National tender · matches: <your keywords>".

| Portal | How it is read | Open national (28 Nov 2026) | Match the keywords |
|---|---|---|---|
| **BOAMP** (France) | Official open-data API, one export call: `boamp-datadila.opendatasoft.com/api/explore/v2.1/catalog/datasets/boamp/exports/json?where=datelimitereponse>=now() and nature="APPEL_OFFRE" and famille!="JOUE"` ("JOUE" = the TED notices). Title, buyer, département, deadline, descriptors, link. | 2,760 | 1,069 |
| **Öffentliche Vergabe** (Germany, oeffentlichevergabe.de) | The site's search `POST /bkmk/searches` (lots, 500 a page), national legal bases only (UVgO / VOB/A / other — EU-directive procedures go to TED); one tender per notice; CPV, city. The buyer field sometimes carries a contact's phone / e-mail after the name — only the name is kept. | 2,978 lots | 2,664 |
| **Doffin** (Norway) | The web app's search API (`api.doffin.no/webclient/api/v2/search-api/search`), all ACTIVE notices, `sentToTed` ones left out. It serves only the top 1,000 hits of a sort order, so the newest 1,000 are read newest-first and the rest oldest-first. | 266 | 104 |
| **HILMA** (Finland) | Public notice search `hankintailmoitukset.fi/search/eformnotices` with `isNationalProcurement eq true`; CPV codes; link to the notice. | 400 | 51 |
| **TenderNed** (Netherlands) | Public API `tenderned.nl/papi/tenderned-rs-tns/v2/publicaties?publicatieType=AAO&sluitingsDatumVanaf=…` (100 a page, ~29 pages — the API has no national filter), `europees` ones left out. | 154 | 54 |
| **e-Zamówienia BZP** (Poland) | `ezamowienia.gov.pl/mo-board/api/v1/notice` (below-EU-threshold notices). Every answer carries the full notice HTML (~40 KB each), so the reader asks for the company's subjects instead of everything: ~23 Polish words + 8 CPV codes, last 60 days, up to 100 per subject (~70 requests, ~6 minutes). No fixed public page per notice: links go to the board (search the BZP number). | 223 | 156 |
| **PLACSP** (Spain) | Open-data ATOM / CODICE feed `contrataciondelestado.es/sindicacion/sindicacion_643/licitacionesPerfilesContratanteCompleto3.atom` (every tender update, newest first, ~2 days / ~10 MB a file, each linking to the previous one). First load reads back 4 weeks (≤16 files — ~30 minutes, the server is slow), later loads only the newer files (the newest version of a tender wins: awarded / closed ones are removed). Kept: status PUB, future deadline, not published in the EU journal ("DOUE" = on TED). Buyers' contact e-mails / phones in the feed are not read. On 28 Nov 2026 the site refused India; from 30 Nov it answers (it rejects requests without a normal browser User-Agent). | 1,326 | 534 |
| **ANAC Pubblicità Legale** (Italy) | Public JSON API `pubblicitalegale.anticorruzione.it/api/v0/avvisi` — slow (up to ~20 s a request) with a weak notice-type filter, so ~25 Italian subject searches (dragaggio, portuale, banchina, molo, scogliera, opere marittime, ponte, galleria stradale, acquedotto, fognatura, ristrutturazione …) over the last 60 days; kept: future `dataScadenza` (calls), no `link_eform_ted`. Award notices (winners' tax codes) are dropped and never read. Acquisti in Rete (Consip) still shows a maintenance page. | 31 | 30 |
| **SIMAP** (Switzerland) | Public REST search `simap.ch/rest/publications/v2/project/project-search` (newest calls first, 20 a page, last 60 days) after a cookie check (the reader keeps the session cookie); the list has no deadline, so the publication details (`/rest/publications/v1/project/<id>/publication-details/<pubId>`) are read for tenders that match the keywords, once each (kept in memory) — `publicationTed` ones are on TED. Contact names / phones / e-mails in the details are not kept. First load ~12 minutes (~1,000 requests), later only new tenders. | 362 | 362 |
| **eTenders** (Ireland) | The portal's list `etenders.gov.ie/epps/viewCFTSAction.do?mode=search&threshold=prompt.below&d-3680175-p=N&isFTS=true&status=cft.status.tender.submission` (below-threshold calls open for submission — not on TED; 10 a page, ~35 pages; HTML table `#T01`). The site rejects requests without normal browser headers (it runs an F5 bot-defence script; no challenge was met). English titles, matched directly. | 340 | 58 |
| **udbud.dk** (Denmark) | Public search API `POST udbud.dk/soegning/public/soegeresultat` (active notices, 100 a page, ~25 pages); national = `bkSubTypeKode` "DKE…" (below threshold), the rest are EU notices with a TED number. Calls for competition with a future deadline. Danish keyword list ("København", "vejledning", "brochure" are not port / road / bridge). | 27 | 6 |
| **BASE / IMPIC open data** (Portugal) | base.gov.pt (WebKnight firewall) and diariodarepublica.pt (CloudFront 403) refuse automated access, so the official open-data file of all BASE notices of the year is used: `dados.gov.pt/api/1/datasets/contratos-publicos-portal-base-impic-anuncios-de-2012-a-2026/` → resource `anuncios<year>.json` (~66 MB, updated weekly — newest notices up to a week late; read once a day). Open = procedure / urgent notices with a future `DataLimitePropostas`; an amendment replaces its earlier notice (one entry per procedure). No "on TED" flag: above the EU thresholds (works ≥ €5.538 M, others ≥ €221 k) or "JOUE" / "Publicidade Internacional" in the title = on TED, left out. Link: the official notice PDF. Portuguese keyword list ("Porto" the city / the wine, "Porto de Mós" are not a port). | 679 | 287 |
| **Kommersannons** (Sweden) | Sweden has ~6 registered notice databases: e-Avrop and Visma TendSign forbid robots (robots.txt), Mercell / Opic sit behind a bot check; Kommersannons (Trafikverket, Stockholm, Gothenburg …) is public: `kommersannons.se/Notices/TenderNotices` (40 a page, ~19 pages; page 2+ = the page's own form POST with its token and cookie). Each notice matching the keywords is opened once (`/Notice/TenderNotice/<id>`, kept in memory): "Rättslig grund: Annan LOU" = national (kept), "Direktiv 2014/2x/EU" = on TED. Swedish keyword list (town names ending in -hamn are not ports). Partial coverage of Sweden. | 43 | 38 |
| **ANKÖ Kerndaten** (Austria) | The legally required open-data feed (BVergG 2018 "Kerndaten") of the ANKÖ platform: index `ogd.ankoe.at/api/v1/notices` (every notice, newest first) + each notice as eForms XML (`/api/v1/notices/<id>`). EVI / USP forbid robots on their search pages. National = subtype **E3** (below-threshold contract notice); EU subtypes (16 / 17 / 20) are on TED. First load: notices changed in the last 30 days (~1,300 requests, ~7 minutes), then only new / changed ones. Contact e-mails / phones in the XML are not read. Covers buyers publishing through ANKÖ (other Kerndaten feeds would add more). | 174 | 135 |
| **KIMDIS open data** (Greece) | The central procurement register's open-data API `POST cerpp.eprocurement.gov.gr/khmdhs-opendata/notice?page=N` (body: deadline window today … +179 days; 50 a page, ~150 pages, no key for reading; 404 = no more). National = `legalContext` "κάτω των ορίων" (below thresholds); "άνω των ορίων" = on TED. Cancelled / revoked notices dropped; an amendment replaces the notice it amends (one entry). If the connection drops late in the read (it did once at page 136), the pages already read are kept. Signers' names / author e-mails are never read. Greek keyword list matched on text without accents (titles are often in capitals). | 5,405 | 1,761 |
| **Věstník veřejných zakázek** (Czechia) | Public eForms API `api.vvz.nipez.cz/api/submissions/search` (calls for competition, future `lhutaNabidkyZadosti`, not cancelled / invalidated; 100 a page, ~15 pages). National = `uverejnitTed` false; the rest also go to TED. Link `vvz.nipez.cz/vyhledat-formular/<id>`. The API's user fields (owner, createdBy, updatedBy) are never read. Czech keyword list ("přístavba" = building extension, not a port; the town Most is not a bridge). NEN (nen.nipez.cz) did not answer from India. | 124 | 65 |
| **IUB open data** (Latvia) | The Procurement Monitoring Bureau's open data (CC0): one JSON file of every notice per day, `open.iub.gov.lv/data/notice/<yyyy>/<mm>/<dd-mm-yyyy>.json` (~1 MB). The last 45 days are read once (~2 minutes), later loads only new days (and the last two again). National = `procedureLegalBasis` "pil-under" / "law-9" / "mk_104" (below the EU thresholds); "pil-over" / "spsil-over" are on TED. The newest notice of a procedure counts (an amendment replaces the call, a result notice closes it). Deadline = the latest lot deadline; link = the EIS procurement page. Contact points (names, phones, e-mails) in the file are never read. Latvian keyword list ("lidosta" = airport, "Piekrastes iela" = a street). | 345 | 150 |
| **Riigihangete register** (Estonia) | The register's open data: every contract notice of a month as eForms XML, `riigihanked.riik.ee/rhr/api/public/v1/opendata/notice/<yyyy>/month/<m>/xml` (~15–30 MB; the server answers only when asked for XML, not JSON). This month and last month are read (this month again every 6 hours). National = the simplified national procedures (lihthange, väikehange, toetuse saaja ost … — eForms `oth-single`), plus other procedures whose estimated value is below the EU thresholds; the rest are on TED. A newer version of a notice replaces the older one. Link `riigihanked.riik.ee/rhr-web/#/procurement/<id>/general-info`. Contact blocks in the XML are not read. Estonian keyword list (word parts; "sildid" = signs, "Sadama tänav" = a street). | 249 | 121 |
| **CVP IS** (Lithuania) | The Central Public Procurement Information System's public "latest procurements" list `viesiejipirkimai.lt/epps/quickSearchAction.do?searchType=cftFTS&latest=true&d-3680175-p=N` (~2,000 open calls, 10 a page, newest first, session cookie; no robots.txt rules). Each call matching the keywords is opened once (`/epps/cft/prepareViewCfTWS.do?resourceId=<id>`, kept in memory): "… tarptautinio pirkimo vertės ribos: Žemiau" = below the international threshold, national (kept); "Virš" = on TED (left out); CPV codes from the page. First load reads the whole list (~4 minutes + details), later loads only until calls already seen. The old CVP IS (EU-Supply CTM, pirkimai.eviesiejipirkimai.lt) lists nothing any more. Lithuanian keyword list ("oro uostas" = airport, "kelio sąnarys" = knee joint, "žinių gilinimas" = a course; "kai" = when and words ending in -kai are ignored, Norwegian "kai" = quay; "Švyturio g." = a street). | ~1,960 open calls (all levels) | 113 below-threshold |
| **eTenders** (Malta, etenders.gov.mt) | The same European Dynamics ePPS software as Lithuania (one shared reader, `eppsPortal` in `europe.js`; columns found by their headings): public "latest CfTs" list `/epps/quickSearchAction.do?searchType=cftFTS&latest=true` (~1,650 open calls, 10 a page, newest first). Each call matching the keywords is opened once: "Above or Below EU Threshold: Below" = national (kept), "Above" = on TED; CPV codes and estimated value from the page. English titles, matched directly. | ~1,650 open calls (all levels) | 26 below-threshold |

**On the Tenders page:** Region *Europe* or a country (France, Germany, Norway, Finland, Netherlands, Poland, Spain, Italy, Switzerland, Ireland, Denmark, Portugal, Sweden, Austria, Greece, Czechia, Latvia, Estonia, Lithuania, Malta) lists the matching national tenders **first**, then TED's; one combined total and paging (`ted.js` `searchTenders` merges them; the TED part keeps TED's own paging). Search, City and Sector filters apply to both. Switching the "Europe national portals" source off in Admin → Sources shows TED only. Spain, Italy and Switzerland were added on 30 Nov 2026 (batch 1 of the rest of Europe). Ireland and Denmark were added in batch 2 (30 Nov 2026). **Belgium (publicprocurement.be) is not added:** its public page works, but the search API behind it needs a login token (the site's own sign-in service) — TenderIQ does not sign in on a portal's behalf; Belgium's EU-level tenders are on TED. **Romania (SEAP / e-licitatie.ro) is not added:** every connection to it timed out from India (30 Nov 2026) — to check again from Render. **Croatia (EOJN RH, eojn.hr) is not added:** its robots.txt forbids every page except the home page, and there is no official open-data copy of its notices (data.gov.hr only has buyers' procurement plans); Croatia's EU-level tenders are on TED. **Not added in batch 6 (30 Nov 2026), checked:** Hungary (EKR and kozbeszerzes.hu robots.txt forbid the notice pages), Slovakia (uvo.gov.sk robots.txt forbids generic robots), Bulgaria (aop.bg forbids generic robots; app.eop.bg did not answer from India), Iceland (utbodsvefur.is forbids robots), Slovenia (enarocanje.si's search sits behind reCAPTCHA — not bypassed), Cyprus (eprocurement.gov.cy rejects automated requests — not bypassed), Luxembourg (pmp.b2g.etat.lu allows robots but has no feed or open-data copy; its list is ~1,800 pages of form posts — possible later). Their EU-level tenders are all on TED.

**One entry per tender:** besides each portal's own "on TED" flag, the merged Europe and Middle East views compare tenders by normalised title (TED's "Country – CPV –" prefix, accents, punctuation and case ignored) + closing day (`sources/dedupe.js`): the same tender from two sources (two portals, a portal and the World Bank, a national portal and TED) is listed once — the first one (national before World Bank before TED); a TED notice already listed is dropped from TED's part and from the total.

## 9. Categories and priority tenders

**45 categories / sectors** (keyword rules in `services/category.service.js`, whole-word matching with plurals):

Marine & dredging — Port, Jetty, Wharf, **Quay**, Breakwater, Harbour, Dredging, Maritime, Dock, Berth, Shipping, Cargo, Vessel, Tugboat, Navigation, Lighthouse, Coastal (now also shore / coastal protection, sea walls, revetments, groynes), Waterway, Shipbuilding, Ship Repair
**Company focus list (added Nov 2026)** — **Reclamation**, **Marine Structures**, **Terminal** (container / cargo / cruise / fishing …), **Offshore**, **Piling & Foundations** (piling, marine foundations, dolphins), **Desilting** (dam / reservoir desilting, sediment removal), **Intake & Outfall** (water / cooling-water intakes, outfalls), **Tunnelling** (tunnelling, TBM, road / rail / subsea tunnels — not tunnel coolers or ovens), **Trenching**, **HDD** (horizontal directional drilling, trenchless — the bare word "HDD" is not used because GeM computer bids say "HDD 1 TB"), **Subsea Cable** (subsea / submarine cables, duct banks), **Marine Survey** (hydrographic, bathymetric, marine geotechnical), **MLD** (million litres per day plants)
Infrastructure — Road, Bridge, Railway, Construction, Electrical, **Pipeline**, Water/Plumbing, Maintenance
Other — Security, IT/Software, Consultancy, Procurement

**Priority tenders (shown first).** The team's focus is dredging, marine construction, pipelines, shipping and vessels. `services/priority.service.js` sets `tenders.is_priority` using **marine-specific phrases** on the title and name of work — e.g. dredging, jetty, wharf, harbour, breakwater, dry dock, port trust/authority, coastal protection, waterway, pipeline / pipe laying, ship repair, tug, barge, vessel, offshore, lighthouse. Loose words alone ("port", "channel", "cargo") don't count, and look-alikes are excluded (pressure vessel, marine plywood, railway berth, vessel sealing). The Tenders list and the Dashboard (recent tenders, upcoming deadlines) sort priority tenders first, then by the chosen order.

The **Pipeline** category was added for pipeline / pipe-laying tenders (previously under Water/Plumbing). **Older tenders are tagged automatically on server start** with new or widened sectors (`backfillSectorTags` in `priority.service.js`: Pipeline, Port, Coastal and all focus-list sectors) — only missing tags are added, never removed.

**Priority levels (`tenders.is_priority`, higher = listed first):** **3 = the company keyword list** (dredging, reclamation, breakwaters, marine structures, shore protection, berths, jetties, quays, wharves, port expansion, terminals, offshore marine works, piling / dolphins, desilting, intake / outfall / marine pipelines, tunnelling, TBM, trenching, HDD, subsea cables, marine surveys, MLD, **plus shipping, dock, harbour, bridge, water supply / plumbing / drainage / sewage, vessel** — `FOCUS_PATTERNS` in `priority.service.js`), **2 = other marine / shipping / pipeline** (tugs, boats, barges, lighthouses, general pipelines …), **1 = procurement** (procurement / supply / purchase / equipment — the middle of the list; it matches about a quarter of all tenders, so it is kept below the marine ones), **0 = everything else**. Every "priority first" list sorts by this value — the Tenders list (All Categories), search results (after "open first"), and the Dashboard. The buyer's own name is ignored ("…at Mumbai Port Authority", "MbPA", "Port Authority Hospital") — it says who buys, not what the work is; so are place names such as "Mazgaon Sewree Reclamation Estate" (also for sectors). Diving, salvage, marinas and waterfronts count as other marine; chemical / LPG / LNG / POL berths count as berths. Phrases are specific on purpose: no bare "port" ("4 port DVR"), "berth" (railway coach berths), "offshore platform" spares or "HDD" (hard disks); for the top level, weigh(ing) bridges, diode / rectifier bridges, USB / laptop docks and cryogenic / gas / process vessels are left out. Recomputed on server start, after each scrape and hourly. The API returns `priority_level`; the list shows a **Focus** label on level-3 tenders.

**Sector filter (Tenders page):** the dropdown starts with **"Your focus sectors"** — the 28 sectors of the company keyword list in its order (`FOCUS_SECTORS` in `category.service.js`; facets carry `focus: true` / `group`) — then **"Next priority"** (Procurement, `MIDDLE_SECTORS`), then **"Other sectors"** by count. It lists **every** sector with its count (0 when no tender has it yet) — `GET /tenders/facets`. Choosing a sector matches its keywords as **whole words** in the title, work name, scope and buyer (or a hand-added tag) — before, it matched any text containing the sector name, so "Port" also caught "support" / "transport" / "portable". The focus-list sectors are also **priority** (listed first).

**Smart search** (`services/search.service.js`, header search bar → `/tenders?search=`):
- **Topics:** each item of the company keyword list is understood as a whole — "Shore/coastal protection" searches shore protection, sea walls, revetments, groynes …; "Container/cargo/fishing/cruise terminals" any of those terminals; "Ports & port expansion", "Piling / marine foundations / dolphins", "HDD / horizontal directional drilling", "Marine geotechnical/hydrographic investigations" … Every sector name works the same way.
- **Words:** otherwise every word must appear, in any order, each with its **synonyms / abbreviations / plurals** (HDD ⇄ horizontal directional drilling, TBM ⇄ tunnel boring machine, MLD ⇄ million litres per day, jetty ⇄ jetties, wharf ⇄ wharves, harbour ⇄ harbor, tunnel ⇄ tunnelling …). Known terms match as whole words ("port" ≠ "portable"); other words match the start of a word ("ultrason" → "ultrasonic").
- **Other meanings left out:** "HDD" skips computer bids (TB / GB, SATA, SSD, servers, CCTV …) and "tunnel" skips tunnel coolers / ovens / dryers / wind tunnels — unless the wanted meaning is also clearly there.
- **Docks:** "dock" (also "dry dock", "dockyard", "drydocking") finds docks, dry docks, drydocking repairs, dockyards (e.g. "Naval Dockyard") and floating docks — whole-word "dock" alone missed those. Laptop / USB "docking stations" are left out unless the tender is clearly marine (ship, vessel, naval, harbour, port, AUV / ROV …).
- **Checked for every keyword (28 Nov 2026):** the old search (live site until the next deploy) looked for the exact text in title / work name / bid number only, so on GeM data it found **nothing** for dredging (GeM writes "Dredger", "Dredge", buyer "Dredging Corporation of India"), waterway, harbor, shipyard, port expansion, coastal / shore protection, marine structures, cable trenching, cargo / container / cruise terminal, intake pipeline, ship repair and tunnelling; the smart search finds them. Keywords with no tenders in any source at the time (quay, desilting, TBM, subsea cable / pipeline / tunnel, smart city …) correctly find none. Fewer results than the old search only where that is wanted: "hdd" (computer hard disks), "port" (report / support / transport), "bridge" (weighbridges, electronic bridges), "dock" (docking stations).
- Searches **title, work name, scope of work, buyer, issuing office, location and state**; **bid numbers** still match as typed.
- **Open tenders first:** search results list tenders whose deadline is still ahead first, then closed ones (deadline passed, or none given); within each group the usual order (marine priority, then the chosen sort). The API returns `open_total`; the page says "N open listed first, then M closed", draws a **"Closed tenders — deadline passed"** divider where they start, shows "Closed <date>" instead of "Due", and the table's Status says CLOSED (not OPEN) for closed tenders nobody has worked on. The list without a search is unchanged.
- The Tenders page shows how the search was understood ("Searching for … — any of: …"); the API returns it as `search_understood`.
- Same matching on the **UK** and **World Bank** live lists (a search there looks through all open notices, not only the default marine sectors); Europe (TED) uses TED's own full-text search.
- **Speed:** with a search or sector, the list first collects only the matching ids (one pass), sorts them, then loads the page — a rare word used to make the database walk every tender in date order (~6 s); now ~0.3–0.6 s locally.

**Admin → Keywords** (used to auto-shortlist new tenders and for "keywords only" alerts): the company's focus keywords (dredging, reclamation, marine structures, shore / coastal protection, quay, terminals, offshore, piling, dolphins, desilting, intake / outfall / marine / subsea pipelines, tunnelling, TBM, trenching, HDD, subsea cables, duct banks, hydrographic / bathymetric surveys, MLD …) are **added once at server start** to every database (`ensureCompanyKeywords` in `keyword.service.js`, priority 1; ones already present are skipped; recorded in `app_migrations` so a deleted keyword doesn't come back; a second batch adds shipping, dock, harbour, bridge, water supply, plumbing, vessel — **not** "procurement", which would auto-shortlist about a quarter of all new tenders). Keyword matching now uses the smart search (whole words, synonyms, other meanings left out), and **every keyword that isn't "exclude" counts** — keywords added on the Keywords page are saved as "scope" and were ignored by the old check.

---

## 10. Frontend (web app)

- **Routing** (`App.jsx`): `/login`, `/register`, `/dashboard`, `/tenders`, `/tenders/:id`, `/shortlisted`, `/tender-notes`, `/tender-notes/:id`, `/alerts`, `/settings`, `/admin/sources|keywords|templates|users|audit-log`.
- **Layout** (`components/layout/app-layout.jsx`): navy sidebar (Dashboard, Tenders, Shortlisted, Tender Notes, Alerts; **Admin section — shown to admins only**; Settings, Support), header search (× to clear, search button, Enter), alert bell with unread count, profile menu.
- **API client** (`lib/api.js`): uses `VITE_API_URL` if set, otherwise the live Render API; adds the JWT; on 401 signs out.
- **Design**: classic & simple — navy, white and warm grey; serif page titles (Source Serif); no gold accents; urgency shown with words ("Today", "2 days left") rather than red. Favicon: white briefcase on navy.
- **Responsive**: phone, tablet, laptop and desktop layouts — collapsible sidebar (menu button below 1024 px), stacked cards on phones, no sideways scrolling on any page (checked at 375, 768, 1024, 1280 and 1600 px). **Admin tables** (Sources, Users, Audit Log) show extra columns only when the content area beside the sidebar has room — Tailwind breakpoints count the whole screen, so with the 256 px sidebar a column marked `lg` would not fit; such columns use `xl` / `2xl`. Information from hidden columns moves elsewhere (Users: email, status and role under the name on phones; Audit Log: user under the time, entity type under the action, IP address in the row details). The **Actions** column is pinned to the right edge (`sticky right-0`), so its buttons are always visible.
- **Back to the same list:** the Tenders page keeps its whole state in the address (`search`, `country`, `city`, `category`, `status`, `source_id`, `state`, dates, `min_value` / `max_value`, `sort_by` / `sort_order`, `page`), so the browser's Back button and a refresh bring back the same results. The scroll position is remembered per list address (sessionStorage) and restored on return. Opening a tender from the list remembers that list: the tender page's button reads **"Back to results for “<search>”"** (or "Back to results") and returns to the same page, filters and scroll spot; a tender opened another way (Dashboard, link) shows "Back to Tenders". A tender always opens at the top.
- **Place: "Mumbai, India"** — the Tenders list (Region column on wide screens, a place line on cards) shows the city with the country when it is known. Stored tenders: the source's own city (Mumbai Port, Vizag, VOC …), else the first Indian city / port town named in the tender — its title, work and scope first, then its office / buyer name ("Power Department Delhi") — from a list of ~200 cities and port towns with old names mapped (Bombay → Mumbai, Vizag → Visakhapatnam, Deendayal Port → Kandla …), `services/place.service.js`. GeM listings carry no place, so most GeM tenders show just "India" (about 4% name a city). Live Europe / UK / World Bank tenders show their own city. The tender page's Location reads city, state, country, each once ("Mumbai, Maharashtra, India").
- **Refresh button (Tenders page and Dashboard, top right; shared `useRefreshAll` hook + `RefreshAllButton`).** On the Dashboard it sits after "GeM Now" and "Scrape Now" (kept: Scrape Now starts the same all-sources fetch without showing progress). Admins: fetches new tenders from **every active source** (GeM, CPPP, eTenders, ports, state portals, KPPP …) — the same run as the hourly job (`POST /sources/scrape-all`) — and follows it (`GET /sources/scrape-all/status`: running, which source, done / total, new tenders since it started). The list and filters reload whenever new tenders arrive and once more at the end, with a message "All sources refreshed — N new tenders". While it runs the button reads "Refreshing…" with "7/32 · Mumbai Port Authority · 12 new" under it; opening the page during a run (also the hourly one) shows that progress. Only one all-sources run happens at a time: a second request joins the running one. Other users (and the live Europe / UK / World Bank views): the button reloads the list.
- **Money**: lists use `formatCurrency`; the Documents tab shows bid terms in **INR** exactly as in the bid.

---

## 11. Features by page

| Page | What it does |
|---|---|
| **Sign in / Create account** | Premium two-panel sign-in & registration. Demo quick-login buttons appear **only in local development** (compiled out of production builds). |
| **Dashboard** | Classic cards: Total tenders (India stored + Europe, UK, World Bank and Middle East live, with the breakdown "India · Europe · UK · World Bank · Middle East (live)"; + added today), Shortlisted, Pending review, Closing soon. Upcoming deadlines (priority first, "Today / N days left"), Tenders per month chart, **5 recent tenders** (priority first). Buttons: Refresh, **GeM Now** (fetch newest GeM bids), **Scrape Now** (all sources). Live label + auto refresh. |
| **Tenders** | Full list with advanced filters (region — all countries, sector/category, value range, dates, status, source), density options, columns, CSV export, sorting, paging; **star to shortlist / unshortlist**; priority tenders first; live auto refresh. **Region → "Europe — live from TED"** (All Europe or one of 31 countries) **"United Kingdom — live from Find a Tender"** (All UK, England, Scotland, Wales, Northern Ireland) and **"Worldwide — live from the World Bank"** (All World Bank countries + ~100 countries) show open tenders live, with a **City** filter and a "Live from …" note; rows show city, country/nation, "Live", the source and the notice language ("French notice" / "Translated from French"). |
| **Tender detail** | Overview, **Documents**, Notes, History tabs; shortlist, download, fetch from source, infographic, tags, assignee, comments. **Live tenders (TED, Find a Tender, World Bank):** Overview (plus Project, Language, Original title/text for World Bank), Documents (official notice + buyer's documents/submission links) and **How to apply** (deadline, Submit online, steps, buyer contact); shortlist/notes/history hidden because nothing is stored. |
| **Shortlisted** | All shortlisted tenders with value and days left; sort (closing soonest / newest / highest value); remove from shortlist; paging. |
| **Tender Notes** | AI-generated tender notes from templates; edit and export. |
| **Alerts** | Today's new tenders (matching my alerts / all, by category), alert feed (All / Unread / New tenders / Closing soon), mark read, delete, mark all read; link to notification settings. |
| **Settings** | Account details; **notification settings** (new tender alerts, closing-soon alerts with 1/3/7-day reminder, keywords-only, categories, browser notifications). |
| **Admin** | Sources — one table: GeM, port trusts (eTenders), CPPP, IREPS (edit, activate, scrape, history, delete) **plus the live sources TED, Find a Tender and World Bank** (adapter TED/FTS/WORLDBANK, website, Active/Inactive/Busy/Loading, last checked, success rate, "Europe/United Kingdom/Worldwide · live, not stored · N open") with the same buttons: **Edit** (sync interval 2–60 min, on/off), **Deactivate / Activate** (off = stops syncing, hides its region in Tenders, leaves the totals) and **▶ Sync now**, plus **Open tenders**. Success rate is shown as the API's percentage. Keywords, Templates, Users (roles), Audit log. |

---

## 12. Alerts and notifications

- Users switch alerts on in **Settings → Notification settings** (or the banner on the Alerts page).
- **New tender alerts** — checked every 15 minutes; up to 10 single alerts per check, then one digest alert.
- **Closing-soon alerts** — every morning at 8 AM, 1/3/7 days before the deadline (user's choice).
- Filters: only tenders matching team keywords, and/or chosen categories.
- **Bell** in the header shows unread count; **browser notifications** pop up while TenderIQ is open (after the browser grants permission).

---

## 13. Tender documents (Documents tab)

For GeM tenders, the first view of the Documents tab downloads the official **GeM bid PDF** (via the relay in production) and parses it:
- **Documents you must submit** (e.g. experience criteria, turnover, OEM authorisation)
- **Bid terms** — EMD, estimated value, ePBG %, ePBG duration, minimum turnover, years of experience, MSE / startup relaxations, page count
- **Attachments** — buyer's files (scope of work, BOQ), terms & conditions, the bid document itself — each with an Open link

Results are cached for 24 hours (**Re-fetch** refreshes). The API always answers within ~20 s: if GeM is slow it returns what it has and keeps loading in the background. The frontend waits up to 90 s (free server wake-up), retries once on a dropped connection, and shows a clear message instead of "Network Error".

---

## 14. Authentication and roles

- Email + password; passwords stored as **bcrypt hashes**.
- **Login lives in HttpOnly cookies, not in JavaScript:** `tiq_access` (short-lived access token, `JWT_ACCESS_TOKEN_EXPIRE_MINUTES`) and `tiq_refresh` (7 days, only sent to `/api/v1/auth`), both `HttpOnly`, `Secure` on HTTPS, `SameSite=Strict`. The site keeps only the user's profile (name, role) for display and re-checks it with `/auth/me`. When the access cookie expires the site renews it quietly via `/auth/refresh`.
- **Server-side sessions:** each sign-in creates a `user_sessions` row; every request checks the session is still valid. **Log out ends the session on the server** — a copied cookie stops working. Password change, deactivation and rejection end all of a user's sessions.
- **Request-forgery protection:** cookie requests that change data must carry `X-Requested-With: TenderIQ` (the site's API helper always sends it; a form on another website can't). Scripts may still use `Authorization: Bearer <token>`.
- **Sign-up approval:** a new sign-up is **pending** — it cannot sign in ("Your account is waiting for approval"), admins get an in-app alert, and approve (choosing the role) or reject it in **Admin → Users** ("Waiting for approval" filter, Approve / Reject buttons). `SIGNUP_AUTO_APPROVE_DOMAINS` (e.g. `meka.com`) approves company emails automatically; empty = everyone waits. Existing accounts are unaffected.
- **Admins are told about every new account** — self sign-up (pending or auto-approved) or created by an admin: an **in-app alert** for every active admin (bell + Alerts page, label "Sign-up · needs approval" / "New account", with name, email and user ID; clicking it opens Admin → Users; the admin who created the account isn't alerted). Sent in the background — sign-up stays fast. Code: `account.service.js` → `notifyAdminsOfNewAccount`. **Email alerts for new accounts are planned for later** (they need the `SMTP_*` settings: a mail account user + App password).
- The JWT secret is generated by Render.
- Roles: **admin**, **manager**, **analyst**, **viewer**. The Admin section (sources, keywords, templates, users, audit log) is for admin; scraping and source buttons need admin.
- **Viewers are read-only.** Shortlisting, tags, comments, editing tenders, fetching details from the source and generating/editing AI notes need analyst, manager or admin; "extract costs" needs manager or admin. The web pages hide those buttons for viewers.
- **Admin area is for admins only.** Non-admins (viewer, analyst, manager) don't see the sidebar's Admin section (Sources, Keywords, Templates, Users, Audit Log) or the dashboard's GeM Now / Scrape Now buttons; opening an `/admin/...` address shows "This area is for administrators only", and the API refuses those routes (403).
- **Password rule (enforced by the server):** at least 8 characters with a letter and a number, max 128, common passwords (password123, 12345678, …) refused — for sign-up and when an admin creates or changes a password.
- **Login protection:** 5 wrong passwords for an email from one network → that email is locked there for 15 minutes; sign-in/sign-up limited to 30 attempts per 15 minutes per IP; failed logins are written to the audit log.
- Demo accounts exist only in the local database (`*@tenderiq.com` / `*@tenderiq.local`); they were **not** copied to the cloud, and production builds hide the demo buttons.

---

## 15. Configuration (environment variables)

Values are never committed. Templates with names only: `backend-js/.env.example`, `frontend-react/.env.example`.

### Backend (local `.env` / Render Environment)
| Name | Purpose |
|---|---|
| `DATABASE_URL` | MySQL/TiDB connection string (`mysql://…/tenderiq?ssl=true` in production) |
| `DB_SSL`, `DB_CONNECTION_LIMIT` | TLS on for TiDB; pool size (5 on Render) |
| `JWT_SECRET_KEY`, `JWT_ALGORITHM`, `JWT_ACCESS_TOKEN_EXPIRE_MINUTES`, `JWT_REFRESH_TOKEN_EXPIRE_DAYS` | Login tokens |
| `CORS_ORIGINS` | Allowed site addresses (comma-separated) — the Vercel site and `http://localhost:5173` |
| `APP_NAME`, `APP_URL`, `PORT`, `DEBUG`, `NODE_ENV`, `NODE_VERSION` | App basics (Node 22 on Render) |
| `LLM_PROVIDER`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OLLAMA_BASE_URL` | AI tender notes (optional) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Email (optional) |
| `GOOGLE_CLIENT_ID/SECRET`, `MICROSOFT_CLIENT_ID/SECRET` | OAuth sign-in (optional) |
| `GEM_SYNC_MINUTES` | Minutes between GeM syncs (default 5) |
| `SIGNUP_AUTO_APPROVE_DOMAINS` | Company email domains approved automatically at sign-up (comma list, e.g. `meka.com`); empty = every sign-up waits for an admin |
| `TRUST_PROXY_HOPS` | Proxies in front of the API for the real client IP (rate limits): 1 locally / Render only, **2 in production** (Vercel forwarding + Render) |
| `LIVE_SYNC_MINUTES` | Minutes between background refreshes of the live sources — TED, Find a Tender, World Bank (default 5, min 2; faster gets rate-limited) |
| `KEEP_AWAKE` | Render only; `false` lets the free server sleep (stops live sync) |
| `GEM_PROXY_URL`, `GEM_PROXY_KEY` | **Render only** — GeM relay address and shared key. Leave empty locally. |
| `TRANSLATE_MODEL` | Optional OpenAI model for translating World Bank notices (default `gpt-4o-mini`; uses `OPENAI_API_KEY`) |

`RENDER_EXTERNAL_URL` is set by Render automatically (used for keep-awake).

### Frontend
| Name | Where | Purpose |
|---|---|---|
| `VITE_API_URL` | optional | Only a **path** is used (default `/api/v1`); full addresses are ignored so login cookies stay first-party. Locally Vite forwards `/api/v1` to `localhost:8000`; on Vercel `vercel.json` forwards it to Render. |
| `GEM_PROXY_KEY` | **Vercel** Environment Variables (not a `VITE_` variable) | Same value as on Render; protects the relay function |

---

## 16. Running locally

Prerequisites: Node.js 20+ (22 recommended), XAMPP (MySQL) running, a `tenderiq` database.

```powershell
# Backend (API on http://localhost:8000)
cd D:\tenderiq-main\tenderiq-main\backend-js
npm install
npm run migrate        # first time: create tables
npm run seed           # optional: demo users + sources
npm run dev            # auto-restarts on file changes

# Frontend (web app on http://localhost:5173)
cd D:\tenderiq-main\tenderiq-main\frontend-react
npm install
npm run dev
```

- `backend-js/.env` → `DATABASE_URL=mysql://root:@localhost:3306/tenderiq` (XAMPP), plus the other names from `.env.example`.
- `frontend-react/.env` → `VITE_API_URL=http://localhost:8000/api/v1`.
- Locally, GeM is called directly (no relay needed in India); the demo login buttons are shown.
- Optional full GeM import: `npm run import:gem`.

---

## 17. Deployment (free tier)

Full click-by-click guide: **`DEPLOY.md`**. Summary:

1. **Database — TiDB Cloud Starter**: create cluster → database `tenderiq` → connection string ending in `/tenderiq?ssl=true` (not `/sys`). Run `npm run migrate` and `npm run copy-data` from your computer against it (copy-data copies XAMPP data, skipping demo accounts). Never regenerate the TiDB password without updating Render.
2. **Backend — Render**: New Blueprint from the GitHub repo (`render.yaml`): service `tenderiq-api`, free plan, Singapore, root `tenderiq-main/backend-js`, build `npm ci`, start `npm start`, health check `/health`. Enter `DATABASE_URL`, `CORS_ORIGINS`, `APP_URL`, `GEM_PROXY_KEY` (+ optional keys). `GEM_PROXY_URL` comes from the blueprint.
3. **Frontend — Vercel**: import the repo, root directory `tenderiq-main/frontend-react` (framework Vite). Add `GEM_PROXY_KEY` (same value as Render) and redeploy. Functions run in Mumbai (`regions: ["bom1"]` in `vercel.json`).
4. **Admin account**: `npm run create-admin` (or `make-admin` for an existing user) against the cloud DB.

**Free-tier notes:** Render free web services sleep after 15 minutes without requests — the API pings itself every 10 minutes to stay awake (~744 of Render's 750 free hours/month, so keep only one free Render service). Vercel Hobby allows functions in one chosen region (Mumbai here).

**Deploying changes:** commit and `git push origin main` → Vercel and Render redeploy in about 1–2 minutes. After deploy, hard-refresh the site (Ctrl+Shift+R).

---

## 18. Admin scripts

Run from `tenderiq-main/backend-js` (they use `DATABASE_URL` from `.env`, or one you set in the terminal):

| Command | Does |
|---|---|
| `npm run migrate` | Create tables, columns and indexes |
| `npm run seed` | Demo users and tender sources (local only) |
| `npm run db-check` | Tests the connection and prints a plain-English RESULT (warns if pointed at a system DB like `sys`) |
| `npm run copy-data` | Copies local XAMPP data to the cloud DB (skips demo accounts) |
| `npm run create-admin` | Creates a new admin account (hidden password prompt) |
| `npm run make-admin` | Makes an existing user an admin |
| `npm run set-password` | Resets a forgotten password (hidden prompt) |
| `npm run import:gem` | Full GeM import (long) |

Password rule (scripts and sign-up): at least 8 characters with a letter and a number.

---

## 19. Security

**Hardening done (batch 1):**
- Rate limits (`src/middleware/security.js`, no extra packages): 30 sign-in/sign-up attempts per 15 min per IP, 600 API requests per minute per IP, plus the per-email login lockout above.
- Server-side password rule; neutral sign-up message (doesn't confirm which emails have accounts).
- Viewers read-only on the server (403) and in the UI.
- Errors: no internal error text in responses (logged on the server instead); malformed JSON → 400; unknown addresses → JSON 404; `X-Powered-By` removed.
- Security headers — API: `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, HSTS, `Content-Security-Policy: default-src 'none'`, `Permissions-Policy`. Website (`vercel.json`): the same family plus a Content-Security-Policy allowing only the site itself, Google Fonts and the Render API (sample pages under `/samples` excluded).
- Public `/health` shows status only; details moved to admin-only `/api/v1/admin/system-health`.

**Website packages (2 Dec 2026, step 105):** react-router 7.18.7 and zod 4.6.7 — website `npm audit` 0 vulnerabilities.

**Dependency updates (batch 2):** backend 26 → 3 known vulnerabilities (0 critical, 0 high): safe fixes plus major upgrades zod 4, openai 7, nodemailer 10, node-cron 4, puppeteer-core 25 (code switched to `ZodError.issues`). The 3 left are moderate (exceljs's uuid — npm's only fix is a downgrade; qs inside Express). Frontend 18 → 5: the remaining vite/esbuild issues affect only the local dev server (not the built site); zod 3 only validates forms in the browser (the server re-checks with zod 4); the react-router open-redirect needs user-controlled links, which TenderIQ doesn't build. Upgrading Vite 5→8, React Router 6→7 and frontend zod is a separate, larger task. Run `npm audit` in both folders every month.

**Sign-up approval + cookie login (batch 3):** pending sign-ups approved by admins; HttpOnly cookie login with server-side sessions, real logout, quiet refresh and request-forgery header; API reached on the site's own address (Vercel / Vite forwarding). Tested end to end (21 checks: cookie flags, no token in responses or storage, forgery block, refresh, logout revoking copied cookies, pending / approve / reject, password change ending sessions).

**Uploads (#10):** template uploads accept only real Word files — `.docx` name, Word / zip content type, and the file must start like a `.docx` (ZIP signature), so renamed programs or web pages are refused; **10 MB** max, one file per request. Files are saved under a random name in `uploads/templates` (the uploader's file name is only used as the display name). There is **no public `/uploads` address any more** — files are downloaded through `GET /api/v1/templates/:id/file`, which needs a signed-in user, and only files inside `uploads/templates` can be sent. The server's file path is no longer included in API answers (`has_file` instead). Refused uploads are deleted straight away; deleting a template deletes its file. The Templates page checks type and size before uploading, shows the reason when a file is refused, and has a Download button. Tested end to end (16 checks). Note: Render's disk is temporary — uploaded template files disappear on redeploy (database rows stay).

**Audit trail (#12):** every successful change made through the API is recorded by one middleware (`src/middleware/auditTrail.js`, mounted on `/api/v1`): users (create, update, role change), sign-up requests / approvals / rejections, sources (add, edit, delete, Scrape now, Scrape all), live sources (settings, Sync now), keywords, templates (create, upload, edit, delete), tenders (edit, shortlist, tags, comments, fetch details), tender notes (generate, edit, export) and alert settings. Sign-in, sign-out, failed sign-in, locked-out sign-in and sign-in refused for a pending / rejected / deactivated account are recorded in the auth routes. Only successful requests are recorded, after the answer is sent (never slows or breaks a request). **Passwords, tokens, secrets and keys are never stored** — only "(changed)"; long texts are shortened; each entry is capped at ~4 KB. Fixed: failed sign-ins were never saved (the table needs an entity id and they had none). **Readable IDs in the Audit Log:** each entry shows who did it with their user ID (`TenderIQ Admin · USR-0001`) and an **Item** column naming what it was done to — `USR-0003 · Amit Patel`, a tender's reference + title, a template / keyword / source name, "Europe (TED)"; deleted items keep the name from their earlier entries, marked "(deleted)". The full ID is on hover and in the row details; CSV export has User ID, Item and Item ID columns; the User filter lists `USR-0001 · Name`. **Audit Log page:** plain-English action names, "Sign-in & sign-up" and "Live source" categories, date filters that work, and **Export** to CSV (current filters, up to 5,000 rows; spreadsheet-formula-safe). Tested end to end (14 checks). Marking alerts as read is not recorded (too noisy).

**Still to do:** monitoring alerts (planned: in-app + email; needs SMTP user + App password); backup / key-rotation checklist.


- `.gitignore` excludes every `.env`, `.env.*`, `*.env` (except `.env.example`), keys, zips, local backups and `.claude/`. Every push was checked for secrets.
- The production database password was removed from the code; all secrets are environment variables.
- Production builds don't contain the demo accounts or their passwords.
- CORS allows only the Vercel site and localhost.
- The GeM relay serves **only callers with `GEM_PROXY_KEY`** and **only GeM hosts** (other sites are refused), and is limited to GET/POST.
- Passwords are bcrypt-hashed; admin scripts hide password input.

---

## 20. Operations and troubleshooting

| Symptom | Check / fix |
|---|---|
| Site shows old data / no "Live" label | `https://tenderiq-api-emx0.onrender.com/health` → `gem_sync`. `last_read: 0` or `last_error` → relay problem: check `GEM_PROXY_KEY` is identical on Vercel and Render and `GEM_PROXY_URL` is set on Render. |
| `gem_sync.last_error: ECONNREFUSED` | Render is calling GeM directly — relay settings missing. |
| First page load very slow | Render was asleep (wakes in ~50 s); keep-awake should prevent this. |
| Documents tab error | Shows a clear message; click Refresh. If persistent, check the relay as above. |
| Login fails on live site | Use your real admin email; reset with `npm run set-password` against the cloud DB. Demo accounts don't exist online. |
| CORS error in browser console | Add the site address to `CORS_ORIGINS` on Render. |
| Render build fails on `npm ci` | `package.json` and `package-lock.json` out of sync — run `npm install` locally and commit both. |
| "CREATE command denied" on TiDB | Connection string ends in `/sys` — change to `/tenderiq?ssl=true`. |
| Local API keeps restarting | `npm run dev` restarts on file changes (normal while editing). |

| Europe list says "TED is busy" | TED rate limit — wait a minute; repeat views come from the 10-minute cache. |
| Render build fails after a dependency update | Check Node is 22.12+ (`NODE_VERSION` in Render) and that `package.json` and `package-lock.json` were committed together (`npm ci` needs both in sync). |
| Signed out on every page load (live site) | The site must call the API on its own address: check `vercel.json` has the `/api/v1/:path*` rewrite to Render and the browser isn't using an old cached version (Ctrl+Shift+R). |
| New user says "waiting for approval" | Approve them in Admin → Users → Waiting for approval (or set `SIGNUP_AUTO_APPROVE_DOMAINS` for company emails). |
| Rate limits hit everyone at once on the live site | Set `TRUST_PROXY_HOPS=2` on Render (Vercel + Render are both in front). |
| Signed out about 15–30 minutes after signing in | The quiet renewal (`/auth/refresh`) must succeed: the site sends `{}` as its body (a bare `null` is refused with 400). Check the browser's network tab for `/auth/refresh`. |
| "Add keyword" fails with a server error | Older databases had no `keywords.priority` column. The API adds it at start-up (`account.service.js` → `ensureSchema`); restart the API once. |
| Audit Log shows nothing for an action | Only successful changes are recorded, and reading pages isn't recorded. Entries made in the same second can appear in any order. |
| A search finds nothing | The Tenders page shows how the search was understood. All words must appear (synonyms count); try fewer words or a list item ("Marine structures"). Bid numbers match as typed. |
| A new sector shows (0) | No stored tender has that sector yet — counts grow as matching tenders are imported (older ones are tagged at server start). |
| Template upload refused | Only real Word `.docx` files up to 10 MB are accepted (the message says which rule failed). |
| "Too many failed sign-in attempts" | 5 wrong passwords for that email from your network — wait 15 minutes (or restart the API, which clears the counters). |
| Viewer gets "Insufficient permissions" | Viewers are read-only — an admin can change the role in Admin → Users. |
| Need sync details (counts, errors) | `/health` is status-only now — use `/api/v1/admin/system-health` while signed in as admin. |
| UK list says "UK tenders are loading" | First load after a server start (~1 minute) — try again; `/health` → `uk_live.status` shows `ready` when done. |
| World Bank titles stay in French/Spanish | OpenAI translation is off or paused — `/health` → `translation.paused_reason` (e.g. no credits). Add credit to the OpenAI account or set `OPENAI_API_KEY`; matching works without it. |
| Europe list fails on the live site only | Render may not reach TED — add `api.ted.europa.eu` to the relay's allowed hosts and route TED calls through it. |

Quick checks: `GET /health` (API + sync), `https://tenderiq-theta.vercel.app/api/gem-check` (can Mumbai reach GeM?).

---

## 21. Project history — what was done, step by step

1. **Got it running locally** — fixed backend issues, freed busy ports, made the Vite dev server reachable in the browser.
2. **Sign-in & create-account pages** — premium, responsive design.
3. **TypeScript → JavaScript** — converted all `.tsx` files to `.jsx` with the same code.
4. **Data source investigation** — explained where tender data comes from (portal scrapers); an attempted scraper change was reverted on request.
5. **All-India GeM import** — GeM search API with CSRF session, up to 5,000 pages, incremental by date; **only tenders matching the existing categories** are kept (no new categories).
6. **Region filter** — lists all countries.
7. **UI redesign** — several sample themes, then the chosen **classic, simple, premium** theme.
8. **Performance** — deferred-join paging, sortable title column and indexes, monthly trend computed in SQL (list loads went from ~3 s to fast).
9. **GitHub** — pushed to `aniket7334/TenderIQ` with all secrets excluded.
10. **Favicon** updated to the TenderIQ logo.
11. **GeM Now button** next to Scrape Now (fetch only the newest GeM bids).
12. **Header search** — clear (×), search button, Enter to search.
13. **Documents tab** — parses the GeM bid PDF into required documents, bid terms and attachments.
14. **Responsive** — mobile, tablet and desktop.
15. **Alerts & notifications** — new-tender and closing-soon alerts, today's tenders, bell, browser notifications.
16. **Free deployment** — Vercel + Render + TiDB Cloud; fixed TiDB quirks, the `npm ci` lockfile issue, Vercel variable rules; admin scripts (`db-check`, `copy-data`, `create-admin`, `make-admin`, `set-password`).
17. **Classic UI clean-up** — removed the gold accent everywhere, simpler dashboard without red, **5 recent tenders**, dashboard samples (A classic cards — chosen, B ledger table, C focus + summary).
18. **Documents "Network Error" fix** — longer wait, retry, background GeM loading.
19. **Live GeM data** — 5-minute sync, catch-up after restart, keep-awake, live page refresh and "Live" label, many sync-efficiency fixes (IST dates, future-dated bids, page-1-only fallbacks, time limit).
20. **GeM relay** — discovered GeM blocks Render (Singapore); added the key-protected Vercel function in **Mumbai**; live site started receiving new tenders (hundreds added on the first syncs).
21. **Shortlisted tab** — sidebar link + page; star toggles shortlist on the Tenders list.
22. **Settings page** — notification settings moved from Alerts to Settings; Settings buttons now work; the user's real name shows in the header.
23. **Priority tenders first** — dredging, marine construction, pipelines, shipping & vessels at the top of the Tenders list and Dashboard; new **Pipeline** category.
24. **Project documentation** — this file; kept up to date with every change.
25. **Europe tenders, live from TED** — Region filter gets "Europe — live from TED" (All Europe + 31 countries) and a City filter; the Tenders tab and tender page show TED tenders live with Documents and **How to apply**, **nothing stored**; categories mapped to CPV codes; opens on the marine/dredging/pipeline group.
26. **Europe totals without storage** — Dashboard Total tenders includes the live Europe count ("India · Europe (live)"); Region shows All Europe (N) and Sector shows the live total for the Europe view / chosen sector.
27. **TED in the Sources tab** — TED listed as a row in Admin → Sources next to GeM (Active, last checked, success rate, open tenders; Check now / Open Europe tenders). Fixed the Success Rate column showing 5000% (it multiplied a percentage by 100).
28. **United Kingdom, live from Find a Tender** — Region group "United Kingdom — live from Find a Tender" (All UK + 4 nations), City filter, tender page with Documents and How to apply, UK in Dashboard total, Find a Tender row in Sources; UK tenders kept in server memory (refreshed every 30 min), never in the database; live sources now go through `src/sources/index.js`.
29. **Worldwide, live from the World Bank** — Region group "Worldwide — live from the World Bank" (all + ~100 countries), ~600 open notices kept in memory (30-min refresh), French/Spanish/Portuguese matched through a built-in glossary and translated with OpenAI when credit is available (paused automatically otherwise), Overview/Documents (full notice text)/How to apply (contact person, email, phone), World Bank in Dashboard total and Sources.
30. **Region list clean-up** — removed the empty "United Nations" option (UNGM blocks automated access, so there is no UN source); `/health` reports TED reachability (`ted_live`).
31. **Live sync every 5 minutes for Europe, UK and World Bank** — background refresh like GeM (`LIVE_SYNC_MINUTES`): TED default view, Find a Tender changes, World Bank newest notices (+ full reload every 2 h); Tenders page re-checks every minute in live regions with a "Live · <source> synced x min ago" label and new-tender messages. Every 1 minute was avoided because TED and Find a Tender rate-limit (HTTP 429).
32. **Edit / Deactivate / Sync now for live sources** — TED, Find a Tender and World Bank rows in Admin → Sources get the same buttons as the scraped sources; settings saved in `live_source_settings`; deactivated sources stop syncing, disappear from the Region list and totals.
33. **Security hardening (batch 1)** — login lockout + rate limits, server-side password rule, neutral sign-up message, read-only viewers, no internal error details, clean 400/404, status-only public `/health` (details admin-only), security headers on the API and the website.
34. **Security: dependency updates (batch 2)** — backend vulnerabilities 26 → 3 moderate (critical and all high fixed; zod 4, openai 7, nodemailer 10, node-cron 4, puppeteer-core 25), frontend 18 → 5 (dev-server / browser-only); Node 22.12+ required; tested API flows, GeM sync, OpenAI path, frontend build and `npm ci`.
35. **Security: sign-up approval + cookie login (batch 3)** — pending sign-ups approved / rejected by admins (alert to admins, filter, role on approval, optional auto-approved domains); login moved from localStorage to HttpOnly cookies with server-side sessions, real logout, quiet refresh and a request-forgery header; API reached through the site's own address (Vercel rewrite / Vite proxy).
36. **Admin section for admins only** — sidebar Admin section, GeM Now / Scrape Now and `/admin/...` pages limited to admins (the old check never matched, so everyone saw the section); dashboard figures opened to every signed-in user (viewers used to get "Insufficient permissions").
37. **Security: upload limits + private files (#10)** — template uploads limited to real `.docx` files up to 10 MB with random file names; public `/uploads` removed, signed-in download via `/templates/:id/file`; multer upgraded to 2; Templates page shows refusal reasons and a Download button. Also fixed the quiet sign-in renewal (it sent `null` and got 400, signing users out after the access cookie expired).
38. **Security: audit trail (#12)** — every successful change recorded centrally (who, what, IP; secrets never stored), sign-in / sign-out / failed / locked-out / refused sign-ins recorded (failed sign-ins were silently lost before), Audit Log page with readable actions, working date filters and CSV export.
39. **Keyword fix** — "Add keyword" failed on databases without a `keywords.priority` column (the code saves a priority 1–5); the API now adds the column at start-up (default 3).
40. **Readable user IDs + named items in the Audit Log** — every user has a unique `USR-0001`-style ID (Users page, Audit Log, sign-in profile); Audit Log shows the name of the item acted on instead of a raw ID; creations now record the new item's ID.
41. **New-account notifications to admins** — every new account (sign-up pending / auto-approved / created by an admin) sends an in-app alert to all admins; the Alerts page labels them and opens Admin → Users. Email alerts to follow later.
42. **Responsive check of every page** — all pages checked at 5 screen sizes; fixed the admin tables whose Actions / columns were off-screen on phones, tablets and laptops (Sources, Users, Audit Log), the cramped role dropdown and the Settings reminder line.
43. **Company keyword list: sectors, search and keywords** — 14 new sectors in the filter + widened Port / Coastal / Pipeline (whole-word sector matching, all sectors listed, older tenders tagged), smart search (keyword topics, synonyms, abbreviations, plurals, other meanings left out, all text fields, ~10× faster for rare words), same search on UK / World Bank, 35 company keywords added to Admin → Keywords once on every database, keyword matching fixed (whole words; "scope" keywords counted), focus-list sectors listed first.
44. **Search: open tenders first** — search results show open tenders (deadline ahead) first, then closed ones, with a count, a divider, "Closed" labels and the right status in the table.
45. **Company keywords first** — top priority level for the company keyword list (above other marine tenders) in the Tenders list, search and Dashboard; Focus label on those tenders; Sector dropdown starts with the 22 focus sectors.
46. **More top-priority keywords + Procurement in the middle** — shipping, dock, harbour, bridge, water / plumbing and vessel added to the top level and the focus sectors; Procurement placed in the middle (below marine, above everything else) in the list order and the Sector dropdown ("Next priority"); other meanings (weighing bridges, diode bridges, laptop docks, cryogenic vessels) kept out of the top.
47. **Back to the same search results** — list state in the address, remembered scroll, "Back to results for …" on the tender page; tenders open at the top.
48. **New source: Mumbai Port Authority** (mumbaiport.gov.in) — all 13 departments read hourly, documents + CPP Tender ID from the details, GeM duplicates skipped, added automatically on every database; pipeline: `detailUrl` / `alsoKnownAs`, scraped documents saved as source files and kept out of the AI extraction job; priority ignores the buyer's name and place names, and counts diving / salvage / marina / chemical berths.
49. **One tender, several sources** — same tender on several sources (official GeM / CPPP IDs, or same work + buyer + closing day) kept as one entry, updated from all of them (later closing date, missing facts, extra documents; "Updated from source" in the Audit Log), "Also published on" on the tender page and "Also on" in the list; eTenders header rows no longer imported (4 old ones removed).
50. **Where to view and apply** — the Overview tab lists every place to bid or view a tender (GeM bid page, CPPP / eTenders with the Tender ID to search, buyers' own pages), with Copy and Open; its Source field names every source (e.g. "GeM, Mumbai Port Authority"). The Documents tab keeps only the documents.
51. **City with the country** — "Mumbai, India" in the Tenders list (Region column and cards) from the source's city or the first city named in the tender; Location on the tender page without repeats.
52. **New source: JNPA (Jawaharlal Nehru Port) via CPPP** — a CPPP organisation-wise reader (`cppp_org`) that any port on eprocure.gov.in can use; eTenders / CPPP tenders now stored with a clean title, the Tender ID as reference and the port as buyer (older ones tidied once); Navi Mumbai is its own city (JNPA, Nhava Sheva, Vashi, Belapur).
53. **All ports on CPPP / eTenders** — 12 more port and maritime sources (Kolkata / Haldia, New Mangalore, Chennai, Mormugao, Mumbai on CPPP, IWAI, IPA, Andaman Lakshadweep Harbour Works, DG Lighthouses, DG Shipping, Paradip + DCI + Kamarajar, Cochin Shipyard), every page read (not just the first 20), real buyers for umbrella organisations; same-tender matches across sources are linked, not duplicated.
54. **New source: Deendayal Port Authority (Kandla)** — read from the port site's JSON API: 20 open tenders with documents and corrigenda, hourly.
55. **New source: Cochin Port Authority** — read from the port's own site (cochinport.gov.in, not www): 15 tenders with value, EMD, documents; plus a source access status list (which port / board sites can or can't be reached, and why).
56. **State portals** — Maharashtra Maritime Board, Tamil Nadu Minor Ports, Kerala Harbour Engineering / Maritime Board / Vizhinjam / Coastal Area Development / Water Transport, Odisha Ports and IWT, read from the state e-procurement portals (106 tenders); "Bid here" goes to that state portal.
57. **New source: Gujarat Maritime Board** — the board's live tenders from gmbports.org (titles and dates; bidding on nProcure).
58. **Refresh button on the Tenders page** (fetch from all sources, with progress) **and new source: Karnataka Ports and Inland Water Transport (KPPP)**; Gujarat Maritime Board's missing intermediate certificate supplied so its reads don't fail.
59. **Dashboard Refresh = Tenders Refresh** (one shared hook: admins fetch from all sources with progress; "GeM Now" and "Scrape Now" kept beside it); Andhra Pradesh Maritime Board checked and left out (its tender API exposes downloaders' personal data).
60. **Admins are told when a source stops working** (refused, not responding, access denied, certificate problem, or suddenly empty — after 2 failed runs in a row, once) **and when it works again**; "Not working" badge with the reason on Admin → Sources. The eTenders / CPPP / state-portal reader now records its errors.
61. **Search: "dredging" (and 14 more keywords) on the live site** — the cause was the old exact-text search still deployed; the smart search (in the next deploy) finds them. Search for "dock" now also finds dockyards and drydocking, without laptop docking stations.
62. **New source: Andhra Pradesh Maritime Board (AP eProcurement)** — the board ("PORT DEPARTMENT") and the AP Inland Waterways Authority from the state e-procurement portal's public current-tenders list, plus clearly marine works of other AP departments.
63. **Middle East region (live, not stored)** — Etimad (Saudi Arabia), Monaqasat (Qatar) and Bahrain Tender Board read live; Kuwait CAPT added but refused by its Cloudflare bot check; Arabic glossary for category matching; Region dropdown, dashboard total and Admin → Sources row.
64. **Middle East: tenders show while the portals are still loading** — after every server start nothing is in memory and Etimad takes ~10 minutes; it now starts at once (beside the other portals, which go one after another), its tenders are shown as each keyword search finishes, the dropdown says "58 so far, loading…", the Tenders page shows "Still loading Saudi Arabia …" and refreshes the list and counts every minute.
65. **Middle East: country search, full totals, UAE and Oman** — searching "saudi" / "qatar" / "bahrain" (search or City box, any Region) finds that country's live tenders; every open tender is listed (marine ones first), so the "All Middle East" total equals the countries' sum; new portals UAE Ministry of Finance (9) and Oman Tender Board (562).
66. **Middle East: Jordan and Israel** — JONEPS (361 open) and Israel's Government Procurement Administration (179 open) read live; Hebrew keyword glossary; "jordan" / "israel" in the search or City box; Turkey EKAP re-checked and still refused (quota + human check, needs sign-in).
67. **Faster Middle East and clearer "Not working" reasons** — portals read in parallel, a disk cache shows the last lists at once after a restart, Oman and Etimad read fewer pages; the Sources tab shows a short reason under each "Not working" badge. On 28 Nov 2026 the 13 CPPP sources showed CPPP's own "Portal Under Maintenance" notice (every page redirected to `/Announcement.html`) and the eTenders / state NIC portals (Vizag, VOC, Cochin Shipyard, Indian Port Rail, Vadhvan, Kerala ×5, Tamil Nadu, Odisha) answered every page with HTTP 503 "Problem in accessing the portal"; MahaTenders did not answer at all. Nothing to fix on TenderIQ's side — those sources recover by themselves when the portals are back (admins get a "recovered" alert).
68. **Middle East search: misspellings and cities** — "jorden", "baharain" and other small spelling mistakes find the country; Middle East city and port names (Amman, Aqaba, Jeddah, Doha, Dubai, Muscat, Haifa …) find their country with the tenders naming that city first.
69. **Europe: national portals with TED** — France (BOAMP), Germany (Öffentliche Vergabe), Norway (Doffin), Finland (HILMA), Netherlands (TenderNed) and Poland (e-Zamówienia) read live; only national tenders (not on TED) that match the company keywords, merged into the Europe / country views before TED's; European-language keyword glossary + CPV codes.
70. **Sector counts in every region** — the Sector dropdown shows each sector's number of open tenders for the chosen region, live regions too (Europe, a TED country, UK, World Bank, Middle East), like India. `GET /tenders/sector-counts?country=…` counts each sector by asking the region's own list for its total (in-memory sources at once; TED one small count request per sector, 3 at a time, kept 30 minutes per region; the page asks again every 4 s and shows "(…)" until a count is in). TED now maps every focus sector (Quay, Reclamation, Marine Structures, Terminal, Offshore, Piling & Foundations, Desilting, Intake & Outfall, Tunnelling, Trenching, HDD, Subsea Cable, Marine Survey, MLD → CPV codes / text; Procurement → contract nature "supplies") — before, choosing one of these filtered nothing ("Quay" showed all 33,624 open TED tenders; now 414 in Europe). The same table fixes the UK (Find a Tender) sectors.
71. **Europe batch 1: Spain, Italy, Switzerland** — PLACSP (Spain, now reachable), ANAC Pubblicità Legale (Italy) and SIMAP (Switzerland) read live like the other national portals (national only, company keywords); Spanish and Italian keyword lists (town names like Puerto Real / Astillero / Porto Cristo, "nave" = hall, "galleria" = gallery, "metro" = metre are not read as port / shipyard / vessel / tunnel / metro).
72. **Region dropdown: one entry per country, with counts** — every country / nation shows its number of open tenders (Europe countries = national + TED + World Bank, UK nations, Middle East countries, World Bank countries, India incl. its World Bank notices; other countries "(0)"). A country is listed once: the World Bank notices of countries with their own region (Romania, Poland … in Europe, Jordan in the Middle East, India) are shown inside that country's view, and World Bank countries are no longer repeated under "All countries". Counts are worked out in the background (TED: one request per country, kept 30 minutes; failed ones retried).
73. **Europe batch 2: Ireland, Denmark** — eTenders (Ireland, below-threshold list) and udbud.dk (Denmark, "DKE" notices) read live; Danish keyword list; English titles matched directly. Belgium checked and not added (its API needs a login token).
74. **Europe batch 3: Portugal, Sweden, Austria + one entry per tender** — BASE / IMPIC open data (Portugal), Kommersannons (Sweden, national "Annan LOU" notices) and ANKÖ Kerndaten (Austria, E3 notices) read live; Portuguese and Swedish keyword lists; the same tender from two sources is shown once in the merged views (title + closing day). TED's own repeats (a tender re-published as a new notice) are shown once too (the newest). Values in SEK, DKK, PLN, JOD, ILS (and CZK, HUF, RON, BGN, ISK for the next batches) now convert to US$ correctly — before, they fell back to the rupee rate.
75. **Smart search across every region and source** — the search box (Tenders page and the top bar) now understands what the text names, besides words to look for (`services/searchIntent.service.js`): a **region / country / nation** in English or its own language, with one-letter mistakes ("portugal", "sverige", "deutschland", "portgal", "jorden", "kenya", "uk", "europe", "india") → that Region; a **city** (big European ports and capitals: Hamburg, Rotterdam, Antwerp, Marseille, Gdańsk … and the Middle East cities) → its country + City filter; a **source** ("GeM", "CPPP", "JNPA", "TED", "BOAMP", "Doffin", "Etimad" …) → that source — every source the word names: "CPPP" = all the sources read from CPPP (JNPA, Mumbai Port, Paradip …), "mumbai port" = Mumbai Port (CPPP) and Mumbai Port Authority; with a source chosen, India's World Bank notices are not mixed in; a **status** ("open", "closed", "shortlisted") → by deadline / shortlist; a **bid / notice number** ("GEM/2026/B/…", a TED number "757708-2026") as typed. The other words stay the search ("portugal dredging", "gem dredging", "hamburg port", "open dredging"). Without a Region chosen the named region is used; with one, a country inside it narrows it (Europe → Portugal). The page says how the search was understood. Live lists hold only open tenders ("closed" / "shortlisted" there → none). National and World Bank tenders are also searchable by their reference number and source name. Before, a search named only Middle East countries — "portugal" found nothing. A World Bank country now lists all its open notices (marine ones first), matching its dropdown count.
76. **Europe batch 4: Greece, Czechia** — KIMDIS open data (Greece, "κάτω των ορίων" notices) and Věstník veřejných zakázek (Czechia, notices not sent to TED) read live; Greek (accent-free) and Czech keyword lists; smart search knows "kimdis" / "vvz". Romania checked and not reachable from India.
77. **Europe batch 5: Latvia, Estonia, Lithuania** — IUB open data (Latvia, daily files), Riigihangete register open data (Estonia, monthly eForms XML) and CVP IS (Lithuania, public list + notice pages, below-threshold calls only) read live; Latvian / Estonian / Lithuanian keyword lists; smart search knows "iub", "riigihanked", "cvp is" and Baltic cities (Ventspils, Liepāja, Tartu, Pärnu, Kaunas …, also without accents). The keyword matcher's "\b" now works after non-English letters ("kaj\b" no longer matches inside Latvian "klīniskajā"); the Czech "pilot" alone is no longer read as piling ("Pilot Project"). Croatia not added (robots.txt forbids its portal). Latvian "osta" / Estonian "osta" (to buy) and Estonian "kai" / Lithuanian "kai" (when) no longer give false port / quay matches.
78. **Search: closest matches first** — with a search, the tenders whose TITLE has what was typed are listed first: the whole search in the title, then every word in the title, then some words, then tenders that matched only through their description, buyer, a synonym or a related term (`search.service` `relevance()`). Stored tenders: still open ones first, then this closeness, then priority and the chosen sort. Live lists (Europe national + World Bank in a country view, UK, Middle East, World Bank) sort the same way (Europe: title + its English keywords; Middle East / World Bank: the English title). TED's own part keeps TED's order.
79. **Europe batch 6: Malta** — etenders.gov.mt read live through a shared ePPS reader (also used for Lithuania now); Malta in the smart search ("etenders malta"). Hungary, Slovakia, Bulgaria, Iceland, Slovenia, Cyprus and Luxembourg checked and not added (see the Europe section).
80. **South America region (batch 1): Brazil, Colombia, Uruguay, Paraguay** — new live module `sources/southamerica.js` (PNCP, SECOP II open data, Compras Estatales RSS, DNCP OCDS), company-keyword matching through the Spanish / Portuguese glossary, World Bank notices merged per country, Region dropdown group with counts, banner, dashboard total, smart search (countries, cities, portal names, "south america"). Chile, Peru, Ecuador and Argentina checked and not added yet.
81. **South America batch 2 (checked, nothing reachable yet)** — Chile (open-data files hold only closed tenders; open ones need the API ticket), Guyana (NPTAB list not updated since early 2026), Bolivia, Venezuela, Argentina, Ecuador, Peru (no answer / 403 from India). Brazil's PNCP reader now reads 4 pages at a time, skips pages that fail, and shows tenders while loading.
82. **North America region (batch 1): USA (SAM.gov extract), Canada (CanadaBuys open data)** — new live module `sources/northamerica.js`, Region dropdown group with counts, banner, dashboard total, smart search (countries, cities, "sam.gov", "canadabuys"). DIBBS, NYSCR, Cal eProcure, OpenGov, MERX, BC Bid, Ontario (Jaggaer) and Mexico ComprasMX checked and not added (see the North America section).
83. **UK: Contracts Finder, Public Contracts Scotland, eTendersNI** merged into the UK views with Find a Tender (one entry per tender — Find a Tender's kept); Sell2Wales (API HTTP 500), Crown Commercial Service (frameworks, not tenders) and the Jaggaer / In-Tend / Atamis / Proactis platforms (one site per buyer) checked and not added. **One list of every country / portal not accessible, with the reason, for all regions** (new docs section "Not accessible — every region in one list").
84. **Southeast Asia region (batch 1): Singapore (GeBIZ), Philippines (PhilGEPS)** — new live module `sources/southeastasia.js` (+ World Bank notices of the region), Region dropdown group with counts, banner, dashboard total, smart search. Malaysia, Indonesia, Vietnam, Thailand, Cambodia, Laos, Myanmar and Brunei checked and added to the not-accessible list with the reason.
85. **India sources checked against the project** — new keyword-filtered whole-portal sources: Coal India, NTPC, IOCL, Defence eProcurement, Mahatenders (all departments), CPPP and eTenders (all organisations) (`config.allOrgs` + `config.keywordsOnly`); IREPS switched off (robots.txt forbids robots); Karnataka eProc not added (robots.txt). On 30 Nov 2026 NIC's portals showed "Portal Under Maintenance" — the sources start reading when it ends.
86. **Re-check of every not-accessible portal (1 Dec 2026)** — none opened up (UNGM, Cal eProcure, Cyprus, Bulgaria EOP, Venezuela and Guyana looked closer: still out); **mahatenders.gov.in now forbids all robots** → its sources (Maharashtra Maritime Board, all departments) switched off by a one-time migration (`mahatenders_off_robots_2026_12`), the all-departments source removed from the built-in list.
87. **Search order: a word's family counts as a title match** — "dredging" now ranks titles with dredger / dredge / dredged right after the exact matches (they were below tenders that matched only through their description); open tenders stay first. German city names Saarbrücken / Zweibrücken / Osnabrück / Innsbruck are no longer read as Brücke (bridge). **Found (not changed yet):** the "UNDER REVIEW" / "Shortlisted" badge is not about opening a tender — the scraper sets status `shortlisted` on every tender that matches the company keywords (2,093 tenders, 1,198 open), and the star button toggles the same status; opening a tender records nothing.
88. **Refresh button: every source, fast** — one click (admins; others just reload the list) now reads again **all** sources: the stored ones (GeM, CPPP, eTenders, ports, state portals — only the newest 3 pages of each, at most 2 minutes a source) **in parallel, one queue per website** (sources on the same portal one after another, up to 8 websites at a time; when a website is down — timed out, unreachable, NIC maintenance page — the rest of its queue is skipped in that run), **and the live regions** (Europe national portals, UK, World Bank, Middle East, South / North America, Southeast Asia — `sync()` each, in parallel; their new tenders counted from the ids listed before and after; a list that was still empty after a server start counts none). The run is done when the stored sources are and the live ones have finished or 90 s have passed; slower live lists (Brazil PNCP, Europe national, Middle East) keep loading in the background and the message says so. The page follows the run every 2.5 s (`/sources/scrape-all/status`: done / total, which sources, new tenders) and reloads the list whenever new tenders arrive, and in every view (the live regions too — before, they only reloaded). Measured 1 Dec 2026: **~90 s** for 45 sources + live regions (before: one source after another, all pages — several minutes, without the live regions); the list grew during the run (18,594 → 18,599). The hourly job uses the same parallel run with all pages.
89. **The company keyword list is priority 1 and comes first** — all 48 words of the company list (the 41 focus words + shipping, dock, harbour, bridge, water supply, plumbing, vessel) are **priority 1** in Admin → Keywords (one-time migration `company_keywords_priority1_2026_12`: 10 of them — berth, breakwater, jetty, wharf, shipping, dock, harbour, bridge, water supply, vessel — had kept priority 2 / 3); broad words (construction, road, railway, building …) stay 3. The Keywords page lists priority 1 first (A–Z) with a red **"1 · Top"** badge (before: sorted by date, and the badge colours made 5 look most important); the form says "1 = top". Stored tenders: `tenders.is_priority` now has **level 4 = the company list's core marine work** (dredging, reclamation, breakwaters, berths, jetties, quays, wharves, port development, terminals, fishing harbours, dry docks, piling, intakes / outfalls, tunnelling, HDD, subsea cables, surveys, MLD) above **level 3 = its broader words** (shipping, dock, bridge, water supply, plumbing, drainage, sewage, vessel), then 2 other marine, 1 procurement, 0 rest — so water-supply / bridge supply bids no longer push dredging and jetties down. Both 4 and 3 show the "Focus" label. Tightened: cooling-water *chemicals* (only intakes / outfalls / systems count), desilting of septic tanks / drains / toilets / slime, and resistance-bridge instruments are not top; "dry docking" is. Live regions: a tender matching a priority-1 keyword is in their top group (so the 10 raised words count there now). Open stored tenders per level (1 Dec 2026): **77 core marine (4), 151 broader (3)**, 143 other marine, 2,621 procurement, 8,044 rest. Open stored tenders per keyword (search-box matching, title + description): port 463, shipping 164, water supply 106, harbour 46, vessel 39, bridge 31, dock 29, marine structures 26, dredging 19, jetty 17, cargo / container / cruise terminal 14, fishing harbour 12, plumbing 12, berth 8, coastal / shore protection 8, trenching 6, offshore 5, wharf 4, bathymetric survey 3, desilting 3, and 1–2 each for cooling water intake, dolphin, hydrographic survey, marine foundation, marine geotechnical, piling, reclamation, reservoir dredging, sediment removal, tunnelling, breakwater; none open today for HDD, quay, subsea cable / pipeline / tunnel, TBM, MLD, duct bank, intake / outfall / marine pipeline. (Most "port" matches outside the top group are USB / network ports — kept out on purpose.)
90. **Dredging first of all** — dredging and dredging-related work is the first priority everywhere: stored tenders get **level 5** (`priority.service` `DREDGING_PATTERNS`: dredging / dredger / dredged, desilting of reservoirs, rivers and channels, sediment removal, reclamation by dredged fill, capital / maintenance dredging, cutter / trailer suction, grab / backhoe dredgers, hopper barges, spoil disposal — not desilting of septic tanks, drains or toilets), above core marine (4), the company's broader words (3), other marine (2), procurement (1) and the rest. Without a search the Tenders page now lists **open tenders first**, then by these levels (before: priority only, so a closed dredging tender could sit above open ones). Live regions: a dredging tender (glossary words such as Baggerung / Entschlammung / ruoppaus / dragado, or the Dredging sector) is their top group (2), before other priority-1 matches (1). The Tenders page shows an amber **"Dredging"** label (level 5) instead of "Focus". The Keywords page lists the dredging keywords first within priority 1. 1 Dec 2026: 8 open stored dredging tenders at the top (Satpati jetty dredging, Paradip dredging & reclamation, DCI dredger chartering / repairs / supplies, cutter-suction and amphibian dredgers); Europe opens with German desludging, Finnish channel dredging and maintenance dredging for the Schleswig-Holstein west-coast ports.
91. **Live site memory fix (Render free plan, 512 MB)** — after the 1 Dec push the Render server crashed while starting (`hibernate-wake-error`, HTTP 503): every live portal list was read at the same moment and the process peaked at about **826 MB**. New `sources/loadLimit.js`: on Render only **2** portal lists are read at a time (4 locally; `LIVE_LOAD_CONCURRENCY` overrides). Portals marked `light` (slow but small pages: Brazil PNCP, the ePPS portals Lithuania / Malta / Northern Ireland, Sweden, SIMAP) are not held back, so a long read never blocks the others. Portugal's ~66 MB notices file is now read as a stream, one notice at a time, keeping only the fields we use (same result: 606 open, 273 matched). Measured locally with Render's setting: peak about **317 MB** (Portugal 167 MB, SAM.gov 151 MB).
92. **Memory fix, second step** — with step 91 live, Render answered again but restarted about 5 minutes later while the portal lists were still loading. Now on Render only **1** heavy portal list is read at a time (`light` portals still go at once), and the server starts with `node --max-old-space-size=340`, so Node frees memory early instead of growing up to Render's 512 MB limit. Measured locally with these settings: peak **281 MB**, no crash in 8 minutes. The first load after a restart takes a few minutes longer; tenders show as each portal finishes.
93. **GeM working again on the live site** — from 1 Dec 2026 the live GeM sync failed on every run (Admin → Sources: GeM "Not working", `/health` gem "error"). GeM itself was fine: from India our reader (axios) still read 10 bids a page. The cause was the GeM relay on Vercel (`frontend-react/api/gem-proxy.js`, Mumbai), which Render's GeM requests go through: it forwarded them with `fetch()`, and GeM's bot protection (switched on the same day) now drops `fetch()`'s search requests (`UND_ERR_SOCKET`). The relay now forwards with **axios**, like the reader (same headers, cookies and form token — no bot check is bypassed: GeM answers these requests normally). Tested locally: reader → old relay = "GeM search failed: UND_ERR_SOCKET"; reader → new relay = 10 bids on pages 1–3. The public check `/api/gem-check` (fixed URLs, no inputs, no tender data) now also tries the bid search and reports `search_status` and `search_bids`.
94. **Admin pop-up for system problems** — admins now get an alert (bell + Alerts page) **and a pop-up** whenever something breaks, so a problem like 1 Dec's (GeM relay refused, server out of memory) is seen at once. What alerts: (1) any **stored source** — GeM included — failing 2 runs in a row, and again when it works (as before, step 60; the GeM relay errors now have plain words: "the GeM relay does not answer — check GEM_PROXY_URL / GEM_PROXY_KEY" or "cannot be reached even from the GeM relay in Mumbai"; a dropped connection says it is often bot protection); (2) every **live portal** (Europe, Middle East, South / North America, Southeast Asia) the same way — `sourceHealth.recordLive`, id `live:<region>:<portal>`; (3) **server memory high** — `systemMonitor.service.js` checks every 5 s and alerts at 85 % of the limit (`MEMORY_LIMIT_MB`, 512 on Render; `MEMORY_ALERT_SHARE`), at most once every 6 h; (4) **server restarted unexpectedly** — a `system_heartbeat` row keeps each minute's peak memory and whether the server stopped normally (Render's deploys and sleeps send SIGTERM = normal); after a crash the next start tells the admins, naming the memory used ("most likely it ran out of memory"). Locally (no limit) only sources are watched. The pop-up (`components/admin/system-alert-popup.jsx`, admins only, checks `/alerts/system` every minute) lists the unread problems with a plain explanation and the technical detail; **Open Sources** / **Mark as read** clear them, **Remind me later** hides them until the browser is closed. Tested locally: all five kinds created through the real code (GeM relay failure, Portugal timeout and recovery, memory high, restart after a 498 MB crash) and shown in the pop-up and on the Alerts page.
95. **Keyword "charter" (vessel chartering); CPPP under maintenance** — "charter" was not in the keyword list. Added as a company keyword, **priority 1** (batch `company_keywords_2026_12_charter`, added once on every database), with a search topic "chartering" (charter, chartering, charter hire, time charter, bareboat charter, charter party, chartered vessel). Other meanings are left out (`NOT_CONTEXT.charter`): **Chartered Accountants** / audit firms, Chartered Engineers, charter flights, aircraft, helicopters and buses — unless the tender also names a vessel, ship, tug, barge, dredger, boat or offshore work. Local check: search "charter" lists 4 tenders (3 DCI dredger chartering bids from CPPP, 1 GeM tanker agency for time-chartered vessels); none of the Chartered Accountant tenders. **CPPP (eprocure.gov.in), 1 Dec 2026:** every page redirects to its own "Portal Under Maintenance" notice (no end time given), so the 13 CPPP-based sources (all-organisations list and the port sources) read nothing; their tenders already stored stay on the Tenders page, the readers report "Portal under maintenance" and pick up again by themselves when the portal is back.
96. **Ports' own websites as a second route besides CPPP** — 13 port sources used the same link (eprocure.gov.in): each reads only its own organisation on CPPP, which is right (those ports publish their tenders there), but when CPPP is down ("Portal Under Maintenance", 1 Dec 2026) they all stop together. Checked every website on the company's list (Major Ports, port companies, State Maritime Boards, DCI / IWAI, state portals). New reader `port_site` (`scrapers/adapters/portSitesAdapter.js`, one small parser per site, plain public HTML tables, robots.txt allows them) and 4 new sources, added once on every database:
   | Source | Page | Open tenders (1 Dec) | Same tender already from CPPP / GeM (linked, one entry) | New |
   |---|---|---|---|---|
   | Dredging Corporation of India (own website) | dredge-india.com/right-related-links/tenders | 14 | 4 | 10 (7 at the **Dredging** level: dredger chartering, DCI dredge supplies, dredging & reclamation) |
   | Paradip Port Authority (own website) | paradipport.gov.in/tenders/ | 9 | 6 | 3 |
   | New Mangalore Port Authority (own website) | newmangaloreport.gov.in/tenders (3 pages) | 16 | 10 | 6 |
   | Kamarajar Port Limited (own website) | kamarajarport.in/tenders | 1 | 1 | 0 |
   **One entry per tender:** the site's tender is matched to the CPPP one by title + buyer + closing day (`crossSource.findSame`) and shown as "Also on". Paradip's site gives only the bid **opening** date (bids close on CPPP up to ~3 days earlier): its listings are marked `closingApprox` — matched within 3 days, and never move a closing date. DCI / Paradip / Kamarajar give dates without a time (read as 23:59 IST, `closingDayOnly`): they move a stored closing date only to a later **day**, not 15:00 → 23:59 on the same day (found in testing: 10 CPPP closing dates had been moved — restored from the Audit Log, and a second run moved none).
   **Not added, and why** (1 Dec 2026, from India): JNPA, Visakhapatnam, Chennai and V.O. Chidambaranar build their tender lists with JavaScript from internal calls — not readable as a page (their tenders still come from CPPP / etenders.gov.in); Mumbai, Deendayal, Cochin and Gujarat Maritime Board already have own-website readers; mptgoa.gov.in, smp.smportkolkata.shipping.gov.in, keralamaritimeboard.in, karnatakamaritimeboard.in, odishamaritime.in — the addresses on the list do not exist (DNS: not found); vadhvanport.com, ipa.nic.in, sagarmala.gov.in, tnmaritime.in, iwai.nic.in, nprocure.com — did not answer within 20 s (re-check later); Maharashtra Maritime Board and AP Maritime Board sites show no tender list (their tenders come from mahatenders — switched off, robots.txt — and AP eProcurement).
97. **Official website and tender page for every source (Admin → Sources)** — the Sources page showed many ports with the same link (eprocure.gov.in). That link is the portal each source **reads from** (its Base URL): those ports publish their tenders on CPPP, and the CPPP reader needs it, so it stays. The port's **official website and tender page** (the company's list, Dec 2026) are now kept in each source's config (`website`, `tenders_page`; `services/sourceWebsites.js`, filled at server start only where missing — an admin's edit is kept) and shown under the source's name, with "reads from CPPP (eprocure.gov.in)" when the source reads a shared portal. 31 sources got their website. Checked on 1 Dec 2026: mptgoa.gov.in (Mormugao), karnatakammb.karnataka.gov.in, keralamaritimeboard.in and odishamaritime.in **do not exist** (not found by public DNS) — shown as "(not found)"; paradipport.gov.in/Tender.aspx answers 404 — its tender page is /tenders/; vadhvanport.com, ipa.nic.in, sagarmala.gov.in, tnmaritime.in and smp.smportkolkata.in did not answer from this network. **Why the port sources showed "Not working" on 1 Dec:** not their links — CPPP was under maintenance (13 sources) and etenders.gov.in did not answer within 40 s (Vizag, VOC, Vadhvan, Cochin Shipyard, Indian Port Rail); they work again by themselves when those portals are back, and the 4 own-website sources (step 96) keep working meanwhile.
98. **Indian portals on the live site through the India relay** — searching "charter" on the live site found 1 tender, locally 4. Cause: the live server (Render, Singapore) had never read CPPP, etenders.gov.in, the NIC state portals (Tamil Nadu, Kerala, Odisha, Coal India, NTPC, IOCL, Defence), KPPP, AP eProcurement or Gujarat Maritime Board — the live Sources page showed them all "Not working — Site not responding", last scraped "Never": these portals do not answer servers outside India (as GeM, which already went through the Vercel relay in Mumbai). So the live database had none of their tenders (e.g. the DCI dredger chartering tenders, which come from CPPP). Fix: the relay (`frontend-react/api/gem-proxy.js`, now "India relay", same key) also forwards to these portals and to the ports' own websites (allow-list of hosts; 60 s per request), and the backend's new `scrapers/indiaRelay.js` routes every axios request to those hosts through it — on the live server only (GEM_PROXY_URL / GEM_PROXY_KEY set); locally (in India) everything stays direct. The port-website reader now uses axios too. Admin alerts explain relay problems ("the India relay does not answer — check GEM_PROXY_URL / GEM_PROXY_KEY"). Tested locally through a copy of the relay: AP eProcurement 2, DCI 14, Gujarat Maritime Board 5, KPPP 10, New Mangalore 16 tenders; Kerala NIC showed its own "Portal under maintenance" page, tntenders.gov.in dropped the connection (both the portals' side); with a dead relay address these sources failed ("India relay unreachable") while Mumbai Port (not on the list, works from Render) went direct — so the routing is right. Each relayed request is one Vercel function call: keep an eye on Vercel's monthly function usage. **Check page:** `/api/portal-check` on the Vercel site (fixed list, no inputs, no tender data) shows from Mumbai which of 16 Indian portals answer, how fast, and which show their own maintenance page. A portal slower than 55 s gets a clear "ETIMEDOUT (no answer within 55 s)" from the relay (Vercel stops a function at 60 s; etenders.gov.in took up to 44 s on 1 Dec). 1 Dec 2026 check (from India): 7 of 16 working — KPPP, AP eProcurement, Gujarat Maritime Board, DCI, Paradip, New Mangalore, Kamarajar; CPPP, etenders.gov.in, Kerala, Odisha, Coal India, NTPC and IOCL all showed NIC's "Portal Under Maintenance" page; Defence answered HTTP 500; tntenders.gov.in reset the connection during the secure-connection setup (even directly). The relay refuses other hosts (403) and a wrong key (401).
99. **Tenders list: full title on hover** — tender titles in the list are cut to one line. Hovering a title now shows a small card on the same page (after a 0.25 s pause, so moving the mouse across the list does not flash cards) with the **full title** (and the original-language title when translated), **buyer**, **place**, **closing date** ("Closes" / "Closed") and **sector** (`components/tender/title-hover-card.jsx`, chosen from two previewed styles: detail card over simple tooltip). The card is drawn above the page (portal, fixed position) because the table scrolls sideways and would cut it off; it opens below the title, or above it when the title is near the bottom of the window, and closes when the mouse leaves or the page scrolls. Mouse only — on phones the list shows two-line titles and a tap opens the tender. Some GeM titles end mid-word ("…Port-Blair F (Qty: 1)"): GeM itself shortens them; the card shows all GeM gives.
100. **Rows per page: new dropdown** — the Tenders footer used the browser's own <select>, whose arrow overlapped the number ("5Ø"). Now a button with the current number opens a small menu **above** it (the footer is at the bottom of the page): 20 "default", 50 "more at once", 100 "long lists", the current one ticked (`components/ui/rows-per-page.jsx`, chosen from two previewed styles: dropdown over a segmented 20 | 50 | 100). Next to it: "Showing 1–50 of 19,577". Keyboard: Enter / Space / arrows open it, arrows move, Enter picks, Escape or a click outside closes it. Picking a size goes back to page 1, as before.
101. **Tenders footer and hover card on every screen size** — **phone** (under 640 px): "Per page [20 ⌄]" and "Showing 1–20 of 19,587" on one line, then large "‹ Prev" · "Page 1 of 980" · "Next ›" buttons (40 px, easy to tap) instead of small page numbers; the dropdown button and its menu rows are taller for fingers; 64 px of room under the list so the floating "+" button no longer covers "Next". **Tablet** (640–1023 px): dropdown and count on the left, page numbers on the right, on one line ("Page x of y" is left out — the numbers already say it). **Laptop and up** (1024 px+): as before, plus "Page 1 of 980" on the right. **Hover card:** opens only on devices with a real mouse (`(hover: hover) and (pointer: fine)`) — on phones and touch tablets a tap opens the tender without flashing the card; never wider than the screen. Checked in the local preview at 375, 768 and 1280 px: Next on the phone went to page 2 ("Showing 21–40"), the menu fits the phone screen, the hover card shows on the laptop and stays off on the phone.
102. **Amounts: rupees for Indian tenders, dollars for the rest** — every amount used to be converted to US dollars (a GeM tender of ₹25,90,276 showed "$31,208", its EMD of ₹7,000 "$84"). Now `formatCurrency` (`lib/utils.js`) shows an **Indian tender** — amount in INR, or the tender is in India — in **rupees with Indian grouping** (₹25,90,276; an Indian tender priced in another currency is converted to rupees), and a **tender outside India converted to US dollars** as before ($75,666 for a Brazilian tender). Every caller passes the tender's country: Tenders list (table and phone cards), tender page (estimated cost, EMD, tender fee, the copied summary), Dashboard, Shortlisted; the Dashboard's "Recent tenders" box shows short values the same way (₹25.9 L, ₹1.2 Cr / $25K, $1.2M). The bid terms read from documents were already always in rupees. Not changed: the Contract value Min / Max filter and CSV export still use the stored amounts as they are.
103. **Button hover = sidebar navy** — buttons used a light-grey hover (some pale navy, some dark grey). Now every button fills with the **sidebar navy** (brand-900, #15243e) with white text and icons on hover (chosen from a preview: sidebar navy over the Add Keyword navy #243d66). Shared `<Button>` (`components/ui/button.jsx`): outline, ghost and secondary → navy fill; primary (Add Keyword, Apply Filters) deepens from #243d66 to the sidebar navy. One app-wide rule in `globals.css` gives the same hover to every enabled hand-made <button> that had a light-grey or pale-navy hover (Refresh, Export CSV, Columns, Clear, the eye / download / edit icons, page numbers, the rows-per-page button, Help, the profile button, filter chips …). Advanced Filters, the header search button and the Compact / Standard / Relaxed switch were aligned too. **Kept as they were:** red delete buttons, the amber shortlist star, green approve buttons, disabled buttons (e.g. Refresh while a refresh runs), table rows, and the sidebar's own items (soft white hover — navy on navy would not show). Checked in the local preview on the Tenders and Keywords pages.
104. **Live server memory, third step: reloads spread out** — 2 Dec 2026 the live server ran out of memory about every 20 minutes (alerts: "memory high" 441–453 MB, "restarted" at 454–478 MB of 512 MB). Measured locally with Render's settings: the live tenders themselves take little memory (about 77 MB for all regions); the **spikes while a region reloads** do the harm — Europe's national portals ~300 MB, Brazil ~280 MB — and on the live server several reloads overlapped: (1) every server start began loading all eight regions at once, so a crash could cause the next one; (2) the **hourly scheduled scrape** of the stored sources (at :00) also reloaded every live region in parallel, on top of each region's own timer. Fixes: the hourly scheduled run no longer reloads the live regions (only the Refresh button does — `opts.quick`); on Render the regions start one after another after a server start (Find a Tender at once, World Bank +1 min, TED +2, Middle East +4, Southeast Asia +7, North America +10, Europe national +14, South America +22 — `sources/index.js` START_OFFSET_MIN), so their timers stay apart afterwards; Europe's national portals reload every **3 hours** on Render (every hour locally; Admin → Sources can set 30–360 minutes); the hourly scrape reads 4 portals at a time on Render (8 locally); `MALLOC_ARENA_MAX=2` in `render.yaml` so the server gives memory back after a spike (if Render does not pick it up from the Blueprint, add it under the service's Environment). Measured locally with Render's settings after the fix: the hourly scrape alone (45 stored sources, no live regions) peaks at **178 MB** and settles at ~100 MB; the heavy reloads now land at their own minutes (Europe national at :14 every 3 h, South America at :22), not on the :00 scrape. Meanwhile the admin paused all eight live regions on the live site (Admin → Sources) — turn them back on one at a time after the deploy and watch the Alerts page.
105. **Website security: 2 high-severity package issues fixed** — `npm audit` (2 Dec 2026) found in the website: **react-router** 6.30 (high — open redirect via a backslash or tab in links / redirects, slow route matching (ReDoS), SSR error deserialization) and **zod** 3.25 (high — memory exhaustion when validating oversized inputs). Upgraded to **react-router-dom / react-router 7.18.7**, **zod 4.6.7** and **@hookform/resolvers 5.9.2** (needed for zod 4). Code change: the register form's terms box uses zod 4's `error` option instead of the removed `errorMap`. Result: `npm audit` for the website — **0 vulnerabilities** (was 1 moderate + 2 high). Tested on a fresh dev server: build passes; login and register forms show all their messages (incl. "Please accept the terms to continue"); demo sign-in → Dashboard; sidebar links, opening a tender, "Back to results" (back to the same list page), browser Back / Forward and the admin pages work; no console errors. **After pulling this, restart the website's dev server** (`npm run dev`) so Vite rebuilds its package cache — a server started before the upgrade keeps serving the old zod.
106. **Tenders list: Relaxed view by default; city and country both shown** — the list now opens in the **Relaxed** view (more space per row); a person's own choice (Compact / Standard / Relaxed) is remembered in their browser (`tenderiq_density`). The **Region** column showed "Visakhapatnam, India" on one line cut with "…", so the **country disappeared**; now the **city** is on one line and the **country under it** (smaller, grey), never cut — a city that already ends with the country name isn't repeated, a tender with only a country shows just the country. Column widths rebalanced so nothing overflows (title 25 → 22 % — the full title is one hover away, step 99; region 11 → 16 %; estimated value 12 %; internal notes 11 → 9 %). Checked in the local preview at 1440 and 1280 px: no cell of 20 rows overflows (longest city "Visakhapatnam", longest value ₹1,14,26,000).
107. **Tender page: Tender Timeline** — a **Tender Timeline** card is the **first card of the right column** of every tender page, above Tags / Assigned Owner / Comments, so it stays in view on every tab (Overview, Documents, Notes, History) — chosen from two previewed positions: right column over "between the details card and Where to view and apply" (`components/tender/tender-timeline.jsx`, narrow `compact` layout: the date above each step). It shows the tender's key dates in Indian time as a vertical timeline — a dot on a line, the date ("Dec 03, 2026 · 14:30 IST"; no time for date-only values), the step with a short line and a status badge. (The component also has a wide layout with the dates in their own column.) On phones the right column comes after the main content. Steps, only those the tender has, in date order: **Tender Published** · **Bid Submission Opens** · **Clarification / Pre-bid Queries** · **Bid Submission Deadline** ("Online submission via GeM." — the source's name) · **Bid Opening**. Past steps: green dot, **Completed**; a passed deadline: **Closed**; the next step: navy ring and **Upcoming · N days** or **Today**; later steps: hollow dot. Two steps with the same moment are shown once. Most stored tenders have only the published date and the deadline today (2 steps); the other steps appear by themselves for tenders that carry those dates. Checked in the local preview: an open GeM tender (Published · Completed → Deadline 03 Dec 14:30 IST · Upcoming · 1 day) and a closed one (Deadline · Closed), at laptop and tablet width.
108. **Tender Timeline is live** — the line between two steps now **fills red** with the share of time that has passed between the two dates, and a pulsing red **"now" dot** sits on the line at today's position, moving toward the next date (hover: "Now · 23 h 43 min left to bid submission deadline"). The card redraws **every minute** without reloading: fill, "now" dot and badges stay current; on the last day the badge reads "Today · 5 h 20 min left". Before the first date nothing is filled; after the last date every line is full. Checked in the local preview: a GeM tender published 22 Nov, deadline 3 Dec 14:30 — line 91 % filled (red) with the "now" dot just above the deadline; a minute later, with no reload, "23 h 44 min" → "23 h 43 min left" and the fill grew.
109. **Tenders list: card layout** — a **Table / Cards** switch next to Compact / Standard / Relaxed (remembered per browser, `tenderiq_layout`). **Table is the default** (decided 2 Dec 2026); anyone can switch to Cards. **Cards** show each tender as a card built only from fields the list already has (`TenderCard` in `pages/tenders.jsx`): number; chips for sector(s), status, reference number and the Focus / Dredging label; on the right the place (📍 city, country); the title (two lines); **"Closes Dec 02, 2026 · 1 day left"** (orange when 3 days or less, grey "Closed …" after) and the estimated value; the buyer; the source (and "also on …"); **View tender →**, shortlist star and download. Closed tenders keep their divider. On phones the place, button and icons go under the details. Checked in the local preview at laptop width and on a phone (375 px): 20 cards, nothing past the card edge.
110. **New Mangalore website: certificate problem fixed (checks stay on)** — on the live server the "New Mangalore Port Authority (own website)" source showed "Certificate problem" and the Mumbai relay got `UNABLE_TO_VERIFY_LEAF_SIGNATURE`: some of newmangaloreport.gov.in's servers send their certificate without the **intermediate** that links it to DigiCert's root (browsers fetch it themselves; Node does not — from India the full chain came, from Mumbai / Singapore not always). Fix: for that host only, requests trust Node's normal root list **plus that one intermediate** — "RapidSSL G5 TLS RSA4096 SHA384 2022 CA1" (DigiCert, valid to Jun 2032, sha256 bb320985…aae6), taken from DigiCert's official URL and identical to the one in the site's verified chain. In the backend (`scrapers/extraCa.js`, installed at server start) and in the India relay and `/api/portal-check` (`frontend-react/api/_extra-ca.js`). Certificate checking is never switched off; every other host is untouched. Tested: relay → New Mangalore HTTP 200; backend reader 18 open tenders; the site's certificate verifies against the added intermediate; a self-signed site is still refused (`DEPTH_ZERO_SELF_SIGNED_CERT`). Another site with the same problem: add its intermediate to both files.
111. **Skeleton loading** — instead of a spinner on an empty page, pages now show grey placeholder shapes in their own layout, with a soft shimmer, while data loads (`components/ui/skeleton.jsx`; shimmer `.skeleton` in `globals.css`, switched off for people who turned on "reduce motion"; screen readers hear "Loading …"). **Tenders list** — table rows in the real column widths (laptop and up), stacked rows (phone and tablet), or card shapes in the Cards layout; **tender page** — title, buttons, tabs, details card and the right-hand cards (timeline, tags, owner); **Dashboard** — four total cards and both list panels; **Shortlisted** — list rows. Checked in the local preview with data requests slowed by 6 s (preview only): each page showed its skeleton, then the real content.
112. **Profile button: no hover effect** — the "TenderIQ Admin / Procurement Lead" button at the top right (opens the account menu) no longer changes on hover (it had turned sidebar navy since step 103, through its old `hover:bg-gray-50` class); keyboard focus still shows a ring. Checked in the local preview: with the mouse on it the background stays transparent and the name stays dark.
113. **Account menu no longer hidden behind tables** — on Admin → Sources, after scrolling, the account menu (TenderIQ Admin → Profile / Settings / Log out) opened **behind** the table: the header's frosted-glass effect (`backdrop-blur`) makes it its own layer without a stacking order, so the table's pinned (sticky) Actions column, coming later in the page, was drawn over the menu. Fix: the header is `relative z-30` — above page content, still below the phone sidebar and its dark overlay (z-40 / z-50). Checked in the local preview: Sources scrolled, menu open over two pinned Actions cells — the menu is on top at every tested point and all its items are readable.
114. **Sidebar menu: no scrollbar, soft fades instead** — on short screens the navy sidebar menu showed the browser's grey scrollbar. Now the bar is hidden (`.no-scrollbar` in `globals.css`) and a soft navy **fade** at the top or bottom edge shows when there is more menu that way (`components/layout/sidebar-scroll.jsx`; rechecks when the window or menu changes size). The menu still scrolls with the mouse wheel, touchpad, touch and keyboard; desktop and phone sidebars both use it. Chosen from three previewed styles (hidden + fade over a thin bar on hover). Checked in the local preview on a short window: scrollbar 0 px wide; at the top only the bottom fade shows, at the bottom only the top fade, and the last item (Audit Log) is fully visible.
115. **Forgot password: link and page (no process yet)** — the sign-in page now has a **"Forgot password?"** link next to Password (was "Forgot it? Ask your admin to reset."), opening **/forgot-password** (`pages/forgot-password.jsx`, same two-panel layout as sign-in): "Forgot your password?", work email (checked: required, valid address), **Send reset request**, "Back to sign in". After sending, the confirmation screen of the finished feature: "Check with your admin — If an account exists for …, your TenderIQ admins have been told. One of them will send you a temporary password; you'll choose your own new password when you sign in with it." with Back to sign in / Use a different email. **Nothing is sent yet** — both screens show an amber note: "Preview: reset requests aren't sent yet. For now, please ask your admin to reset your password." Planned process (agreed design): admins get the request as an alert, issue a one-time temporary password, the user sets a new one at the next sign-in; later an emailed reset link once SMTP is set up.
116. **Support page (preview)** — the sidebar **Support** button (it did nothing before) now opens **/support** (`pages/support.jsx`), with four tabs: **Help guides** (roles, finding tenders, shortlist/tags/notes, alerts and keywords, Tender Timeline, ₹/$ amounts), **FAQ** (missing tenders, "Not working" sources, one entry per tender, forgot password, waiting for approval, paused regions), **Contact admin** (category chips + message; **sends nothing yet**, an amber Preview note says so — needs a ticket system, best built with the forgot-password process), and **System status** (read-only list from `GET /sources`: working / not working / paused with "last checked"; open to every signed-in user, no links or settings shown).
117. **Support tabs by role** — **admins** see Help guides · FAQ · **Requests** · System status (no Contact admin); **managers, analysts and viewers** see Help guides · FAQ · Contact admin (no System status). **Requests** (admin) lists requests from non-admins with name, role badge, category, time and message; filters Open / In progress / Resolved / All with counts; buttons Mark in progress and Resolve. **Preview:** it shows example requests only (amber note) until Contact admin saves requests on the server. Hiding is on the page only: `GET /sources` still answers any signed-in user.
118. **GeM Now for managers and analysts** — the Dashboard **GeM Now** button (was admin-only) now also shows for managers and analysts; the server (`POST /sources/scrape-type/:adapter`) accepts admin, manager and analyst and still refuses viewers (403).
119. **One button: Scrape Now (Refresh removed)** — the separate **Refresh** button is gone from the Dashboard and the Tenders page; **Scrape Now** (`components/ui/refresh-all-button.jsx` + `hooks/useRefreshAll.js`) now does what Refresh did: quick fetch of the newest pages of every source in parallel plus the live regions, progress under the button ("7/32 · source · N new"), page reloads as tenders arrive, a message at the end. **Every role** can use it: `POST /sources/scrape-all` no longer requires admin. Pressing it while a run is going joins that run (never two at once), so Render memory is not doubled. The deeper full pass stays with the hourly automatic run.
120. **Header: bell and ? icons** — the Alerts bell and the **?** icon now share the app's navy hover (navy circle, white icon; was a faint grey) with a focus ring for keyboard users, and stay lightly shaded on their own page. The **?** icon (did nothing before) now opens **/support** (tooltip "Support"); it stays hidden on phones, where the sidebar Support link is used.
121. **Profile page with the profile card** — chosen from three designs (Banner, Compact row, ID badge): **Banner** (`components/profile/profile-card.jsx`): navy band, initials avatar overlapping it, name with check mark, user ID (USR-…), role badge in the role's colour, email and phone. **Profile** in the account menu (did nothing before) opens the new **/profile** page (`pages/profile.jsx`) with the card and a link to Notification settings; Settings now holds only the notification options. Phone shows "Not added": phone numbers are not stored yet.
122. **Account menu closes properly** — it used to stay open when you clicked a sidebar tab (the invisible click-catcher sat under the sidebar). Now it closes on any click outside it, on Esc, on any page change, or on a second click of the avatar.
123. **"Columns" button renamed to Extract costs** — on the Tenders page the button labelled "Columns" never chose columns: it fills in the estimated cost of every tender that has none (amount in the text, else EMD × 50 or tender fee × 500, else the tender's own page). It is now called **Extract costs** with a calculator icon and an accurate tooltip, and only managers and admins see it (the server already refused other roles). Behaviour unchanged.
124. **New look: bright blue, Work Sans, white sidebar (3 Dec 2026)** — matched from an appointments-dashboard design: the brand palette (`tailwind.config.js`, still named NAVY so every brand/blue/indigo class follows) is now sky blue (#168DE4 main, deeper blues for hovers); greys are cool blue-grey; font is **Work Sans** everywhere (`index.html`, `fontFamily.sans/display/serif`); page titles are blue; white cards get a soft wide shadow (`globals.css`). The **sidebar is white** with grey items and a light-blue active item with a blue bar; the sign-in panel is a blue gradient; primary buttons, Advanced Filters, avatar, selected chips, page numbers, charts and all button hovers use the blue (no navy or black left).
125. **Blue sidebar** — the sidebar (desktop and the phone slide-in menu) is now solid brand blue (#0A74C9, brand-600) instead of white: white logo tile with a blue icon, white text and icons, faint white dividers and section label, a light white tint on hover, and the current page as a **white pill with blue text** and a soft shadow. Scroll fades are blue to match (`sidebar-scroll.jsx`).
126. **Dashboard stat cards: blue hover** — Total tenders, Shortlisted, Pending review and Closing soon (`StatCard` in `pages/dashboard.jsx`) fill with the sidebar blue on hover, text and icon turn white, and the card lifts slightly with a soft blue shadow; keyboard focus shows a blue ring. Each icon now sits in a light-blue tile.
127. **Header search in the new blue** — the magnifier in the search box and the search button are bright blue (brand-500), the button deepens on hover.
128. **Bold gradient style** — chosen from six style options (Glass, Soft, Clean, Dark, Bold gradient, Outline). Sidebar is a vertical blue gradient; page titles are gradient text; primary buttons, Advanced Filters, page numbers, search button, avatar, Support chips and the Admin icon use the `bg-brand-gradient` utility (`globals.css`); table headers get a light-blue wash with blue labels; the Admin tab row became pill tabs with the open tab as a gradient pill (`admin-layout.jsx`). Dashboard stat cards each have their own gradient (Total tenders blue, Shortlisted teal, Pending review violet, Closing soon deep blue) with white text and a soft light circle; they lift on hover. The card-level blue hover of step 126 is replaced by these always-coloured cards.
129. **Switchable colour themes** — the brand colour is now CSS variables (`--brand-50 … --brand-950` in `globals.css`; `tailwind.config.js` reads them), so the whole portal can switch gradient family with `html[data-theme="…"]`. Eleven palettes exist: Blue (default, in use), Aurora, Royal, Sunset, Emerald, Crimson, Gold, Berry, Lagoon, Midnight, Graphite. No picker yet (the user stayed with Blue). Not following the theme yet: the Dashboard chart bars (fixed blue) and the teal/violet stat cards.
130. **Tenders: cards only, card shadows, gradient View tender** — the Tenders list always uses the card layout; the Table/Cards switch and the Compact/Standard/Relaxed spacing switch are removed (the table code stays in the file, unused). Tender cards lift with a light-blue border and a soft blue shadow on hover and settle to a small shadow while pressed (`main li.rounded-xl.border.bg-white` rules in `globals.css`). **View tender** uses the blue gradient with a soft glow.
131. **Admin tabs as count cards** — the Admin tab row (`admin-layout.jsx`) is now five cards: Sources (sky), Keywords (green), Users (violet), Templates (amber), Audit Log (rose), each with an icon tile, an uppercase label and a live count (loaded once while the Admin section is open: `/sources` + `/sources/live` for Sources so it matches "N sources configured", `/keywords`, `/admin/users`, `/templates`, `/admin/audit-logs` total; a failed count shows "–"). The open tab is tinted light blue with a blue border and glow, a gradient icon tile and an "• OPEN" chip; the others lift on hover. Five in a row on desktop, three on medium screens, sideways scroll on phones.
132. **Tender page tabs as small boxes** — Overview, Documents, Notes, History (and the live-tender tabs) in `tender-detail.jsx` are small rounded boxes with a blue icon; the open one is filled with the blue gradient. Counts such as "Documents (3)" show as a small badge. The old hover (which turned a tab dark blue) is removed and the boxes have no hover effect for now (`.tab-box` in `globals.css` also stops the gradient glow on hover).
133. **Whole tender card opens the tender** — on the Tenders page a click anywhere on a card (`TenderCard` in `pages/tenders.jsx`) opens that tender, with a hand pointer over the card. The card's own buttons and links keep their own action (title and View tender open it, the star only shortlists, download only opens the source), and selecting text on a card does not open it.
















### Commits and deploy status (28 Nov 2026)

**Live on Vercel / Render:** up to `4ef69ed` (step 68) — pushed and deployed on 30 Nov 2026 (Render ran the new code about a minute after the push; the new Vercel build has the Middle East texts). Before that: up to `4f56754` (step 61), deployed 28 Nov 2026.

**Deployed on 28 Nov 2026** (oldest first; before that the live site was at `b087881`, step 41). On its first start the backend added the new sources and ran the one-time clean-ups by itself.

| Commit | What it holds | Steps |
|---|---|---|
| `e4d2df9` | Responsive admin tables: fit beside the sidebar on every screen | 42 |
| `87b36fa` | Company keyword list: new sectors, **smart search**, keyword matching fixes (fixes "dredging" and 14 more keywords that find nothing on the live site) | 43 |
| `04a8788` | Search: open tenders first, then closed ones | 44 |
| `8bc8592` | Priority levels: company keywords first, procurement in the middle | 45, 46 |
| `545e4c4` | Back to the same search results after opening a tender | 47 |
| `f4b08be` | New source: Mumbai Port Authority (mumbaiport.gov.in) | 48 |
| `b0e12ba` | Port sources on CPPP / eTenders, one tender from several sources, where to view and apply, city with country | 49–53 |
| `5c499c7` | New sources: Deendayal Port (Kandla) and Cochin Port Authority; source access status list | 54, 55 |
| `af1017d` | Refresh button on the Tenders page; state portal, Gujarat and Karnataka port sources | 56–58 |
| `7d305ad` | Dashboard Refresh works like the Tenders page (GeM Now / Scrape Now kept); Andhra Pradesh checked and left out | 59 |
| `9fae876` | Admins told when a tender source stops working and when it recovers | 60 |
| `4f56754` | Search: "dock" also finds dockyards and drydocking; docs: commit and deploy status | 61 |

**Deployed on 30 Nov 2026:** `f2e3346` AP Maritime Board source (62) · `618ba31` Middle East region (63) · `11d17e2` tenders while portals load (64) · `b450a91` country search, full totals, UAE, Oman (65) · `66a3227` Jordan, Israel, Hebrew glossary (66) · `fe07fb0` faster Middle East, clear "Not working" reasons (67) · `4ef69ed` misspellings and city names (68).

**Pushed to GitHub on 1 Dec 2026 (Vercel and Render deploy from it):** `bbc3369` Europe national portals with TED, sector counts (69) · `85d8ada` Europe batch 1 (70) · `3bdb308` region dropdown with counts, Europe batch 2 (71–72) · `54aaaa9` Europe batch 3, one entry per tender (73–74) · `6ac2175` smart search, Europe batch 4 (75–76) · `d9305ec` Europe batch 5, closest matches first (77–78) · `93cc375` Malta (79) · `f68c786` South America (80) · `2d951d3` North America, UK, Southeast Asia, India whole-portal sources, not-accessible list (81–85) · `e62858e` re-check, Mahatenders off (86).

**Pushed on 1 Dec 2026 (second push, one commit):** step 87 (search order, Saarbrücken) · 88 (Refresh button) · 89 (keyword priority) · 90 (dredging first) · 91 (memory fix that brings Render back) · 92 (one heavy load at a time, heap cap) · 93 (GeM relay fixed).

**Pushed on 1 Dec 2026 (fourth push):** step 95 (keyword "charter"). 
**Pushed on 1 Dec 2026 (fifth push, `45a1d2e` + `baacaa7`; Render and Vercel redeployed):** — step 94 (admin pop-up for system problems), step 96 (ports' own websites), step 97 (official websites on the Sources page).

**Pushed on 2 Dec 2026 (sixth push, `baacaa7..1864f8c`, 12 commits; Vercel and Render redeploy from it):** step 98 India relay and `/api/portal-check` · 99 full title on hover · 100 rows-per-page dropdown · 101 footer and hover card on every screen size · 102 rupees for Indian tenders, dollars for the rest · 103 button hover in sidebar navy · 104 memory: live region reloads spread apart · 105 react-router 7 / zod 4 (website npm audit: 0) · 106 Relaxed view, city and country in Region · 107 Tender Timeline (right column) · 108 live red timeline line · 109 optional card layout. **After this deploy:** check that `MALLOC_ARENA_MAX=2` is in Render → Environment (add it if not); the eight live regions are paused on the live site (Admin → Sources) — turn them on one at a time and watch the Alerts page for "Server memory high" / "Server restarted".

**Pushed on 2 Dec 2026 (seventh push, `1864f8c..`, 7 commits; Vercel and Render redeploy from it):** step 110 New Mangalore missing certificate · 111 skeleton loading · 112 no hover on the admin profile button · 113 header above page content · 114 sidebar hidden scrollbar with fades · 115 forgot-password link and page (UI only) · docs: Maharashtra Maritime Board / Mahatenders check (both left on).

**After the deploy, check:** each new source's first run from Render (Singapore) — Admin → Sources badges and "Source not working" alerts; sources refused from Render need the Vercel Mumbai relay (as GeM). Search "dredging" on the live site should list the GeM dredging tenders.

---

## 22. Roadmap / pending work

**Worldwide tender sources** — region by region, shown **live (not stored)** in the Tenders tab via the Region filter:

1. ~~**TED** (Europe)~~ — **done** (live, see §8)
2. ~~**UK** Find a Tender~~ — **done** (live, see §8)
3. ~~**World Bank**~~ — **done** (live, see §8)
4. ~~**Middle East**~~ — **done** for Saudi Arabia, Qatar, Bahrain, UAE (federal), Oman, Jordan, Israel (live); Kuwait blocked by Cloudflare; Dubai / Turkey not possible (see §8)
5. ~~**Europe national portals**~~ — **done** for France, Germany, Norway, Finland, Netherlands, Poland, Spain, Italy, Switzerland, Ireland, Denmark, Portugal, Sweden, Austria, Greece, Czechia, Latvia, Estonia, Lithuania, Malta (merged with TED); next batches: other European countries, 3 at a time
6. **SAM.gov** (USA, free API key needed; NAICS/PSC codes)
7. **UNGM** (UN agencies), ADB/AfDB, Open Contracting Data Registry (UK Contracts Finder: added 30 Nov 2026 through its OCDS API)

Considerations: live sources depend on each API's speed and rate limits (short memory cache), English titles for matching, and some portals may block foreign servers (the relay approach may be needed again).

Other ideas: a visible "Priority" badge on tenders, a team-editable list of priority phrases, cleaning old mis-scraped rows (e.g. a row titled "Title and Ref.No./Tender ID").
