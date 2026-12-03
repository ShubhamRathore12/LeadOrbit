# LeadOrbit — Lead Management & Sales CRM

LeadOrbit captures every lead, sends it to the right rep, and makes sure each lead gets a timely follow-up. It covers the core LeadSquared / Talisma workflow in a faster, simpler product.

## Quick start

```bash
npm run setup     # install deps, create the SQLite DB, seed demo data
npm run dev       # API on :4000, web app on http://localhost:5180
```

Demo logins (password `password123`):

| Role | Email | Sees |
|---|---|---|
| Admin | admin@leadorbit.io | Everything, including users, settings and the API key |
| Manager | manager@leadorbit.io | All leads and configuration |
| Agent | rohan@leadorbit.io | Only their own leads and tasks |

New companies can sign up at **/signup**. Each one gets its own isolated workspace with a 14-day free trial.

To wipe the database and reseed it: `npm run db:reset -w apps/api`

## Features

| Area | What you get |
|---|---|
| **Lead capture** | Hosted and embeddable web forms (iframe or raw HTML), a REST capture API (`x-api-key`), CSV import with column auto-mapping, and manual entry. UTM params are tracked, and a honeypot blocks spam. |
| **Deduplication** | Email and phone are checked live in the UI, during import (skip or update), and on form/API capture (the existing lead is enriched and the repeat submission is logged). |
| **Routing** | Round-robin auto-assignment over a configurable pool, plus rule-based assignment through automations. |
| **Lead management** | Search, filters (stage, owner, source, tag, score), sorting, pagination, bulk move/assign/tag/delete, and CSV export. |
| **Lead 360°** | A clickable stage path, a profile, a unified timeline (notes, calls with outcome and duration, emails, meetings, WhatsApp, system events), tasks, and a score. |
| **Pipeline** | A drag-and-drop Kanban with value totals per stage and optimistic updates. |
| **Tasks** | Overdue / today / upcoming buckets, priorities, team view for managers, and a badge in the sidebar. |
| **Lead scoring** | Rules on profile fields and engagement counts (e.g. "≥1 meeting = +15"). Scores update automatically on every change. Leads are labelled Hot, Warm or Cold. |
| **Automations** | Triggers: created, stage changed, updated. Conditions: AND rules, including on custom fields. Actions: assign (round-robin or a named user), tag/untag, move stage, create a task, send an email template, send WhatsApp, or call a webhook. Each run is counted and written to the lead's timeline. |
| **Email inbox (two-way)** | Each rep connects their own mailbox: Gmail / Google Workspace or Microsoft 365 with OAuth, or any IMAP/SMTP provider (Zoho, Titan, Hostinger, cPanel…) with an app password and auto-detected server settings. Incoming and sent mail syncs to each lead's timeline (threaded, newsletters ignored, unknown senders become leads). Replies go out from the rep's own address and land in their Sent folder. Passwords and tokens are encrypted at rest (AES-256-GCM). |
| **Unified inbox** | Email and WhatsApp conversations in one place, with Unanswered / Mine filters, threaded replies, a safe HTML email viewer, and WhatsApp templates. |
| **Analytics** | KPIs compared with the previous period, a lead-flow trend, funnel by stage and value, source ROI, activity mix, score bands, and a team leaderboard. |
| **Security** | See [Security](#security) below. |
| **WhatsApp Business** | Meta Cloud API: a two-way chat inbox, approved templates, bulk WhatsApp campaigns, read/delivered ticks, and new leads created automatically from inbound messages. Includes a 24-hour service-window warning and webhook signature verification. |
| **Zapier / Make / n8n / Pabbly** | A native Zapier app in `integrations/zapier` (7 instant triggers, 4 actions, 1 search) plus a REST API v1 with upsert, search, activities, tasks and REST-hook subscriptions. |
| **Webhooks** | 10 events, HMAC-SHA256 signed, 3 automatic retries, a delivery log with payloads, one-click retry and a test button. |
| **Telephony** | **Exotel** (Indian ExoPhones) or **Twilio** click-to-call: rings the rep first, then bridges the lead. Duration, outcome and the call recording are logged on the lead. Exotel inbound calls are matched to leads (or create one) through a Passthru URL. Without a provider, the button uses the device dialer. |
| **Response-time SLA** | Every new lead gets a first-response deadline, which can count business hours only. The first call, email, meeting, WhatsApp or SMS from a rep stops the clock. The owner gets a warning before the deadline. On a breach the owner and managers are notified, and the lead can be auto-reassigned. Live countdown chips, an SLA filter, and dashboard KPIs (average first response, compliance %, per-rep response time). |
| **Multi-company SaaS** | Self-serve signup gives each company an isolated workspace. Every query is scoped to the tenant automatically. Plans (Starter ₹2,499, Growth ₹7,999, Enterprise ₹24,999 per month) set feature gates and user/lead limits. Razorpay Subscriptions handles payments, with a signed webhook. Lapsed workspaces become read-only, with no data loss. Includes a billing page with usage meters and history, and a platform console with MRR, every workspace, and plan/trial overrides. |
| **Themes** | Light, dark and system themes, remembered per browser and applied before first paint. |
| **Bulk Email & WhatsApp** | Send to a filtered segment or to leads picked in the list. Messages go through a **RabbitMQ** queue (see below), paced per sender, with automatic retries, pause/resume, and an automatic pause when a mailbox hits its daily limit or its sign-in breaks. |
| **Delivery tracking** | A per-campaign report showing **delivered, opened, bounced, failed, pending and skipped** counts, with delivery and open rates, a per-recipient status and the reason for every failure. Includes *Retry failed* and CSV export. Bounce notices (RFC 3464 DSNs) arriving in the sender's inbox are matched to the original email automatically. WhatsApp shows Meta's delivered/read receipts. |
| **Consent** | One-click unsubscribe (RFC 8058 `List-Unsubscribe-Post`, plus a confirm page that's safe from email link scanners). WhatsApp STOP/START. Hard-bounced addresses are suppressed from future campaigns. |
| **Custom fields** | Text, number, date, select, checkbox and long-text fields. Usable in forms, CSV import/export, the API, automations, scoring, templates (`{{custom.key}}`) and list columns. |
| **Notifications** | An in-app bell plus desktop notifications for lead assignment, WhatsApp replies, task assignment, and reminders 15 minutes before a task is due. |
| **Saved views** | Save any filter combination as a personal or team-shared smart list. |
| **UX** | A ⌘K global search, a responsive layout that works on mobile, and toasts and empty states throughout. |

## Tech stack

- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, TanStack Query, React Router, Recharts, lucide icons
- **Backend:** Node.js, Fastify 5, TypeScript, Prisma ORM, Zod, JWT, Nodemailer, ImapFlow + mailparser
- **Queue:** RabbitMQ (amqplib) for bulk sending, with an in-process fallback for development
- **Database:** SQLite in development (no setup needed). For production, change `provider` in `apps/api/prisma/schema.prisma` to `postgresql`.
- **Multi-tenancy:** AsyncLocalStorage holds the request's organisation. A Prisma query extension adds `orgId` to every read and write, and refuses writes that have no tenant.

```
apps/
  api/   Fastify REST API  (src/routes/*, src/services/* = business logic: leads, scoring, automation, assignment, email)
  web/   React SPA         (src/pages/*, src/components/*)
```

## Bulk sending & delivery tracking

```
campaign ──► Delivery rows (QUEUED, the outbox) ──► RabbitMQ: leadorbit.email / leadorbit.whatsapp ──► workers
                                                       │  .retry.30s / .2m / .10m  (TTL, back to the main queue)
                                                       └─ .dead                    (messages a worker crashed on)
workers: claim QUEUED→SENDING (idempotent) → throttle per sender → send → SENT / FAILED / retry / pause campaign
later:   bounce DSN in the inbox → BOUNCED · open pixel → OPENED · WhatsApp webhook → DELIVERED / READ
```

- **Why RabbitMQ, not Kafka:** this is a task queue. Each message needs an ack, a retry with backoff, a dead-letter queue and a rate-limited consumer, which RabbitMQ does natively. Kafka is built for event streams and replay.
- **Nothing is lost or sent twice.** The `Delivery` table is the source of truth; the queue only carries ids. Duplicate messages are harmless because the claim is atomic. If the broker is down, a sweeper re-publishes anything not yet queued. Sends interrupted by a crashed worker are reported as failed (retryable) rather than risking a double send.
- **Errors are classified.** SMTP 4xx, timeouts and WhatsApp 429/5xx are retried up to 3 times. SMTP 5xx (unknown user, rejected) fails that recipient. A daily limit or auth failure pauses the whole campaign with the reason shown.
- **What "delivered" means.** For email, it was accepted by the recipient's server and no bounce came back. For WhatsApp, Meta confirmed delivery. Opens use a tracking pixel, so they are a lower bound.

Run it:

```bash
RABBITMQ_PASSWORD=$(openssl rand -hex 16) docker compose up -d rabbitmq   # then set RABBITMQ_URL in apps/api/.env
npm run worker -w apps/api        # optional: dedicated workers (set RUN_WORKER=false on API nodes), scale horizontally
```

Without `RABBITMQ_URL`, the API uses an in-process queue with the same behaviour. That's fine for development or a single server.

## Security

- **Authentication.** JWT (HS256, algorithm pinned) and bcrypt (cost 12). Changing or resetting a password revokes every existing session. Login is rate-limited per IP and account, and unknown emails take the same time as known ones (no account enumeration).
- **Authorization.** Roles are enforced on the server, agents only reach their own leads (including through tasks), and every database query is scoped to the tenant automatically.
- **Startup checks.** The server **refuses to start in production** with a missing, short or placeholder `JWT_SECRET`, without `APP_URL`, or with free demo billing left on. Platform admins have no default and can't be claimed through signup.
- **HTTP hardening.** Helmet security headers (CSP, HSTS in production, nosniff, frame options). CORS lets only the app origin call the logged-in API; public endpoints are open but carry no credentials. Rate limits apply per user, per IP for anonymous traffic, and per route for login, signup and forms.
- **SSRF protection.** Webhook URLs and mail-server hosts can't target private, loopback, link-local or cloud-metadata addresses (IPv4, IPv6 and mapped forms). Redirects aren't followed, and requests time out.
- **Signed callbacks.** WhatsApp (required in production), Razorpay, call callbacks, unsubscribe links and OAuth state are all HMAC-signed and compared in constant time.
- **Untrusted content.** Inbound HTML email renders in a sandboxed iframe with a strict CSP: no scripts, forms, frames or meta-refresh. CSV exports neutralise spreadsheet formulas (`=`, `+`, `-`, `@`). Zod validates every input.
- **Secrets.** Mailbox passwords and OAuth tokens are encrypted with AES-256-GCM. Logs redact authorization headers and API keys.

Report vulnerabilities privately to the maintainers rather than in a public issue.

## Configuration (`apps/api/.env`)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Prisma connection string |
| `JWT_SECRET` | **Required in production**: 32+ random characters (`openssl rand -hex 32`) |
| `ENCRYPTION_KEY` | Key for mailbox credentials at rest (defaults to `JWT_SECRET`). Never change it once set. |
| `RABBITMQ_URL`, `RUN_WORKER` | Bulk-sending queue, and whether this process also runs workers |
| `TRUST_PROXY` | `true` behind nginx or a load balancer (real client IPs for rate limits) |
| `GOOGLE_CLIENT_ID/SECRET`, `MICROSOFT_CLIENT_ID/SECRET/TENANT` | "Sign in with Google / Microsoft" for mailboxes |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Optional. Sends real email when set. |
| `PUBLIC_URL` | The public HTTPS URL of the API. Needed for WhatsApp and Twilio callbacks and for email open tracking. |
| `APP_URL` | The web app origin. Used for CORS and for links in emails and webhooks. Required in production. |
| `PLATFORM_ADMINS` | Comma-separated emails that can open the Platform console. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_PLAN_STARTER` / `_GROWTH` / `_ENTERPRISE` | Real subscription billing. Point the Razorpay webhook at `<PUBLIC_URL>/api/public/billing/razorpay`. |
| `BILLING_DEMO` | With no Razorpay keys, billing runs in demo mode: choosing a plan activates it without charging. Set this to `false` in production. |

WhatsApp, Exotel and Twilio credentials are entered per workspace in the app under **Integrations**, not in `.env`. `apps/api/.env.example` lists every setting.

### Plans

| | Trial (14 days) | Starter | Growth | Enterprise |
|---|---|---|---|---|
| Users / leads | 5 / 1,000 | 5 / 5,000 | 20 / 50,000 | 200 / 1M |
| Automations, custom fields, API & Zapier, webhooks, SLA timers | ✓ | ✓ | ✓ | ✓ |
| WhatsApp, telephony, bulk campaigns | ✓ | | ✓ | ✓ |
| SLA auto-reassignment | ✓ | | | ✓ |

Plans are defined in `apps/api/src/lib/plans.ts`. The server enforces every gate and returns `402` with `UPGRADE_REQUIRED`, `LIMIT_REACHED` or `SUBSCRIPTION_INACTIVE`.

## Capture API

```bash
curl -X POST http://localhost:4000/api/public/leads \
  -H "Content-Type: application/json" -H "x-api-key: <Settings → API>" \
  -d '{"name":"Asha Verma","email":"asha@example.com","phone":"+919800000000","source":"Facebook Ads"}'
```

## Deploy for free (Render + Neon)

One Render web service runs the API and serves the built web app on the same URL. Data lives in a free Neon Postgres database, because Render's free disk is wiped on every restart.

1. **Database.** Create a project at [neon.tech](https://neon.tech). Copy the **direct** connection string (turn "Connection pooling" off), for example `postgresql://user:pass@ep-xxx.region.aws.neon.tech/neondb?sslmode=require`.
2. **App.** In [Render](https://render.com), choose **New → Blueprint**, then pick this repository. Render reads `render.yaml` and generates `JWT_SECRET` and `ENCRYPTION_KEY` for you. Fill in these three variables:
   - `DATABASE_URL`: the Neon string from step 1
   - `PLATFORM_ADMINS`: your email address
   - `ADMIN_PASSWORD`: 12 or more characters
3. **First deploy.** It builds the web app, creates the tables, and creates your admin workspace (Enterprise, active). Sign in at `https://<service>.onrender.com` with the email and password from step 2. You can then remove `ADMIN_PASSWORD`.

Free-tier notes:
- The service sleeps after about 15 minutes with no traffic. The first request after that takes about 30–60 seconds, and mailbox sync and the send queue pause while it sleeps. A free [UptimeRobot](https://uptimerobot.com) monitor on `/api/health` every 10 minutes keeps it awake.
- Without `RABBITMQ_URL`, bulk sends use the in-process queue, which is fine for one instance. For a real broker, a free [CloudAMQP](https://www.cloudamqp.com) "Little Lemur" plan works: set `RABBITMQ_URL`.
- `BILLING_DEMO=false` means paid plans need `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`. Set `BILLING_DEMO=true` while trying the app out.
- For email, WhatsApp, OAuth and telephony, add the same variables listed in `apps/api/.env.example`. OAuth redirect URLs use your `onrender.com` URL.

## Roadmap

Knowlarity telephony, an opportunities module, GST invoices for subscriptions, and a mobile app with offline check-ins.
