# Workflows

## Silverstreak customers

- `/` introduces Silverstreak; `/about` explains the service.
- `/account?invite=...` accepts an invitation. Existing users choose **Sign in to
  add access**. Password recovery resumes the invitation in the same browser for
  one hour. Reopen the original invitation if switching devices. A new driver
  invitation cannot lift a suspension.
- `/account` supports sign-in, password recovery, sign-out, and delivery details.
- `/order` lists open market dates and available inventory. The API calculates
  prices, validates the saved address and cutoff, and reserves stock atomically.
  Items priced per pound use ¼ lb steps for orders, stock, and purchases.
  Enter 0.25 for ¼ lb, 0.5 for ½ lb, or 1.75 for 1¾ lb. Other units require
  whole quantities. Each line rounds to the nearest cent before adding delivery.
- `/orders` shows order items, estimates/final totals, fulfillment state, and eligible
  cancellations. Cash is collected on delivery; this stack does not charge a card.

Send `orders.place` a unique `requestId`, `runId`, `items` and `review` from
`checkoutReview` in `@market/api/checkout`. Compute it from the reviewed run,
recipient, profile and priced lines. A change to those details triggers a fresh
review before reservation. Exact retries return the saved order even after sellout
or cutoff. Reusing the ID with different contents fails.

Personal order history shows the delivery window, requested and fulfilled quantities
and any shortfall. Customers can cancel placed or claimed orders while the date is
scheduled and before cutoff. The API rechecks eligibility when cancelling.

## Business operators and drivers

Silverstreak administrators open **Admin** from their profile menu. Real routes
under `/admin` provide tabs for orders, users,
farms, produce, markets and weekly hours, date-specific inventory, and job history.
MCP setup remains at `/mcp` and is linked from the same navigation. All pages use
Silverstreak's fixed API context and require business administrator access.

Silverstreak requests an explicit list of non-cancelled order statuses by default.
`orders.mine` and the default scope of `orders.list` return customer fields only,
including for drivers and administrators. Staff notes, driver contact details,
purchase costs and internal events stay out of personal history. Network-wide
`orders.list` requires administrator access. Omitting `statuses` or passing `[]`
returns all statuses. Filtering happens in SQL before pagination. **Show cancelled
orders** is preserved when paging.

In **Orders** (`/admin/orders`), choose a market date or search by customer,
order ID, phone or delivery address. **Needs attention** groups failed
deliveries and unavailable orders. Expand an order to see item shortages,
delivery details, history and the driver assignment. An order that has
progressed beyond the claim stage needs a replacement driver for a handoff.

In **Markets** (`/admin/markets`), expand a market to edit its address, review
upcoming dates or change weekly hours. The time zone locks after the first
date is created. Choose an existing weekday to edit its saved hours, or
**Add weekly hours** for a new day. Dates with orders keep their hours and
fees. Pausing a schedule preserves existing dates. Each upcoming date links
directly to its orders and inventory.

In **Inventory** (`/admin/inventory`), select a market date and search by item
or farm. Total quantity includes reservations. **Hidden** includes stock from
inactive farms. Saving changes applies to the selected date unless you choose
**Use these defaults for future dates**. Repeating preserves later custom
overrides. Inventory becomes read-only at the ordering cutoff.

**Jobs** (`/admin/jobs`) shows failures and runs with changes by default.
Filter by job or failure, then open a row to review counts and errors.
**Include empty runs** also shows older zero-impact entries. **Run scheduling
job** reports how many dates it created, even when no new history entry is
needed.

In **Farms** (`/admin/farms`), search by name, location or phone. Use **No
produce** or **Missing phone** to find farms that need attention. Expand a row
to edit the farm, call the grower, or view and add produce. Drivers assigned
to orders see the farm's phone and notes while shopping. Deactivating a farm
hides its produce from shoppers and preserves existing orders and inventory.

In **Produce** (`/admin/produce`), search by produce or farm name, filter by
farm or category, or choose **Missing images**. Expand a listing to edit its
details, preview a photo and save the image separately. Existing inventory or
a recurring inventory template locks the farm and sale unit. **Duplicate**
copies the listing details into a new draft without its image, prices or stock.
Follow **Inventory** from a listing to set prices and stock for a market date.

In **Users** (`/admin/users`), search by name, email, phone or vehicle. Expand a
row to update contact numbers and the driver's vehicle, or grant and remove
Silverstreak administrator access. Account names and sign-in emails are shared
across businesses and stay read-only here. Another administrator must change
your own admin access.

Use **Drivers** within Users to review, approve, suspend or reinstate a driver.
The previous `/admin/drivers` address opens this view. Driver access is
independent of customer and administrator access. Before suspending a driver,
check **Orders** for assignments that need to be handed off.

Use **Invite someone** on the Users page or the MCP invitation tool to email a
signup link valid for seven days. Both use the network's Resend configuration.
Review invitation history and revoke pending links in **Invitations**.
The CLI can create a link for manual sharing. The Users list contains only
members of this business. Network settings use the API or MCP. Global-role
grants use the trusted CLI.

