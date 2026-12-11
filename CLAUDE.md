# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Repository layout

One repo, three deployables that share a single Supabase project:

- **`src/`** — public website: Next.js 16 App Router (React 19, Tailwind 4, next-intl). Deployed to Netlify from the `prod` branch.
- **`admin/`** — admin dashboard: Vite + React SPA (HashRouter, shadcn/ui). Uses the root `node_modules`; `admin/vite.config.ts` pins React to the root copy and aliases a few modules from `src/` (franchise-resource viewers/types). Deployed to Netlify from the `admin` branch.
- **`supabase/`** — Postgres migrations, Deno Edge Functions (`supabase/functions/*`, shared code in `_shared/`), and HTML email templates (`supabase/emails/`).

`scripts/` holds one-off Node data/migration/seed scripts (scraping, image optimization, R2 uploads); `refs/` is untracked reference data. Both, along with `admin/` and `supabase/`, are excluded from the root `tsconfig.json`, ESLint config, and Next's dev watcher.

`fbposter/` is a separate Python app (uv, Typer CLI, PySide6 UI) that makes posts (Claude plans, writes and checks; Gemini draws, or real menu photos are used) and publishes draft files to the Facebook Page. It has its own `.env` and is not deployed. From the website it only reads `scripts/blog-brand-brief.md`, the seed posters in `refs/`, the trends from `scripts/seo-keywords.mjs`, which it runs, and, read-only, the live `sitemap.xml` and the Supabase database (`core/shop.py`: published menu and catering items, active promotions, stores, `site_url`, and with `SUPABASE_SERVICE_ROLE_KEY` only per-product sales totals; it must never select customer columns or `order_items.customisation`). If you rename those tables or columns, update `core/shop.py`. In database mode (on when `SUPABASE_SERVICE_ROLE_KEY` and R2 are both set up, unless `FBPOSTER_DATABASE=off`) it also reads and writes the `fb_*` tables it shares with the admin (`core/db.py`, `core/posts.py`) and uploads images to R2 under `facebook/` only (`core/r2.py`); `uv run fbposter db import` shows what the one-time upload of its local files would send, `--apply` sends it, and `db status` counts the rows. `uv run fbposter sources` is free and shows what it read. Run its commands from that folder: `uv run pytest`, `uv run ruff check .`. Its tests mock all HTTP; never call the live Graph API or pass `--live` unless the user asks. `generate` and `seeds update` cost money, so ask before running them. `seeds/descriptions.jsonl` is paid for and made once: never delete or regenerate it. `core/generate.py` must not be able to publish, which a test checks. See `fbposter/README.md`.

## Commands

```powershell
npm run dev              # public site on :3000
npm run build            # Next build (Turbopack)
npm run build:netlify    # Next build with --webpack (used for Netlify)
npm run lint             # ESLint for the Next app (ignores admin/scripts/supabase)
npm run cache:revalidate [-- tag ...]    # clear the live site's data cache (all tags, or the ones named); --local, --site-url, --list

npm run admin:dev        # admin SPA via Vite (:5173)
npm run admin:build      # tsc -b admin + vite build
npm run admin:lint

npm test                                  # all website tests in order, stopping at the first failure: keyword tool, test:ai, test:thank-you, test:catering, test:e2e, test:e2e:orders
npm run test:e2e                          # Playwright; starts `next dev` on :3099
npx playwright test e2e/broken-links.spec.ts -g "<title>"   # single test
$env:PLAYWRIGHT_REUSE_SERVER = "1"; $env:PLAYWRIGHT_BASE_URL = "http://localhost:3000"; npx playwright test   # against an already-running server

npm run test:catering                     # Vitest: every catering item/size/option/suburb against the server's checks (read-only, live data)
npm run test:ai                           # Vitest: the admin AI assistant's price maths, checks and tool schemas, and the blog writer's HTML, checks, keywords, seasons and photo parsers (no network)
npm run test:thank-you                    # Vitest: the thank-you email's review-link choice and send rules (fake database and mailer)
npm run test:e2e:orders                   # Playwright: guest catering orders in Stripe test mode (see tests/README.md)
```

