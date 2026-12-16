# Deployment

Use three Vercel projects from the same Git repository and Node 24. There is one
backend deployment, two independent frontends, and one managed PostgreSQL database.

| Project root        | Configuration                                      | Domain example              |
| ------------------- | -------------------------------------------------- | --------------------------- |
| Repository root     | Root `vercel.json`: shared Fastify backend service | `api.marketdelivered.com`   |
| `apps/admin`        | Vite preset and server-side routing proxy          | `admin.marketdelivered.com` |
| `apps/silverstreak` | Astro preset and Vercel adapter                    | Silverstreak's own domain   |

For subdirectory projects, enable access to workspace files outside the Root
Directory and retain the repository lockfile. Build commands and output directories
are committed. The backend can alternatively be imported with `apps/api` as its
root using that directory's `vercel.json`; deploy only one backend project.

## Backend environment

Configure `DATABASE_URL`, `BETTER_AUTH_SECRET`, `ADMIN_AUTH_SECRET`,
`ADMIN_ORIGIN=https://admin.marketdelivered.com`, `RESEND_API_KEY`, `EMAIL_FROM`,
`STOREFRONT_ENCRYPTION_SECRET` and `CRON_SECRET`. `GOOGLE_MAPS_API_KEY` is optional.
Generate a dedicated API encryption key once with `openssl rand -hex 32`. Keep
it stable. Administrator and business secrets must be distinct random values
of at least 32 characters. Preserve an
existing business secret because it also encrypts network email keys.
Use the database provider's verified TLS/pooling configuration; never disable
certificate verification. API instance pools are lifecycle-managed on Vercel.

The shared backend serves business API/browser auth at `/trpc` and `/api/auth/*`,
global dashboard API/auth at `/admin/trpc` and `/admin/auth/*`, and account-wide
assistant access at `/mcp` with its OAuth issuer at `/oauth/auth`. Network-bound
MCP and OAuth routes use `/networks/<id>/mcp` and `/networks/<id>/oauth/auth`.
Silverstreak hosts its network issuer, login and consent pages and exposes its
MCP resource at `/api/mcp`. The admin origin hosts the account-wide connection.
No additional backend deployment is required.
Health endpoints and protected `/internal/jobs/*` run in the same service.

## Frontend environment and domains

Set server-only `MARKET_API_ORIGIN=https://api.marketdelivered.com` on **both**
frontend projects. Silverstreak additionally needs `SILVERSTREAK_NETWORK_ID=<UUID>`.
Set `STOREFRONT_PROXY_SECRET` on Silverstreak using its one-time value from
[Storefront credentials](configuration.md#storefront-credentials). Use separate
credentials per network and environment. Keep database, encryption, session,
mail and cron secrets on the API only.

The administrator frontend proxies `/admin/trpc`, `/admin/auth/*`, `/mcp`,
`/oauth/auth/*`, and OAuth discovery paths to the configured backend. Vite provides
the same forwarding locally. Silverstreak serves its assistant pages at
`/oauth/networks/<id>/` and proxies its fixed network's OAuth, MCP and
discovery routes. Cookies are host-only.
See [MCP](mcp.md) for the exact discovery URLs.

Attach each domain in Vercel Settings > Domains and apply the DNS records Vercel
provides. Register Silverstreak's exact HTTPS origin as its network's
`frontendOrigin` through admin MCP/API or trusted `network:configure` CLI. Set
`ADMIN_ORIGIN` to the admin frontend's exact origin. Authentication callbacks and
invitation links use the relevant frontend domain. Add other businesses by
registering their domains and network context; they share the same backend.

## First deployment

1. Push the repository and configure the shared backend project's production
   environment. Use a new production database or back up the existing database.
2. Deploy the backend. Verify `/health` and `/ready`. On Vercel, `/ready`
   applies pending migrations on first use and verifies database connectivity.
3. From a trusted terminal with production `DATABASE_URL` and
   `ADMIN_BOOTSTRAP_PASSWORD`, run `npm run admin:bootstrap -- owner@example.com`
   if no global administrator exists. Unset the bootstrap password afterward.
4. Create the production business with `npm run network:create -- silverstreak
"Silverstreak" https://your-business-domain.example`, or configure an existing
   business with `npm run network:configure -- slug https://your-business-domain.example`.
   The trusted creation CLI requires the same `STOREFRONT_ENCRYPTION_SECRET`
   as the deployed API. Use the production UUID for Silverstreak.
5. Deploy the admin frontend first. Sign in as a global admin. In **Networks**,
   open Silverstreak’s **Actions** menu and select **Reveal once** or
   **Generate secret**. Set the network ID and secret on Silverstreak's server
   and deploy it. To manage the platform through an assistant, connect through
   **Assistant setup** or `/oauth/connect`.
   Use that connection for account-wide management with explicit network IDs.
   Silverstreak administrators can instead use **MCP setup** on Silverstreak to
   connect only to that network through its public `/api/mcp` address.
6. In **Networks**, open Silverstreak’s **Actions → Edit network**.
   Set **Sender email** and verify the address in the
   platform Resend account and any separate invitation account before sending mail.
7. Verify invitations, login/reset email links, order review/placement/cancellation,
   and statistics. Check foreign origins, missing selectors, and token swaps are
   rejected. Use a test network and staging email credentials first.

## Upgrading existing deployments

For installations using one shared proxy secret, generate an independent
`STOREFRONT_ENCRYPTION_SECRET` for the API. Remove the API's old
`STOREFRONT_PROXY_SECRET` and deploy the API and admin dashboard. Migration
`0009` adds an empty credentials table. No old shared value is reused.
Immediately generate a secret for each existing storefront in **Storefront
credentials**, replace its `STOREFRONT_PROXY_SECRET` and redeploy that storefront.
During the switch, requests with an old signature share the proxy's rate limit.
Routine rotations after migration have a 15-minute overlap.

Verify the sender and coordinate the checkout release across the API and
storefront. All callers of `orders.place` must send the review
value described in [Workflows](workflows.md). Reopen checkout to refresh any
older review forms. Request fresh password reset links after the upgrade.
Reconnect assistants that cached the old network issuer on the admin domain.
Review any already duplicated market dates manually before changing their hours.

## Database and jobs

On Vercel, each backend instance applies migrations under an advisory lock
before handling its first database request. This lets a [cached market check](jobs.md#idle-market-checks-on-vercel)
or a health check run without waking Postgres. SQL assets are included in the
backend bundle. Builds do not require a database. Give preview
and staging deployments their own databases, credentials, and registered origins.
Rolling releases require compatible migrations.

Only the backend project declares scheduled jobs. Supply `CRON_SECRET` and verify
production cron manually. The committed five-minute market-closing job requires
Vercel Pro/Enterprise, or an external scheduler if using a plan limited to daily
cron. PostgreSQL and email delivery remain external managed services.

This repository does not provision hosted projects or deploy automatically until
connected to your Vercel projects.
