# Market Delivered and Silverstreak code audit

**15 December 2026 · Revision `0f84eee` · Local review and integration testing**

Every Silverstreak member is a customer. Admin and delivery driver access can each be added independently. I treated `network_admin` as the Silverstreak administrator and `global_admin` as a separate Market Delivered operator. I assumed the platform dashboard and explicitly account-wide assistant connections may keep their platform identity. Silverstreak should be the identity people see throughout tenant-specific flows, including assistant login.

**17 findings remain open, seven high priority and ten medium priority.** Start with tenant-safe account recovery, consistent Silverstreak branding, checkout price confirmation and the fields returned in customer order history. The original numbers are preserved for reference.

## Role combinations

**Finding #2 is closed by design.** The seven invitation sequences I tested produced the four expected access combinations. No separate customer permission or role migration is needed.

| Additional access | Expected and observed access | Test accounts |
| ----------------- | ---------------------------- | ------------- |
| None              | Customer                     | 1             |
| Driver            | Customer + driver            | 2             |
| Admin             | Customer + admin             | 2             |
| Admin and driver  | Customer + admin + driver    | 2             |

I checked the resulting profiles and navigation. Admin and Driver links appeared together for everyone with both roles. Adding driver access preserved existing admin access. These results cover which roles people received. New driver readiness (#9), accepting an invitation on an existing account (#10) and the operator script’s default admin scope (#16) remain separate issues.

[Membership schema](../packages/db/src/network-schema.ts#L67) · [Signup](../packages/core/src/auth.ts#L215) · [Acceptance](../packages/core/src/router.ts#L208) · [Member changes](../packages/core/src/networks.ts#L478) · [Member check](../packages/core/src/router.ts#L87) · [Profile save](../packages/core/src/router.ts#L286) · [Checkout](../packages/core/src/router.ts#L424) · [Users page](../apps/silverstreak/src/pages/admin/users.astro#L84)

## High priority

### 1. Shared-account recovery uses tenant-controlled delivery settings

**Existing integration test and code review.** The credential belongs to a platform identity. The business reset flow selects the requesting tenant’s mail provider and link origin without first requiring a relationship between that tenant and the recipient. An existing test sends reset links for the same global administrator through two freshly created businesses. An administrator can change their tenant’s frontend origin and email provider through the assistant integration. The platform dashboard’s settings route separately requires a global administrator. This puts recovery for a shared or privileged account inside another operator’s communication channel. I did not test against live accounts.

Keep recovery issuance, delivery infrastructure and approved destinations under platform control. Apply the eligible tenant’s verified identity to the message. Check membership or a defined onboarding policy, use an indistinguishable response for ineligible requests, and bind recovery to the intended flow. Test unrelated accounts, multi-tenant members and platform operators separately.

[Account storage](../packages/db/src/auth-schema.ts#L43) · [Business auth setup](../packages/core/src/server.ts#L142) · [Recovery callbacks](../packages/core/src/auth.ts#L237) · [Settings authority](../packages/core/src/networks.ts#L344) · [Assistant settings](../packages/mcp/src/index.ts#L431) · [Platform settings](../packages/core/src/admin-router.ts#L118) · [Existing test](../tests/e2e/platform.spec.ts#L857)

### 3. Tenant communications switch to Market Delivered

**Reproduced with captured email payloads.** I configured a tenant sender and support address, then compared three reset messages for the same test administrator. The addresses were fixtures. No email left the test environment.

| Flow                                               | Subject and sender                                               | Replies and link                             |
| -------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------- |
| Silverstreak account                               | “Reset your Silverstreak password” from the Silverstreak mailbox | Tenant support and storefront                |
| Silverstreak assistant login                       | “Reset your Market Delivered password” from the platform mailbox | No explicit reply address and the admin host |
| Silverstreak account with sender and support unset | Silverstreak display name and subject over the platform mailbox  | No explicit reply address and the storefront |

The assistant setup link, login, outer consent heading, browser title, MCP connection error and server name all expose the platform. The inner consent text correctly identifies the tenant. Invitations and regular verification share the sender fallback. The Contact page hardcodes a Gmail address, so changing support settings does not update it.

Resolve tenant identity before sign-in from the trusted route. Apply it to the sender, replies, subject, link destinations, page title, login, consent, connection management and MCP metadata. Use a verified Silverstreak-facing domain for user-visible links. Validate the tenant sender during provisioning and alert on missing configuration. Keep the shared account authority separate from branding. Update the browser assertion that currently requires the platform name.

[OAuth email setup](../packages/core/src/oauth-routes.ts#L54) · [Sender defaults](../packages/core/src/networks.ts#L275) · [Mail payload](../packages/core/src/email.ts#L27) · [Setup page](../apps/silverstreak/src/pages/mcp.astro#L90) · [Login](../apps/admin/src/Account.tsx#L64) · [Consent](../apps/admin/src/OAuthConsent.tsx#L178) · [Browser title](../apps/admin/index.html#L13) · [MCP response](../packages/mcp/src/index.ts#L117) · [Server name](../packages/mcp/src/index.ts#L154) · [Contact](../apps/silverstreak/src/pages/contact.astro#L10) · [Current expectation](../tests/e2e/platform.spec.ts#L1419)

### 4. The confirmed price can exceed the reviewed price

**Reproduced in Chromium.** Two units at $3.50 each plus $5 delivery showed **$12** at review. After an admin changed the unit price to $6, the same confirmation placed a **$17** order. The customer saw no revised review. No card was charged. This is a changed unit price before placement, separate from later adjustments for shortages.

The form sends IDs and quantities. The server calculates current prices correctly but has no reviewed values to compare. Compare a server-issued quote or expected line prices, fee and delivery details under the placement lock. If anything changed, show the differences and request confirmation again before reserving inventory.

[Review form](../apps/silverstreak/src/pages/order.astro#L177) · [Submission](../apps/silverstreak/src/pages/order.astro#L83) · [Request schema](../packages/core/src/router.ts#L424) · [Pricing](../packages/core/src/operations.ts#L1218)

### 5. Customer order responses contain operational details

**Reproduced with the customer’s own order.** The order history response included the purchase cost, driver phone, free-text cash note and seven internal events. The customer page displayed only a subset. The same helper returns complete rows to customer and administrative views. The business API’s farm listing also returns contact details and notes to all members. The Silverstreak browser proxy omits the farm listing from its allowed routes.

Define explicit customer fields for each response. Keep internal purchase costs, staff notes and audit identifiers private. Decide whether driver contact is needed during delivery and for how long. Test the actual JSON, including a multi-role user viewing their personal orders.

[Order response](../packages/core/src/queries.ts#L34) · [Personal orders](../packages/core/src/queries.ts#L194) · [Farm listing](../packages/core/src/router.ts#L583) · [Storefront access](../apps/silverstreak/src/server/market-proxy.ts#L37)

### 6. Cash updates and delivery completion have different rules across entry points

**Reproduced and covered by existing tests.** A delivery had $8 recorded against $11 due. After settlement at $11, a stale $8 update succeeded and reopened the balance. The standalone cash action replaces the total with no version check. The older delivery action allows completion without the packed-bag check or a cash decision. An existing test marks a driver’s own order delivered this way. The newer completion action checks packing, expected total and shortfall notes.

Apply the same transition checks to all delivery paths. Require an expected cash revision, make retries idempotent, and record deliberate downward corrections with a reason and previous value. Preserve ordinary customer access for drivers.

[Completion checks](../packages/core/src/operations.ts#L1682) · [Cash replacement](../packages/core/src/operations.ts#L1972) · [Older transition](../packages/core/src/operations.ts#L2020) · [Browser routes](../apps/silverstreak/src/server/market-proxy.ts#L21) · [Existing test](../tests/e2e/business-api.spec.ts#L2509)

### 7. Updating weekly hours can double scheduled markets

**Reproduced.** Changing a Friday opening from 9 a.m. to 10 a.m. and running generation changed four upcoming runs to eight on the same four Fridays. Generation identifies a run by market and exact timestamp. Earlier runs remain scheduled, and both sets can be open for orders within the booking window. The new runs can copy the same inventory defaults. The result can split orders and driver trips or sell stock twice.

Identify a weekly occurrence by schedule and market-local date. Reconcile future empty runs, preserve explicit cancellations and require a decision for dates that already have orders. Show admins the affected dates before publishing the change.

[Weekly edit](../apps/silverstreak/src/pages/admin/markets.astro#L41) · [Run lookup](../packages/db/src/recurrence.ts#L58) · [Inventory copy](../packages/db/src/recurrence.ts#L105) · [Uniqueness](../packages/db/src/market-schema.ts#L146)

### 8. Another business’s job failure can interrupt Silverstreak

**Reproduced for scheduling.** With an invalid timezone fixture in an earlier tenant, the platform job failed before generating any Silverstreak runs. A separate Silverstreak run generated four. Both scheduling and market closing iterate tenants sequentially and stop on a thrown error. Their locks are keyed by job alone. A concurrent job in a different network can also cause a skip. The summary reports success if any tenant succeeds, and the weekly-hours form ignores a skipped result.

Isolate errors per network, use network-specific job locks and report failed or skipped networks for retry. Surface failures by default. The current filter hides failures with zero changes under “Include empty runs,” and a tenant skipped after another’s error has no local attempt to inspect.

[Generation](../packages/db/src/jobs.ts#L32) · [Closing](../packages/db/src/jobs.ts#L129) · [History](../packages/core/src/queries.ts#L4) · [Weekly-hours response](../apps/silverstreak/src/pages/admin/markets.astro#L53) · [Failure visibility test](../tests/e2e/business-api.spec.ts#L1639)

## Medium priority

### 9. Newly approved drivers are blocked on their first claim

**Reproduced.** A driver invitation creates an approved profile with empty phone and vehicle. The driver saw “Find orders” and “Claim order,” then received “An approved driver profile is required.” The admin assignment picker also includes these drivers. Saving the missing fields made the claim work. The normal driver layout tests populate both fields before visiting the page.

Use one readiness check for the dashboard, assignment picker and mutations. Keep driver setup reachable, show exactly what is missing and send new drivers there. Display a driver-specific save confirmation. The current confirmation says delivery details were saved.

[Signup](../packages/core/src/auth.ts#L224) · [Dashboard](../apps/silverstreak/src/pages/driver.astro#L22) · [Assignment](../apps/silverstreak/src/pages/admin/orders.astro#L80) · [Write check](../packages/core/src/operations.ts#L278) · [Account message](../apps/silverstreak/src/pages/account.astro#L134) · [Test fixture](../tests/e2e/driver-layout.spec.ts#L65)

### 10. Adding a role to an existing account can look successful without taking effect

**Reproduced locally with production email verification enabled.** An existing customer following a new driver invitation’s “Sign up” instructions received HTTP 200 with no session, no cookie and no error. The invitation remained unused. The storefront redirects to shopping on this response, so the recipient can leave without gaining driver access. “Sign in” preserves the invitation, but “Forgot password?” drops it. Separately, a suspended driver accepted another driver invitation. The app consumed it and returned to the shop with the suspension still in place.

Give existing users a clear “Sign in to add access” path. Carry a pending invitation through account recovery on the server and verify the effective role before redirecting. Preserve suspensions and explain that an admin must review them. Keep the public signup response neutral to protect account privacy.

[Invite copy](../packages/core/src/invitation-email.ts#L42) · [Signup session](../packages/core/src/auth.ts#L84) · [Storefront redirect](../apps/silverstreak/src/pages/account.astro#L87) · [Recovery link](../apps/silverstreak/src/pages/account.astro#L319) · [Existing driver handling](../packages/core/src/router.ts#L238)

### 11. A delivery name change follows the user into other businesses

**Reproduced with two tenants.** After I saved “Partner Recipient” as the delivery name at another business, Silverstreak returned that name in `me`. The address and delivery notes are tenant-specific. Saving a customer profile writes the shared user name, as does a driver profile change that includes a name. Future orders copy that shared name. Existing order snapshots keep their previous name.

Store the recipient name and any driver display name with their respective tenant profiles. Make an account-wide name change an explicit, separately labeled action.

[Profile save](../packages/core/src/operations.ts#L477) · [Driver save](../packages/core/src/operations.ts#L591) · [Order snapshot](../packages/core/src/operations.ts#L1238) · [Tenant profiles](../packages/db/src/market-schema.ts#L39) · [Address test](../tests/e2e/platform.spec.ts#L767)

### 12. Checkout retries can contradict the saved order

**Reproduced.** After placing an order that reserved the last two units, resubmitting the same confirmation returned “Some quantities are no longer available.” The storefront checks current stock before the API can recognize the successful request. The original order still existed. A separate issue arises when a customer reuses the same request ID for an edited cart on the same run. The API returns the old order without comparing items.

Let the placement transaction recognize exact retries before new-order eligibility checks. Store a normalized request fingerprint, reject different contents for a used key, and show the saved order number. Test a lost success response after sellout and after cutoff.

[Storefront checks](../apps/silverstreak/src/pages/order.astro#L54) · [Existing order handling](../packages/core/src/operations.ts#L1122) · [API-only retry coverage](../tests/e2e/business-api.spec.ts#L231)

### 13. Order history misstates quantities and cancellation eligibility

**Reproduced.** One unit was fulfilled from a two-unit order. Both customer and admin cards use requested quantity, so the customer saw “2 × Test pears” with the reduced final total. The card also shows market start instead of the delivery window. A claimed order before cutoff had no Cancel button even though the API permits cancellation. A still-placed order after cutoff keeps the button until its status changes.

Show ordered, fulfilled and unavailable quantities, the delivery window and a clearly labeled cash balance. Return cancellation eligibility and the cutoff from the API. Recheck inside the mutation.

[Shared card](../apps/silverstreak/src/components/OrderCard.astro#L35) · [Cancel button](../apps/silverstreak/src/pages/orders.astro#L74) · [Cancellation rules](../packages/core/src/operations.ts#L1305) · [Fulfillment](../packages/core/src/operations.ts#L446)

### 14. Dates and older records disappear from navigation

**Reproduced for dates.** The API returned four available runs within the two-week window while the storefront showed three tabs with no next page. A direct link to a later run replaces the third tab. Customer history stops at 100 orders. The Users and Invitations lists stop at 100 each, so even an unexpired invitation may become unreachable for revocation in the UI. Inventory uses only the first 100 catalog entries for adding stock.

Provide a date picker or a “More dates” control and stable pagination or search for each list. Test four dates and 101 records, including a still-active invite and a product outside the first page.

[Tabs](../apps/silverstreak/src/pages/order.astro#L109) · [Available dates](../packages/core/src/catalog.ts#L30) · [History](../apps/silverstreak/src/pages/orders.astro#L26) · [Members](../packages/core/src/router.ts#L593) · [Invitations](../packages/core/src/router.ts#L677) · [Catalog](../packages/core/src/router.ts#L366) · [Inventory picker](../apps/silverstreak/src/pages/admin/inventory.astro#L36)

### 15. Visitors sharing a storefront proxy can share login limits

**Deployment-dependent.** Silverstreak’s server makes the upstream calls. The backend uses the address it observes, so unrelated visitors routed through the same frontend address can share a sign-in or recovery budget. The repository documents this behavior. This can interrupt a busy sign-in period. The test server disables normal application limits.

Check production aggregation with anonymous metrics. Enforce visitor budgets at a trusted ingress and use an authenticated proxy mechanism if identity needs to travel between services. Preserve aggregate protection. Test several independent users sharing one proxy.

[Proxy design](../docs/configuration.md#L20) · [SSR request](../apps/silverstreak/src/server/market.ts#L54) · [Address source](../packages/core/src/client-ip.ts#L5) · [Auth limits](../packages/core/src/auth.ts#L255)

### 16. Omitting the admin scope grants platform-wide rights

**Code review.** The trusted admin grant script defaults to `global_admin` when no role is supplied. An operator provisioning a Silverstreak administrator can unintentionally grant access to every tenant. This requires an operator already authorized to run the script against the database.

Require an explicit scope, require the tenant slug for a tenant grant, and make the platform-wide choice conspicuous. Log the actor, subject and scope. Cover an omitted role with a test that verifies the database is unchanged.

[Grant script](../scripts/grant-admin.ts#L14) · [Effective admin access](../packages/core/src/server.ts#L188)

### 17. A failed script download prevents adding the first item

**Reproduced in the mock storefront.** With scripting enabled but script requests interrupted, the plus button appeared and did nothing. The input stayed hidden at zero. As a control, I disabled JavaScript in the browser and successfully reached review through the numeric field. The existing CSS fallback handles the latter case only.

Render the ordinary number field by default. Apply the enhanced styles after installing the handlers. Keep both checks so a failed asset request cannot strand a shopper.

[Server markup](../apps/silverstreak/src/components/QuantityStepper.astro#L16) · [Event binding](../apps/silverstreak/src/components/QuantityStepper.astro#L92) · [Fallback](../apps/silverstreak/src/components/QuantityStepper.astro#L173)

### 18. Automated checks fail before they can reliably flag regressions

**Reproduced locally.** The repository requests Node 24 and CI selects Node 22. The formatting step precedes the build and tests. Four existing files failed that step locally. The browser checks have three stale expectations, and the mobile mock checks run behind an overlapping development toolbar.

Use the repository’s Node version in CI. Format the affected files, update the assertions below, explicitly seed the job history fixture and disable the Astro development toolbar during mock runs. Include the small-screen checks in CI.

[Node requirement](../package.json#L10) · [CI](../.github/workflows/ci.yml#L26) · [Mock server](../playwright.mock.config.ts#L14) · [Review click](../tests/e2e/order-review.mock.ts#L47)

## Decisions for Silverstreak

- **Staff access management.** The Users table shows Member or Administrator. Driver status is on a different page, and the storefront has no action for removing a member from the tenant. Showing both staff roles together and supporting tenant departure are optional improvements. A driver suspension should leave customer access intact.
- **When roles overlap.** Admins can review their own driver status, including after suspension. A driver can also fulfill their own customer order. The latter is explicitly covered by tests. If Silverstreak requires someone else to approve reinstatement or verify a cash adjustment on a personal order, enforce that on the specific action and record both people. [Driver review](../packages/core/src/operations.ts#L1041) · [Admin controls](../apps/silverstreak/src/pages/admin/drivers.astro#L48) · [Own-order test](../tests/e2e/business-api.spec.ts#L2500)
- **Which events deserve a message.** I found outgoing application mail for invitations, verification and recovery. Order placement and cancellation use on-screen notices. Automatic market closure records a cancellation event, and the customer’s default history hides cancelled orders. I found no automated email or SMS for these order changes. A customer could miss a cancellation. If adding notifications, prioritize these cancellations and use the same verified Silverstreak sender, support address and tenant links. [Closing](../packages/db/src/close-markets.ts#L75) · [Customer history](../apps/silverstreak/src/pages/orders.astro#L26)
- **Phone identity.** The driver app opens the phone’s dialer for vendors and customers. Caller ID depends on the line the driver uses. If calls must also appear to come from Silverstreak, use a business calling line or relay. [Vendor call](../apps/silverstreak/src/driver/Trip.tsx#L153) · [Customer call](../apps/silverstreak/src/driver/Trip.tsx#L421)

## Verification and scope

Reviewed the three applications, shared business logic, database schema and migrations, tenant scoping, assistant and authentication flows, background work, operator scripts, deployment configuration, documentation and tests at the revision above. I used an isolated checkout, synthetic accounts, a disposable PostgreSQL 17 database and intercepted mail requests. The primary test run used Node 24.11.1 with Chromium and WebKit. I did not inspect production configuration, real tenant data, live sender verification, inbox delivery, real calls or external service availability. These findings describe the reviewed code and local behavior. They do not establish that a production incident occurred.

| Check                                      | Result                                                                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace and end-to-end TypeScript checks | Both passed                                                                                                                                                                           |
| Production build                           | Passed with bundler warnings                                                                                                                                                          |
| Full end-to-end suite as checked in        | **75/78 passed.** Three Chromium failures. The same three failed on Node 26.13.1.                                                                                                     |
| Focused rerun in a temporary copy          | **3/3 passed** after test-only updates. The 13 additional role and business-flow diagnostics also ran to completion. They recorded several of the defects above.                      |
| Mock order review as checked in            | **2/4 passed.** Both 320-pixel cases timed out. After disabling the development toolbar in the temporary copy, **4/4 passed** at 320 and 1440 pixels.                                 |
| Formatting                                 | Failed on `apps/silverstreak/src/components/GrocerySlip.astro`, `apps/silverstreak/tsconfig.json`, `artifacts/SilverStreak-UX-Audit.html` and `packages/core/src/public-inventory.ts` |

The three failing integration tests were [public storefront](../tests/e2e/platform.spec.ts#L476), [checkout](../tests/e2e/platform.spec.ts#L634) and [admin jobs](../tests/e2e/platform.spec.ts#L1397). The temporary rerun used the current homepage image and About copy, the new quantity controls and itemized receipt, and a seeded zero-impact failed job. A successful scheduling check with no changes creates no row under the [current job rules](../docs/jobs.md#L7). The repository’s tests, configuration and application code remain unchanged.

**Existing protections worth retaining.** Passing tests cover [separated API surfaces](../tests/e2e/platform.spec.ts#L111), [tenant-specific delivery details](../tests/e2e/platform.spec.ts#L767), [concurrent driver claims and limited claim-pool data](../tests/e2e/business-api.spec.ts#L2018), [migration with restricted database privileges](../tests/e2e/business-api.spec.ts#L2273) and [atomic delivery completion](../tests/e2e/business-api.spec.ts#L2895). Preserve these when changing roles or consolidating delivery actions.

## Suggested repair order

1. **Protect recovery and standardize communication.** Check a Silverstreak member, a member of two tenants, an unrelated user and a platform operator. Capture invitation, verification and reset payloads, including assistant login. Verify the sender, reply address, link destination, browser title and visible identity for each permitted flow.
2. **Safeguard orders and cash.** Cover price or address changes during checkout, retries after sellout, restricted customer response fields, partial fulfillment, cancellation before and after cutoff, and two devices editing the same payment.
3. **Fix invitations and driver setup.** Test adding admin and driver access in either order, including after password recovery. Show drivers which required details are missing. Ensure suspending driver access leaves customer and any admin access intact. Make platform-wide grants an explicit choice.
4. **Stabilize scheduling and verification.** Exercise weekly edits with existing orders and cancellations. Simulate one failing tenant and concurrent runs. Ensure the other tenants still run, failed jobs are visible and the corrected checks pass in CI.
