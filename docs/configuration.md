# Configuration

## Environment

The root `.env.example` is the reference. The backend needs `DATABASE_URL` and the
stable `BETTER_AUTH_SECRET` (32+ characters). The latter signs business sessions
and encrypts per-network email credentials; rotating it requires a deliberate
credential migration.

The same backend also requires a distinct `ADMIN_AUTH_SECRET` (32+ characters)
and `ADMIN_ORIGIN`. The backend port defaults to 3001; the dashboard defaults
to 5173. `API_HOST=0.0.0.0` is appropriate for containers. Node 24 is the supported
runtime. Global auth has no dependency on a network record.

`RESEND_API_KEY` and `EMAIL_FROM` are required for production email. Development
without a provider prints account links to local API logs. `CRON_SECRET` protects
scheduled endpoints. `GOOGLE_MAPS_API_KEY` enables address lookup; manual address
entry and the rest of the API do not require it.

## Storefront credentials

| Location             | Variable                       | Source                                                                                                                  |
| -------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Market Delivered API | `STOREFRONT_ENCRYPTION_SECRET` | Generate once per environment with `openssl rand -hex 32`. Keep stable and separate from session, cron and tenant keys. |
| Silverstreak server  | `SILVERSTREAK_NETWORK_ID`      | In **Networks**, use Silverstreak’s **Actions → Copy network ID**                                                       |
| Silverstreak server  | `STOREFRONT_PROXY_SECRET`      | One-time secret from Silverstreak’s **Actions** menu                                                                    |

Keep these secrets out of browser bundles. The admin frontend requires neither
secret in its environment. Keep a secure backup of the platform key. Changing
it without migrating the encrypted rows makes existing secrets unreadable.

1. Sign in to the Market Delivered dashboard as a global administrator. Find
   the storefront domain in **Networks** and open that row’s **Actions** menu (…).
   Use **Edit network** to check the network ID and URL.
2. Select **Reveal once** for a newly created network. The admin API, MCP and
   trusted creation CLI provision a random secret without printing it. For a
   pre-existing network without a key or a revoked key, select **Generate secret**.
3. Confirm, copy the secret into the matching storefront server environment
   and redeploy that storefront. Closing or refreshing the page loses the
   one-time display. If you lose the value, use **Rotate secret**.
4. During rotation the new key and its immediate predecessor both work for
   15 minutes. Deploy the new value during this window. For suspected exposure
   use **Revoke secret** first to stop trusting both keys, then generate a replacement.
   The API caches encrypted rows for up to five seconds. Revoke affects visitor
   address verification only. It does not disable the storefront or sign users out.

The API keeps AES-256-GCM ciphertext in `storefront_credentials`, authenticated
against the network UUID. Only global admins can manage these credentials.
The change endpoint returns plaintext once, with caching disabled. Network
settings, MCP and audit records never receive the value. The audit log records
the actor, network and action.

## Visitor request limits

Silverstreak signs the visitor address, network ID, method, path and timestamp.
The API accepts fresh signatures for up to one minute on the corresponding
storefront routes. Missing or invalid proofs use the direct client address,
so visitors can share a proxy's request budget during a configuration gap.
Direct Vercel requests use its ingress-provided address. Other deployments use
the socket address. A separate pre-lookup budget for signed traffic allows
3,000 units per ingress address and 6,000 total per minute per API process.

Before authentication, each API process allows 300 request units per client per
minute and 6,000 units total. Inventory, readiness, and invitation requests cost
five units; RPC batches count every operation and allow at most ten. Limits return
`429` with `Retry-After`. `/health` is exempt. Process-local limits supplement
deployment-level traffic protection; authentication retains its persistent limits.
CORS origins are cached for 30 seconds, readiness for one second (including
failures), and missing inventory networks for five seconds. Transient inventory
errors are retried. Request logs redact password-reset credentials in URL paths.

## Registered business frontend

A network's `frontendOrigin` is an HTTP loopback origin in development or an HTTPS
origin in production, with no path, credentials, query, or fragment. Configure it
through admin `networks.create`/`networks.update`, MCP, or the trusted
`network:create`/`network:configure` CLI. Missing configuration fails explicitly.
There is no shared global business URL or inferred/default network.

Each business supplies its own frontend and fixed API context. Silverstreak stores
`MARKET_API_ORIGIN` and `SILVERSTREAK_NETWORK_ID` in its server environment. Its
cookie proxy preserves the real browser Origin and overwrites incoming selectors.
Use separate staging values for previews.

