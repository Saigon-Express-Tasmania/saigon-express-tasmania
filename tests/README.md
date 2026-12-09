# Catering order tests

Two tests answer one question: can a customer order everything on the catering
menu without being blocked? Both read the live Supabase project named in
`.env.local`, and need `SUPABASE_SERVICE_ROLE_KEY` there. `npm test` runs both,
together with the keyword tool's tests and the link checker (`npm run test:e2e`).

## 1. Every item, size, option and suburb: `npm run test:catering`

`tests/catering-orders.test.ts` (Vitest, about a minute). Nothing is written:
no order, no email, no Stripe session. Run it after changing the catering menu,
options, prices, delivery suburbs or the delivery fee settings.

It loads the menu with the website's own code and builds each order the way the
customer's browser does. Then it runs the order through the checks the Edge
Functions make before they save it: prices, option surcharges, the delivery fee,
the pickup rules and the product SKUs. It covers:

- every item, in every size, with each option on its own;
- every delivery suburb: the website's fee must equal the server's, and be at
  least the minimum;
- whole orders: paid and quote, delivered (nearest and farthest suburb) and
  picked up, plus a cart with both kinds of item. For paid orders it also
  checks that what Stripe charges equals the total the website showed.

A failing test is named after the item or suburb, with the server's own error
message, such as "The price for Spring Roll Box has changed".

The Edge Functions are written for Deno. `vitest.config.ts` points their `npm:`
imports at `node_modules` or at the stand-ins in `tests/stubs/`, and
`tests/setup/deno.ts` gives them a `Deno.env` that reads `.env.local`. The test
repeats the order of checks that `createOrderCheckoutSession`
(`_shared/order.ts`) and `createPendingCateringOrder` (`_shared/catering-order.ts`)
make before saving. If you add a check there, add it to the test too.

## 2. Ordering in a real browser: `npm run test:e2e:orders`

`e2e/orders/catering-order.spec.ts` (Playwright). A guest opens an item, picks
a size and an option, fills in the review form, chooses delivery or pickup and
confirms. The order goes to the deployed Edge Functions in Stripe **test**
mode.

- **Paid items** go all the way to the Stripe test checkout page. The test
  checks that the saved order's total equals the one the website showed, then
  deletes that test draft order. No email is sent.
- **Quote items** (the platters with sizes) by default stop at the website: the
  test answers the `catering-order` request itself, because a real quote
  request emails staff (`order_notify_email`). To send them for real, set
  `CATERING_E2E_QUOTE=1`. Each one then emails staff once, and the test cancels
  the test order afterwards.

It runs only against a local site, and blocks any order request that is not in
Stripe test mode. By default Playwright starts `npm run dev` on port 3099. If a
dev server is already running, which Next allows only one of per folder, reuse
it:

```powershell
$env:PLAYWRIGHT_REUSE_SERVER = "1"; $env:PLAYWRIGHT_BASE_URL = "http://localhost:3000"; npm run test:e2e:orders
```

To send the quote requests too:

```powershell
$env:CATERING_E2E_QUOTE = "1"; npm run test:e2e:orders
```

`npm run test:e2e` (the link crawler) never runs these order tests.