Approved drivers need a driver phone and vehicle on file before
claiming orders or appearing in the assignment picker. The driver dashboard
links to any missing setup. Ready drivers open **Driver** (`/driver`) and resume
their active market trip. A single workspace moves through **Shop → Pack →
Deliver** for both one order and multiple orders. Shopping is combined by vendor;
packing shows one customer bag at a time; delivery shows the address, directions,
phone, notes, and cash due. **View orders** contains the individual order details.
**Find orders** opens the claim pool. A trip picker appears only when there is
another active market date to choose. Driver phone and vehicle are editable in
the account page.

### Shopping together and splitting deliveries

1. Both drivers sign in with their own approved profiles. The person assigning
   bags needs Silverstreak administrator access. If neither driver has that
   access, each can claim their own orders before shopping.
2. One driver opens **Find orders** and claims the date for a combined list.
   For more than 100 orders, claim each batch and check the unclaimed count.
   Use **View orders** to release individual orders before starting. Start
   shopping while the market is open, before unstarted orders expire.
3. Use one phone to record the combined quantity and total vendor cost per
   product. During a shortage, review the suggested split across customers.
   Mark sold-out products **Unavailable**. Check the shortage summary before
   **Finish shopping** locks the quantities and calculates customer totals.
4. Label each bag with the customer name and short order number. Confirm each
   bag against its list, then tap **Bag packed**. To correct a packed item
   before departure, uncheck it in **View orders** and repack it.
5. Use **Hand off an order** to choose the other driver and confirm each transfer.
   Match the bag number and address on the receiving phone. Open **Driver**
   or wait for the next refresh. Each driver sees their own assigned stops.
6. **Change stop** lists addresses. **Mark on the way** updates the order
   status. Use **Directions** and **Call customer** as needed. Confirm the
   customer and cash when the bag is delivered. For a missed stop, use
   **Couldn’t deliver** and leave a reason. The order stays open for a retry.

Changes require a connection. If a save is interrupted, check the refreshed
trip before repeating it. Saved progress follows the driver account. Draft
purchase fields survive a round trip to **Find more orders** in the same
workspace, but a full page reload discards unsaved edits.

### Driver API

The driver API uses these trip-level procedures (amounts are integer cents):

- `driver.workspace({ runId? })` returns `{ trips, trip }`. Without a run ID it
  selects an in-progress trip before an unstarted trip, then the earliest market
  date. With no active work it returns `trip: null`. An explicit run ID can reopen
  an assigned completed trip. Another driver's trip is never returned.
- `trip` contains the market, run, all assigned orders, the complete vendor
  shopping list, cash records, `progress`, and `actions`. Progress includes the
  current `step` (`shop`, `pack`, `deliver`, or `complete`), recorded purchases,
  packed items, delivered orders, and outstanding cash. `actions.startShopping`
  and `actions.finishShopping` report current eligibility. These are hints;
  mutations recheck their rules inside transactions.
- `driver.packOrder({ orderId })` confirms the whole bag in one transaction.
  Repeating it leaves already packed items unchanged.
- `driver.handoff({ orderId, driverId })` uses the existing administrator
  assignment rules and checks the sender still owns the order under lock.
  The receiving driver must be approved and ready in the same network.
- `driver.completeDelivery({ orderId, expectedTotalCents, amountCents, note })`
  records cash and completes delivery together. The bag must be packed, the total
  must still match, and a cash shortfall needs a note. Repeating an identical
  successful completion does not duplicate events.
- `driver.reportDeliveryIssue({ orderId, note })` records a failed delivery in
  one transaction. Delivered orders with unpaid cash stay active until settled
  with `orders.recordCash`.

The workspace supplies `cashRecordedAt` for each order. The driver UI sends
that value as `expectedCashRecordedAt` on completion or cash updates so stale
forms cannot overwrite a newer collection. Lowering an amount requires the
current version and a note. The per-order delivery endpoint also checks the
bag and recorded cash before marking the order delivered.

Existing per-order, batch shopping, allocation, and packing procedures remain
available. The trip shopping list includes every assigned order for the market
run, regardless of order-list pagination. MCP provides read-only order inspection alongside
catalog and scheduling tools. Silverstreak's `/api/mcp` connection is bound to
Silverstreak; the admin MCP requires explicit network IDs.

Approved drivers can claim orders, shop and pack them, then record delivery and
cash. Suspended drivers cannot claim work. Orders preserve the customer and item
snapshots from placement; later catalog/address edits do not change those records.

## Platform administration

Global administrators can search and add networks in **Networks**. Each row’s
**Actions** menu lets them edit the name, slug, storefront URL and sender email, view statistics,
copy the network ID and manage [storefront credentials](configuration.md#storefront-credentials).
Use **Assistant setup** for account-wide setup and `/oauth/connect` to manage connections.

Network provisioning also works through the admin API or admin MCP. Network administrators can manage membership and operational settings
through MCP. Only global administrators may change the slug, registered origin
and email routing. Silverstreak's `/mcp` setup page offers its
network-only connection; consent and disconnection use
`<frontendOrigin>/oauth/networks/<id>/connect`. Silverstreak has no network picker.

Driver UI renders can be regenerated with
`npx playwright test tests/e2e/driver-layout.spec.ts` after
starting `npm run test:db`. Phone and desktop screenshots for no orders, one
order, and three orders are saved under `artifacts/playwright/driver/` and attached
to the Playwright HTML report.