## Email, support, and location

Set **Sender email** (`emailFrom`) when creating a network or under
**Networks → Actions → Edit network**. Verify the address in the platform
Resend account and any separate invitation account. Clearing the sender stops
invitations and account email.

Replies go to the sender unless the network has an explicit `emailReplyTo`
override. To remove an override, a global administrator can set it to `null`
through `networks.update` or account-wide MCP `update_network`. The stored
`supportEmail` has no effect on replies or Silverstreak's website.
Silverstreak maintains its public address in [the Contact page](../apps/silverstreak/src/pages/contact.astro).

Account recovery and verification always use the platform provider. Only
invitations use the optional encrypted network key. Invitations link to the
registered storefront's `/account`. Use the admin API or account-wide MCP for
the invitation provider key, US location and timezone defaults, and Places search bias.

Presentation belongs to each bespoke frontend. Silverstreak does not load theme,
logo, color, or network-branding settings from the API.

## Administrator frontend

`apps/admin` calls `/admin/trpc` and `/admin/auth` through its own origin.
It also hosts account-wide assistant pages at `/oauth/login`, `/oauth/authorize`,
and `/oauth/connect`, and proxies `/mcp`, `/oauth/auth/*`, and OAuth discovery.
Vite forwards these API paths to `API_PORT` locally. On Vercel, set server-only
`MARKET_API_ORIGIN` to the backend origin. Keep database and session secrets
on the backend. Set `ADMIN_ORIGIN` to the dashboard's exact HTTPS domain.
Silverstreak hosts its own network-bound assistant at `/api/mcp` along with
the corresponding login, consent, issuer and discovery routes.
The network's registered `frontendOrigin` must match Silverstreak's public domain.

## Catalog images

Enable Cloudflare Images on one platform account. Set these on the shared backend
only; omit all three to leave uploads disabled:

- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID.
- `CLOUDFLARE_IMAGES_API_TOKEN`: an API token restricted to that account with
  Cloudflare Images Read and Edit permissions.
- `CLOUDFLARE_IMAGES_DELIVERY_HASH`: the account hash from its
  `https://imagedelivery.net/<hash>/<image-id>/<variant>` delivery URLs. This is
  different from the account ID.

Create these public named variants in Cloudflare Images (strip image metadata):

| Variant         | Suggested settings            |
| --------------- | ----------------------------- |
| `thumbnail`     | 160 × 160, cover              |
| `produceCard`   | 640 × 480, cover              |
| `produceDetail` | Up to 1600 × 1600, scale down |

See [direct uploads](https://developers.cloudflare.com/images/storage/upload-images/direct-creator-upload/)
and [named variants](https://developers.cloudflare.com/images/optimization/hosted-images/create-variants/).
Apply database migrations as usual, then restart the backend. No webhook, R2 bucket,
or frontend Cloudflare credentials are needed. Existing catalog entries without
images continue to work.

In Silverstreak, save a produce listing, then open its editor under
`/admin/produce` to upload, replace, describe, or remove its image. The browser
uploads directly to Cloudflare and calls the API to register the completed image.
Image changes save independently of the produce text fields. Dashboard image
uploads accept JPEG, PNG, WebP, and AVIF up to 10 MB; Cloudflare enforces its own
upload format and size limits for all clients.

Assets are created only after the backend verifies upload completion and the
network/uploader metadata set when issuing the upload URL. Associations live in
`assets.metadata`, e.g. `{"produce_id":"<uuid>"}`; the backend validates the
produce belongs to the same network. A unique index allows one image per produce
listing. Delivery is public; admin authorization protects image management.
Additional JSON metadata is retained, but farm image associations are not yet
implemented.

New uploads use Cloudflare custom image IDs shaped as
`produce/<network-id>/<uuid>`, providing a folder-like namespace per network.
Existing images with plain UUID IDs continue to work. Custom ID paths support
public delivery; Cloudflare does not support signed private delivery for them.

Replacing an image requires the current asset ID and atomically removes its
`produce_id` metadata before registering the replacement. The previous asset stays
in the library; administrators can delete it through MCP. Deletes remove the
Cloudflare image and database row. If a completed upload is abandoned before
registration, it remains in Cloudflare; automatic orphan cleanup is not included.