Blog posts can be written by `npm run blog:generate -- [--type seo|recipe|news] [--draft|--dry-run]` (`scripts/generate-blog-post.mjs`, Claude calls in `scripts/lib/blog-ai.mjs`) or by the admin AI assistant's Blog scope; both use the same writing rules (`scripts/blog-writing-rules.md`), brand brief, keywords and checks. The generator picks an unused `/news` keyword from `seo_keywords`, writes with the trends, about 40 relevant internal pages and the photo thumbnails in view (our own product photos matched by code, and Pexels/Unsplash/Pixabay/Openverse/Wikimedia Commons, all but Unsplash copied to R2), runs `checkArticle`, revises once if it fails, and saves to `blog_posts` (with `primary_keyword`) using the service-role key; a post still failing is saved as a draft. Publishing clears the `blog-posts` cache through `scripts/revalidate-cache.mjs`. Keys come from the admin's settings (`ai_settings`) or `.env.local`. Run logs and previews go to `refs/blog-generator/`. A paid run (even `--dry-run`) costs about US$0.3–0.8: ask first.

`npm run seo:keywords -- <command>` (`scripts/seo-keywords.mjs`, storage in `scripts/lib/keyword-store.mjs`) keeps the keyword list in the `seo_keywords` table (it was `docs/seo/keywords.csv`) and needs `SUPABASE_SERVICE_ROLE_KEY`: `volumes` gets search volumes from the Google Ads API, `discover` finds product and store phrases with no keyword, and `trends` collects what is searched now into `refs/seo-trends/latest.json`, which fbposter reads (keep that file's shape), and into `seo_trend_runs`/`seo_trend_items`. See `docs/seo/README.md`.

The website's tests are the Playwright crawler in `e2e/` and the catering order tests (`tests/README.md`). `tests/catering-orders.test.ts` runs the website's code and the Edge Functions' `_shared` code together under Vitest (`vitest.config.ts` maps their `npm:` imports and `Deno.env`); it repeats the order of checks the functions make before saving an order, so keep it in step when you add one. `e2e/orders/` places real test-mode orders and runs only through `playwright.orders.config.ts`, never in `npm run test:e2e`. The Google Ads and trend code (`supabase/functions/_shared/seo/`) has mocked tests: `node --test scripts/lib/google-ads.test.mjs scripts/lib/trend-sources.test.mjs`.

Supabase (CLI via `npx supabase@latest`, project must be linked):

```powershell
npm run supabase:push                                       # db push pending migrations
npm run supabase:functions:deploy                           # every function in supabase/config.toml
npm run supabase:functions:deploy -- checkout stripe-webhook   # a subset
```

Deploy: `deploy.bat` builds both apps, then fast-forwards `main` into the `prod` and `admin` branches and pushes them (must be on a clean `main`); Netlify builds from those branches. `npm run deploy:netlify[:draft]` is a direct Netlify CLI deploy of the public site using `.env.production`. New Edge Functions must get a `[functions.<name>]` block in `supabase/config.toml` to be included in the deploy-all script.

## Public site architecture (`src/`)

- **Routing**: every page lives under `src/app/[locale]/` (`en` default with no prefix, `vi` prefixed — see `src/config/localize.ts`, `src/i18n/routing.ts`). Locale middleware is `src/proxy.ts` (Next 16 renamed `middleware.ts` → `proxy.ts`). Use `Link`/navigation helpers from `@/components/link` / `@/i18n/navigation`, not `next/link` directly.
- **Page pattern**: `app/[locale]/**/page.tsx` are thin async server components that fetch data and pass it as props to a `"use client"` view in `src/views/` (e.g. `menu/page.tsx` → `views/Menu.tsx`). Put page UI in views, data loading in the page.
- **Data layer**: `src/lib/supabase/*.ts` wraps queries. `server.ts` is a server-side client using the publishable (anon) key, so RLS applies everywhere — there is no service-role key in the Next app. Read paths are cached with `unstable_cache` keyed by tags in `CACHE_TAGS` (`src/config/settings.ts`) with `SHORT_`/`LONG_REVALIDATE_SECONDS`. Do not put boot-time/`Date.now()` values in cache keys (see `cache-instance.ts`) — it defeats Netlify's durable data cache.
- **Cache invalidation**: the admin calls `POST /api/revalidate` (`src/app/api/revalidate/route.ts`) with `CACHE_REVALIDATE_SECRET` and tag names; tags must be in `REVALIDATE_TAG_LIST`. `npm run cache:revalidate` (`scripts/revalidate-cache.mjs`) makes the same call from the command line: the site comes from the `site_url` setting and the token from admin's `VITE_CACHE_REVALIDATE_SECRET` (or `.env.local` with `--local`). When adding a new cached dataset, add its tag to `CACHE_TAGS` so the admin can invalidate it.
- **i18n / site content**: static strings in `messages/{en,vi}.json`; admin-editable overrides and site settings are loaded at runtime from Supabase (`localization.json` in the storage bucket + settings table, `src/lib/supabase/site-content.ts`) and exposed via `SiteContentContext`.
- **Commerce**: three separate carts/flows — à la carte menu (`CartContext`), catering (`CateringCartContext`, guest + member), and wholesale B2B (`WholesaleCartContext`, tiers, daily inventory). Checkout, order creation, Stripe, courier quotes (Transdirect), and emails all run in Edge Functions; the site calls them via `src/lib/supabase/edge-functions.ts`. Stripe test/live is selected by `NEXT_PUBLIC_STRIPE_MODE`; the secret keys live only in Edge Function secrets. GST/tax and delivery-fee logic is duplicated between `src/lib`, `admin/src/lib`, and `supabase/functions/_shared` — keep them in sync.
- **Order attribution**: new catering and wholesale orders record the visit's first `utm_source`/`utm_medium`/`utm_campaign` and `fbclid_present` (never the click id), only after "Accept all" in the cookie banner. The website reads them in `src/lib/order-attribution.ts`, `_shared/order-attribution.ts` checks them, and they are saved in the `orders`/`draft_orders`/`archived_orders` columns (triggers carry them from draft to order to archive). Keep them out of anything customer-facing, Stripe and emails. `/go/<campaign>/<page>` (`app/[locale]/go/…/route.ts`) is a short tracked link that leads only to sitemap pages.
- **Member portal** (`/member/*`) serves franchise partners and wholesale members (resources hub, menu academy, catering shop); access is driven by privileges in `user_profiles` (`src/lib/privileges.ts`).

## Admin architecture (`admin/`)

Pages in `admin/src/pages/`, routes in `admin/src/App.tsx`. Talks to Supabase directly with the signed-in admin's session (RLS via `public.is_admin()`), invokes Edge Functions (`admin-partner`, `send-email`, `email-template`), and uploads media straight to Cloudflare R2 from the browser (`admin/src/lib/r2-client.ts`, `VITE_R2_*` env). After content edits it triggers the public site's `/api/revalidate`.

**AI assistant** (sparkles button in the header, right-hand panel): the browser runs the agent loop and the tools (`admin/src/contexts/AiAssistantContext.tsx`, `admin/src/lib/ai/`) with the admin's own session; each model step goes through the `admin-ai` Edge Function, which holds the keys, calls Claude (chat, and one-off `task` calls: image checks, web research, describing pictures, the playbook) or Gemini (images) and streams NDJSON. Scopes live in `admin/src/lib/ai/scopes/` (`menu`, `blog` and `facebook`, each with its prompt in `knowledge.md` and the brand brief from `scripts/blog-brand-brief.md`). Write tools never write directly: they make proposals (before → after) that the admin applies, unless the chat's Auto-apply is on; applying and undoing re-check the record first. Prices are worked out in code (`scopes/menu/pricing.ts`), and catering rows are checked with `admin/src/lib/catering-pricing.ts`, a copy of `_shared/catering-catalog-price.ts`: keep them in step. Logs: `ai_conversations`, `ai_interactions` (every model or image call, written only by the function) and `ai_changes` (every proposed row and its status); the AI log page is `/ai-log`. **API keys live in `public.ai_settings` (service role only), saved from the Settings page through `admin-ai`; never put them in `public.settings`, which every website visitor can read.** The function falls back to the `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` secrets.

**Blog & SEO scope** (`admin/src/lib/ai/scopes/blog/`): writes and edits `blog_posts` and the keyword list. The model researches with the `web_search`/`web_fetch` server tools (`admin-ai` passes them through, resends on `pause_turn` and keeps the code-execution container), looks at photo thumbnails, and sends the article as markdown to `create_blog_post`/`update_blog_post`, which render it (`scripts/lib/blog/article.ts`), check it (`checks.ts`: links only to pages in the sitemap or database and to sources this chat really searched or fetched) and only then propose it. New posts are drafts; `set_blog_post_status` (publish/schedule) is never auto-applied. Applying a post (`admin/src/lib/ai/blog-apply.ts`) stores its photos (Unsplash hotlinked, others converted to WebP and uploaded to R2) and its related posts. Third-party keys (Pexels, Unsplash, Pixabay, YouTube, Pinterest, the Google service account and Ads token) and the `seo_config` options live in `ai_settings`, saved from Settings → Blog & SEO through `admin-ai`; the admin-only `admin-seo` Edge Function uses them for photo search/lookup/download, trend runs, Google Ads keyword data and the sitemap. Keywords and trends are in `seo_keywords`, `seo_trend_runs` and `seo_trend_items` (admins and the service role only), edited on the SEO Keywords page (`/seo-keywords`); a post's target keyword is `blog_posts.primary_keyword`. **`supabase/functions/_shared/seo/` and `scripts/lib/blog/` are imported by Node (type stripping, Node ≥ 22.18), the admin (Vite) and, for `_shared/seo`, Deno: keep them runtime-neutral (fetch and WebCrypto only, no `npm:`/`node:` imports or Deno globals, erasable TypeScript, `.ts` import extensions).** `scripts/lib/blog/` uses `marked`, so Deno must not import it.

**Facebook posts** (the assistant's `facebook` scope, the `/facebook` page, two Settings cards) do in the admin what fbposter does, sharing its data through the `fb_*` tables (`supabase/migrations/20261210150000_facebook_posts.sql`): `fb_config` (brief, playbook, event pages, models), `fb_seed_pictures` (old pictures, each described once and paid for: never re-describe in bulk), `fb_archive_posts`, `fb_trend_snapshots`, `fb_web_research` (one row per Hobart day), `fb_posts` and `fb_publish_events`. The scope only makes drafts: `save_post_draft` proposes an `fb_posts` insert like any other proposal, and **it has no publish tool and must never import `admin/src/lib/facebook/page-api.ts`** (a test checks); the `fb_posts_guard` trigger also stops a signed-in admin from setting any status but draft or rejected. A person publishes, schedules or deletes on the `/facebook` page through the `facebook-page` Edge Function, which holds the Page token in `fb_settings` (service role only, like `ai_settings`; never in `public.settings`), refuses a post that changed since its dry run (digest) or that looks like an earlier attempt, claims the row before posting, never retries a write, and records an unclear answer as `unknown`. `marketing-trends` collects trends with `_shared/seo/trend-sources.ts` and the same setup as `admin-seo` (Settings → Blog & SEO, P1 keywords as seeds) into `fb_trend_snapshots`; `npm run seo:keywords -- trends` saves its runs there too, and fbposter reads them. Images are drawn by Gemini or made from menu photos on a canvas (`scopes/facebook/images.ts`, logo and font from `fbposter/brand/`), go to R2 under `facebook/posts/` (seeds under `facebook/seeds/`) and carry the IPTC AI label when drawn (`xmp.ts`). These are ports of fbposter and of the keyword tool; keep them in step: `scopes/facebook/checks.ts` and `planning.ts` ↔ `fbposter/…/core/generate.py`, `prompts.ts` ↔ `generate.py`/`seeds.py`/`trends.py`, `look.ts` ↔ `images.py`, `xmp.ts` ↔ `imagegen.py`, `images.ts` ↔ `layout.py`, `_shared/facebook/*` ↔ fbposter's `graph.py`/`publisher.py`/`history.py` (the digest, claim and duplicate rules must match).

**Thank-you email** (customer email asking for a Google review): sent by the admin-only `order-thank-you-email` Edge Function (`_shared/order-thank-you-email.ts`) when staff mark an order Completed in the Fulfil dialog with its checkbox ticked (the default), or by hand with the Send thank-you button (details page, Fulfil dialog, archived orders). It records `thank_you_email_sent_at` on `orders` / `archived_orders` (a trigger carries it into the archive) and won't send twice unless resent on purpose. The review link is the order's restaurant's (`requested_pick_up_store_id ?? store_id`), else the default, from the `google_review_links` setting (JSON, edited in the Settings page's Google review links card; `admin/src/pages/Settings/googleReviewLinks.ts` and `_shared/google-review-links.ts` must stay in step). The `order_thank_you` template is seeded by its migration (reference copy `supabase/emails/order-thank-you.html`) and must be synced to Brevo from the Emails page before it can be sent.

## Edge Functions (`supabase/functions/`)

All functions set `verify_jwt = false` in `supabase/config.toml` and handle auth themselves (`_shared/auth.ts`). Important bundling rule (from `.cursor/rules`): import `_shared` modules with **static** `import` statements using `.ts` extensions — dynamic `import()` of shared files is not bundled and fails at runtime with `ERR_MODULE_NOT_FOUND`. A new `_shared` module must be reachable through static imports from each consuming function's `index.ts`; redeploy every affected function after changing shared code.

## Environment

Copy `.env.example` → `.env.local` (Next) and `admin/.env.example` → `admin/.env` (admin). Key vars: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_STORAGE_BUCKET`, `CACHE_REVALIDATE_SECRET` (must match admin's `VITE_CACHE_REVALIDATE_SECRET`), `USE_UNPUBLISHED_PRODUCTS`. Storage bucket and RLS setup SQL is in `README.md`.

## Conventions

- Path alias `@/*` → `src/*` (Next) and `admin/src/*` (admin).
- Prettier: 2 spaces, double quotes.
- Remote image hosts must be listed in `next.config.ts` `images.remotePatterns` (product media now comes from the R2 CDN `cdn.saigonexpress.com.au`).
