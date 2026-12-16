# Networks and access

A network owns the business records for one delivery operator. PostgreSQL is shared;
application scoping and composite foreign keys enforce ownership. Platform user
identities share a name and credential across businesses. Addresses, driver
approvals and orders belong to each business.

## Onboarding another business

1. In the global dashboard, select **Networks → Add network**. Enter the
   business name, a unique slug and the storefront URL (`frontendOrigin`).
   You can also create networks through the admin API or MCP.
2. Assign its existing owner with `networks.setMember`, or use the trusted CLI to
   create an invitation for `network_admin`.
3. Use **Actions → Edit network** to set the [sender email](configuration.md#email-support-and-location)
   if you skipped it during creation. Configure location settings through the global admin API.
4. In **Networks**, use **Actions → Reveal once** to get the new network’s
   [storefront secret](configuration.md#storefront-credentials). Deploy its frontend with that
   server-only secret and the fixed network UUID. Attach `X-Network-Id` to
   requests sent to the shared API.
5. Expose `/api/mcp` and its resource-discovery route using `@market/mcp/proxy`
   with the frontend's fixed network UUID. Have the owner connect through that
   frontend's MCP setup page. Serve the network OAuth and discovery routes
   on the same origin. Silverstreak provides setup at `/mcp` and connection
   management at `<frontendOrigin>/oauth/networks/<id>/connect`.
   The grant stays restricted to that network even if the owner gains global
   permission. See [MCP](mcp.md) for routing and discovery details.

The separate admin connection at `ADMIN_ORIGIN/oauth/connect` follows current
account-wide permissions and requires explicit network IDs in business tools.

No backend deployment or database is created per business. Browser authentication
uses the registered frontend origin and host-only cookies; use a same-origin
server/proxy as Silverstreak does when the business has an unrelated domain.

## Roles

Every member has customer access. Driver and network administrator permissions
can be added independently or together.

- `member`: customer access and, with an approved driver profile, driver operations.
- `network_admin`: business operations and invitations within its assigned network.
- `global_admin`: platform administration. Grants use the trusted CLI. Admin API
  routes check this role and do not infer it from a selected network.

```sh
npm run admin:grant -- owner@example.com global_admin
npm run admin:grant -- operator@example.com network_admin silverstreak
npm run invite:create -- operator@example.com network_admin silverstreak
```

A network slug is mandatory for network-scoped CLI actions. Missing selectors
never silently choose the oldest business. A network ID is public context, not
an API secret or permission grant. Invalid or deleted networks fail explicitly.
