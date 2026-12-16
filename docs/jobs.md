# Scheduling and jobs

The platform runs recurring market generation and automatic closing. Networks
own schedules, inventory defaults, generated market runs, and job history.
Generation identifies weekly dates by schedule and market-local day. Changing
active weekly hours updates eligible future dates in place, preserving stock and
IDs. Dates with orders, cancellations and closed dates keep their existing times.
Review the upcoming dates on the Markets page before saving changes. Existing
duplicates need individual review. Closing expires unshopped orders and allows
started fulfillment to finish.

Each job locks one network at a time. The platform continues through all networks
before reporting failed and skipped network IDs. Retry those networks individually.
Failures are recorded separately after rollback. Only successful runs that change
market dates or orders are recorded. Empty and lock-skipped runs write no history.

Each run stores `impactedEntities`: market dates created or closed, plus orders
cancelled. Checking schedules, locking rows, and writing job/audit history do not
count. The value is committed with the business changes; skipped, rolled-back,
and legacy empty runs remain zero.

The Jobs page, `admin.jobs` and MCP `list_job_runs` show failed jobs and runs
with changes by default. Filtering happens before the 20-row limit. Use **Include
empty runs** or `includeEmpty: true` to include older zero-impact entries.

`npm run dev` runs a local worker: generation daily at 12:00 UTC, closing every five
minutes, and both once on startup. Run manually with:

```sh
npm run jobs:run
npm run jobs:close
```

Business MCP can run jobs within its bound network. Platform scheduled jobs iterate
networks explicitly; an empty platform safely skips work.

On Vercel, only the shared backend project's cron configuration schedules these jobs.
Do not run the local worker against the same production database. The protected
GET endpoints are `/internal/jobs/market-runs` and `/internal/jobs/close-markets`;
they require `Authorization: Bearer <CRON_SECRET>` and are not exposed by the admin
project or Silverstreak. Cron runs only on production deployments. Configure a
separate staging database when verifying schedules.
