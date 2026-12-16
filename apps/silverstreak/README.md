# Silverstreak

A bespoke Astro SSR application on the Market Delivered business API, deployed on
its own Vercel project/domain. It imports no admin UI and exposes no network picker,
network settings, or platform controls. Its homepage uses the supplied photo.

## Local development

From the repository root, use Node 24 and `npm run setup:local`, then configure:

```env
MARKET_API_ORIGIN=http://127.0.0.1:3001
SILVERSTREAK_NETWORK_ID=<the actual Silverstreak network UUID>
```

These values belong in this application's `.env` and are server-only. Register
`http://localhost:4321` as the network's `frontendOrigin`. Run the whole stack with
`npm run dev`, or just this application with `npm run dev:silverstreak`.

### UI preview

From the repository root, run `npm run dev:silverstreak:mock` after installing
workspace dependencies. The preview uses the Astro dev server and needs no API,
database, `.env` configuration, or sign-in.

- [Homepage](http://127.0.0.1:4321/) shows the public layout.
- [Homepage with driver profile](http://127.0.0.1:4321/?profile=driver) shows the
  signed-in navigation. Open **Hello Alex** and choose **Driver**.
- [Driver dashboard](http://127.0.0.1:4321/driver) has links for switching among
  no active trip, shopping, packing, and delivery. **Find orders** shows sample
  orders. Forms and selections can be explored, and changes are disabled.

- [Order with profile setup needed](http://127.0.0.1:4321/order?profile=incomplete)
  shows the setup link above Review Order.
- [Order with profile complete](http://127.0.0.1:4321/order?profile=complete)
  hides the link. Both previews let you select items and review an order.

## Routes

- `/`: full-screen homepage, supplied landscape photo, Order now and About us.
- `/about`: the Silverstreak introduction.
- `/account`: invitation signup, sign-in/reset, delivery details, and sign-out.
- `/order`: public browsing of open markets and available items; sign-in is
  required to select quantities, review, or place an order.
- `/api/inventory`: public JSON with `runs` and `inventory` for Silverstreak's
  open market dates, including prices, images, and available quantities.
- `/orders`: customer order history and eligible cancellation.
- `/driver`: approved drivers claim a market date, shop, pack and deliver.
  See [the two-driver walkthrough](../../docs/workflows.md#shopping-together-and-splitting-deliveries).
- `/admin` and `/admin/[section]`: business administration pages.
- `/mcp`: assistant setup instructions for Silverstreak.
- `/api/mcp`: Bearer-authenticated MCP proxy restricted to Silverstreak's network.
- `/.well-known/oauth-protected-resource/api/mcp`: MCP resource discovery.
- `/trpc/*`, `/api/auth/*`: restricted same-origin business proxy.

The homepage/about page work without an API. Account/order pages require a
configured network and API. The API computes prices, reserves stock, enforces
cutoffs/membership, and records immutable snapshots. Payment remains cash on
delivery. Drivers work in Silverstreak. MCP order inspection is read-only.

The proxy/client always supplies the configured network ID. Incoming headers,
forms, and query strings cannot select another business. Session cookies stay on
Silverstreak's domain; the API validates the actual browser origin against the
network record. Auth and customer responses are never cached.

The public inventory proxy sends no credentials and always uses the configured
network. Its backend endpoint is `/api/public/networks/<network UUID>/inventory`.
Inventory is cached for 60 seconds per network in each API process, with concurrent
refreshes combined, and shared CDN caching for 60 seconds plus 60 seconds of stale
revalidation. Cached browsing may briefly lag stock changes; signed-in order
review and placement still check current stock, membership, and market cutoffs.

## Vercel

Create a project with Root Directory `apps/silverstreak`, allow workspace files
outside the directory, use the Astro preset and Node 24, and attach Silverstreak's
domain. Set the two server variables above for that environment and register the
same HTTPS domain on the network. Use separate staging values for previews.
The API and administrator dashboard are different Vercel projects. OAuth login,
consent, and connection management use the admin site's network-specific flow at
`/oauth/networks/<network UUID>/connect`. The backend's `ADMIN_ORIGIN` must match
that admin site's public origin. Silverstreak requires no additional secrets.

MCP grants bind the network UUID and Silverstreak's registered `/api/mcp` resource.
They cannot access other networks or platform administration, including when the
user has global administrator permission. The admin MCP remains a separate
account-wide connection. See [MCP](../../docs/mcp.md) for the complete boundary.

Local Vite CORS handling is disabled so API endpoints can answer their own
preflight requests with the backend's CORS policy.

Validate with `npm run typecheck -w @market/silverstreak` and
`npm run build -w @market/silverstreak`. The root integration suite exercises the
application alongside the shared backend and the admin dashboard.
