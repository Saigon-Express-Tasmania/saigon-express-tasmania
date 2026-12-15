# SEO keywords

The keyword list Saigon Express Tasmania targets in search, and the routine for keeping it up to date. It was built on 2026-12-04 from the live menu, catering range, wholesale catalogue and the 8 store locations.

| Where | What it is |
| --- | --- |
| `seo_keywords` table in Supabase | **Source of truth.** One keyword per row: group, priority, target page, and Google Ads data once imported. Edit it on the admin's **SEO Keywords** page, or ask the AI assistant (Blog & SEO). It replaced `keywords.csv` on 2026-12-10 (`export --csv` still writes one). |
| `seo_trend_runs`, `seo_trend_items` tables | What is being searched now, from `trends` or the admin's **Refresh trends** (SEO Keywords → Trends). Runs older than 120 days are dropped. |
| [KEYWORDS.md](KEYWORDS.md) | Readable report generated from the table. Don't edit it by hand: run `build`. |
| [negative-keywords.txt](negative-keywords.txt) | Negative keywords for Google Ads campaigns. |
| [`scripts/seo-keywords.mjs`](../../scripts/seo-keywords.mjs) | Tool to export, get Google Ads data, collect trends, discover new keywords, audit page copy and rebuild the report. It needs `SUPABASE_SERVICE_ROLE_KEY` in `.env.local`. |
| Admin → Settings → **Blog & SEO** | The photo library, YouTube, Pinterest and Google keys, and the options (trend sources and searches, Google Ads account and location, web searches per step). The command-line tools use them too, and fall back to `.env.local`. |

## How the list is organised

**Columns of the keyword list**

| Column | Meaning |
| --- | --- |
| `keyword` | Lowercase search phrase. Keywords count as the same when only their accents differ, so one row covers `banh mi` and `bánh mì` (Google Ads counts them together too). Australians mostly search unaccented, so use that form in titles and the accented form in body copy. |
| `language` | `en` or `vi`. Vietnamese keywords target the `/vi` pages. |
| `keyword_group` (`group` in exports) | `brand`, `cuisine`, `dish`, `location`, `catering`, `wholesale`, `franchise`, `modifier`, `question`, `blog` (topics for the blog post generator: recipes, guides, seasonal), `vietnamese`, or `unsorted` (new ideas waiting for review). |
| `category` | Sub-group: menu group, store, wholesale category, season… |
| `priority` | `P1` = high intent and volume, target now. `P2` = solid long tail. `P3` = niche or blog content. Before any Google Ads data is imported, these are estimates. |
| `target_page` | The one page that should rank for the keyword. `/menu/[item]` and `/catering/[item]` mean the matching item page; `/stores/<slug>` is a store's own page; `/menu?category=<alias>` is a menu category; `/vi/...` means the Vietnamese page. |
| `notes` | Season, meaning of a Vietnamese keyword, where a keyword came from. For `/news` rows two markers matter: `season Nov-Dec` (only written in those months, and ahead of other topics then) and `research` (search the web for current dates, events and places before writing). Rows in category `Recipes` are used by `--type recipe`. |
| `season_start`, `season_end`, `needs_research` | The two markers above as columns (months 1-12; a range may wrap past December). Set from the notes when a keyword is saved; the admin's dialog can also pick the season months. |
| `status` | `active`, `paused` (kept, not offered for posts) or `retired`. |
| `source` | Where the row came from: `csv` (the original list), `manual`, `discover`, `planner`, `ads`, `trend` or `assistant`. |
| `avg_monthly_searches`, `competition`, `cpc_low_aud`, `cpc_high_aud`, `monthly_searches`, `volume_updated` | Filled in by `volumes` from Google Ads, or by `import` from a Keyword Planner export. When the Ads account shows ranges only (`1000-10000`), the lower bound is stored. |

**One keyword, one page.** Two pages chasing the same keyword compete with each other. To move a keyword, change its `target_page` instead of adding a second row. The same goes for blog posts: each has one `primary_keyword`, and the generator and the assistant refuse a keyword another post already has.

**Stores** (for location keywords). Each store has its own page, and its suburb's keywords point there:

| Store | Page | Also targets |
| --- | --- | --- |
| North Hobart, 335 Elizabeth St | `/stores/north-hobart` | New Town, West Hobart, Lenah Valley, Moonah |
| Saigon Lounge & Bar, 329 Elizabeth St | `/stores/saigon-lounge-bar-north-hobart` | bar and dinner searches in North Hobart |
| Hobart CBD, 95 Liverpool St | `/stores/hobart-cbd` | Battery Point, Salamanca, South Hobart |
| Sandy Bay, 236 Sandy Bay Rd (Halal-certified) | `/stores/sandy-bay` | halal keywords, Dynnyrne, Mount Nelson, Taroona |
| Kingston, Channel Hwy | `/stores/kingston` | Kingston Beach, Blackmans Bay, Margate |
| Glebe Hill Village, Howrah | `/stores/glebe-hill-howrah` | Eastern Shore: Rokeby, Bellerive, Rosny, Lauderdale |
| Sorell, 12a Gordon St | `/stores/sorell` | Midway Point, Dodges Ferry, Richmond |
| Sorell, Gateway Shopping Centre | `/stores/sorell-gateway` | Forcett, Lewisham, Carlton |

The slugs, public names and nearby suburbs are set in [`src/lib/store-pages.ts`](../../src/lib/store-pages.ts). A new store in the `store_locations` table gets a page automatically, with generic copy, until it is given an entry there.

**Seasonal keywords:** Christmas and end-of-year catering (push from November). Lunar New Year / Tết catering (6 February 2027; push from early January).

## Updating the keywords

Run the tool from the repo root. `npm run seo:keywords -- <command>` and `node scripts/seo-keywords.mjs <command>` both work. Run it with no command for the full help. It reads and writes the `seo_keywords` table with `SUPABASE_SERVICE_ROLE_KEY` (in `.env.local`; never commit it), and needs Node 22.18 or later (it loads the TypeScript modules it shares with the admin).

```powershell
node scripts/seo-keywords.mjs stats
```

### Every quarter: refresh search volumes from Google Ads

Once [Google Ads is connected](#connect-google-ads-and-search-console), one command does it:

```powershell
node scripts/seo-keywords.mjs volumes --reprioritise
```

It counts searches in Tasmania. `--location Australia` counts the whole country. `--reprioritise` and `--add-new` work as described in step 3 below; here `--add-new` adds Google's ideas for our website and our P1 keywords. Then commit the report. The AI assistant can also look up volumes for a few keywords (`research_keywords`).

Without the connection, do it by hand:

1. Export the keywords to check, for example all P1 and P2 English keywords:

   ```powershell
   node scripts/seo-keywords.mjs export --priority P1,P2 --lang en --out keywords-to-check.txt
   ```

2. In Google Ads, go to **Tools → Planning → Keyword Planner → Get search volume and forecasts**. Paste the list, set the location to **Tasmania** (or Australia) and the language to English, then download the **Keyword Stats (.csv)**. Keyword Planner's own CSV format works as is.
3. Import it:

   ```powershell
   node scripts/seo-keywords.mjs import "$HOME\Downloads\Keyword Stats 2027-03-01.csv" --reprioritise
   ```

   - `--reprioritise` re-ranks non-brand keywords by volume: 100+ searches/month → P1, 20+ → P2, otherwise P3. Change the cut-offs with `--p1 200 --p2 30`.
   - `--add-new` also adds Keyword Planner's own ideas as `unsorted` rows. Use it after **Discover new keywords** in Keyword Planner. Then give each new row a group and target page on the SEO Keywords page, or delete it.

4. The report `KEYWORDS.md` rebuilds automatically. Commit the report.

### Any time: what is being searched now

```powershell
node scripts/seo-keywords.mjs trends
```

This collects searches and topics that are popular or rising, and saves them in `refs/seo-trends/` (`latest.json`, plus one file per day) and, with the service-role key, as a run in the database. [fbposter](../../fbposter/README.md) uses that file to make Facebook posts, and runs this command itself when the file is more than a day old; the blog generator and the assistant read the latest run as signals. The admin's **Refresh trends** button does the same from the browser (Edge Function `admin-seo`). A source that has no key or does not answer is reported, and the rest go on. Which sources run, and the searches and Wikipedia pages they look at, are set in Settings → Blog & SEO.

| Source | What it gives | Needs (Settings → Blog & SEO, or `.env.local`) |
| --- | --- | --- |
| `google_ads` | Searches related to our website and P1 keywords, and how fast they grow | [Google Ads](#connect-google-ads-and-search-console) |
| `search_console` | Searches that already show our website, and which are rising | [Search Console](#connect-google-ads-and-search-console) |
| `google_trends` | What Australia and Tasmania search today, on any subject | Nothing |
| `google_suggest`, `bing_suggest` | What people type after our dishes and suburbs | Nothing. These are unofficial and may stop working |
| `wikipedia` | Interest in our dishes, and the most read pages in Australia | Nothing |
| `youtube` | Popular new videos about our food | `YOUTUBE_API_KEY` |
| `pinterest` | Rising food ideas in Australia and New Zealand | `PINTEREST_ACCESS_TOKEN` |

`--sources wikipedia,google_trends` runs only some of them and saves nothing. `--json` prints the result as JSON.

### Connect Google Ads and Search Console

You do this once. It needs an administrator of the Google Ads account, and an owner of the site in Search Console.

1. **Create a project** in the [Google Cloud Console](https://console.cloud.google.com/). In **APIs & Services > Library**, turn on the **Google Ads API** and the **Google Search Console API**.
2. **Get Basic access.** Complete brand verification for the project. Then open the project's **Google Ads API Overview** page, expand **Upgrade access level** and click **Apply for access** until the level is **Basic**. The lower level, Explorer, has no keyword planning. Google may refuse a project that is on the Free Trial, so check its billing first. Don't apply in the API Center of Google Ads: Google no longer handles requests from there, and developer tokens are no longer needed. ([Google's page on access levels](https://developers.google.com/google-ads/api/docs/api-policy/access-levels))
3. **Create a service account** in **IAM & Admin > Service Accounts**. It needs no roles. Under its **Keys** tab, create a JSON key. Save the file outside this repo: anyone who has it can read our data.
4. **Add its email address** (it ends in `.iam.gserviceaccount.com`) in two places:
   - Google Ads, **Admin > Access and security > Users > +**. Choose **Read only**. If `volumes` then reports a permission problem, change it to **Standard**.
   - [Search Console](https://search.google.com/search-console), **Settings > Users and permissions > Add user**. **Restricted** is enough.
5. **Save it in the admin**: Settings → Blog & SEO, paste the JSON key into *Google service account*, and set *Google Ads customer id* (and the manager's id if the service account was added to a manager account). The admin's Refresh trends and the command-line tools both use it. Or, for the command line only, **add this to `.env.local`** in the repo root:

   ```
   GOOGLE_SERVICE_ACCOUNT_FILE=C:/keys/saigon-express.json
   GOOGLE_ADS_CUSTOMER_ID=123-456-7890
   ```

   The customer ID is at the top right in Google Ads. If the service account was added to a manager account instead, also set `GOOGLE_ADS_LOGIN_CUSTOMER_ID` to the manager's ID.
6. **Try it:**

   ```powershell
   node scripts/seo-keywords.mjs trends --sources google_ads,search_console
   ```

Search Console works without steps 2 and the Google Ads half of step 4.

### When the menu, catering range or stores change: discover new keywords

```powershell
node scripts/seo-keywords.mjs discover          # list live products and store suburbs no keyword covers
node scripts/seo-keywords.mjs discover --add    # append them as P3 rows to review
```

This reads the live `products` table (available, published à la carte and catering items) and `store_locations` from Supabase. The AI assistant's `discover_keywords` does the same and proposes the rows for your OK. Candidates are product names, so review them: shorten long names (`stir fried veggies tofu soft egg noodles` → `vegetarian egg noodles`) and delete the ones nobody searches (`gravy large`).

### After editing page copy: audit titles and descriptions

```powershell
node scripts/seo-keywords.mjs audit
```

For every static page in `STATIC_PAGES` (`src/lib/seo-metadata.ts`), every store page, and every menu category with its own copy, the audit:

- reads the page's title and description from `messages/en.json` and `messages/vi.json`
- lists which of the page's P1/P2 keywords appear (✓ exact phrase, ~ all words present)
- lists the strongest P1 keywords that are missing
- flags titles over 60 characters (including the " | Saigon Express Tasmania" suffix) and descriptions over 160 or under 70 characters, which Google cuts off or pads.

The audit only reads. Titles and descriptions are written by hand: work in the top one or two missing keywords naturally, and update the Vietnamese copy with the `vi` keywords.

**Where each page's title and description live** (all under `Metadata` in `messages/en.json` and `messages/vi.json`):

| Page | Key | Notes |
| --- | --- | --- |
| Static pages (`/`, `/menu`, `/catering`, …) | `pages.<page>` | |
| Store pages | `store.<key>` | `<key>` is the store's `key` in `src/lib/store-pages.ts`. The visible intro paragraph is `StorePage.intro.<key>`. |
| Menu categories with their own copy | `category.menu.overrides.<alias>` | `<alias>` is the category alias, lowercased with dashes (`banh-mi`, `rice-paper-rolls`). Add an entry to give a category a hand-written title. |
| Other menu, catering and wholesale categories | `category.<page>.title` / `.description` | A template: `{category}` is the category name. |
| Menu items | `menuItem.title`, `menuItem.descriptionSuffix` | Product name + "Hobart". The description is the product's own, with the suffix added when it fits in 160 characters. |
| Catering items | `cateringItem.title`, `cateringItem.descriptionSuffix` | Same pattern. |

Item pages take their names and descriptions from Supabase, so the audit does not cover them: check those in Google Search Console.

**Catering category descriptions need rewriting in the admin.** Several catering categories in Supabase still carry placeholder text copied from another caterer (it mentions Sydney and links to another business). The site ignores a category description unless it mentions Hobart, Tasmania or Saigon, and uses the template instead, so nothing wrong is published today. Write a real description for each category and it will be used as the meta description.

## Blog posts

Three ways to write a post, all from the unused `/news` keywords in the list (in season first, then priority, then search volume), with the same writing rules ([`scripts/blog-writing-rules.md`](../../scripts/blog-writing-rules.md)) and the same checks ([`checks.ts`](../../supabase/functions/_shared/blog/checks.ts)):

- **The automation** (admin → Settings → *Automation*), which runs on Supabase by itself: see below.
- **The admin AI assistant**, scope *Blog & SEO*: "Write the next blog post from our keyword list". It researches with web search, looks at the photo candidates, and proposes a **draft** you preview and apply; publishing is a separate proposal that is never applied automatically. It also refreshes trends, audits posts (`check_blog_posts`) and proposes keyword changes.
- **The command line**: `npm run blog:generate` (see [`scripts/generate-blog-post.mjs`](../../scripts/generate-blog-post.mjs); `npm run blog:generate -- topics` lists what's left). A post that still fails the checks after one revision is saved as a draft with the reasons printed.

The checks want: at least 700 words (aim for 900-1,400); the primary keyword in the title, the first 100 words and a `##` heading; links only to pages the sitemap or the database knows, and to sources that were really searched; `## FAQs` with 3-4 questions for a question keyword; the Serves/Prep/Cook line, `## Ingredients` and `## Method` for a recipe (Google's recipe results are built from them); a source link for news.

### The weekly automation

Admin → Settings → **Automation** has two schedules, each with its own switch, day, time and **Run now**. All times are Hobart time, daylight saving included.

| What | Default | What it does |
| --- | --- | --- |
| New SEO keywords | Monday 6:00 am, up to 10 a week | Collects trends and search suggestions, then adds the phrases worth a post to the keyword list as `P3`. A phrase that competes with a keyword or post we already have is left out. With Google Ads connected it also updates the search volumes. |
| Blog posts | Monday 7:00 am, a post every 2 days at 9:00 am | Writes the posts for the days until the next batch, taking turns between keyword articles, recipes and news (news goes first, so it is not old when it appears). |

- A post is never live sooner than 12 hours after it is written. **Read the week's posts before then**: *Going live next* links to each one, and *Hold back* turns it into a draft. Google can mark down sites that publish many low-value pages, so fewer good posts beat many thin ones.
- A post that still fails the checks after one revision is saved as a draft, with the reason in *Recent runs*. The next batch fills the free day.
- Each post costs about US$0.20–0.70. No new run starts once the month's runs reach the monthly limit (US$20 unless changed).
- Nobody is emailed when a run fails: it shows in red on the Settings page.
- The photo library, R2 and cache-clearing keys are Edge Function secrets. Send them from this computer with `npm run automation:secrets`, and again after changing one.
- After editing the writing rules or the brand brief, run `npm run blog:rules` and deploy the function: `npm run supabase:functions:deploy -- automation`.

## Where keywords should appear

For each page's main keyword, in order of weight: page title → H1 → first paragraph → image alt text → internal link text from other pages. The site's `<meta name="keywords">` tag has no effect on Google ranking, which is why this list is not wired into one.

## Social and advertising tags

**Open Graph (Facebook, Instagram, LinkedIn, Messenger) and Twitter cards** are on every page: title, description, image, URL, locale. On top of that:

- catering item pages carry `product:*` tags (price, availability, brand, item id), which Meta uses for catalogue and dynamic ads
- store pages carry `place:location:*` and `business:contact_data:*` tags, plus `geo.*` tags for local search.

Check how a page will look when shared with the [Facebook Sharing Debugger](https://developers.facebook.com/tools/debug/). Use it to refresh Facebook's copy after changing a title or image.

**Advertising tags** load only after a visitor accepts cookies, and only when their ID is set in the site's environment (Netlify → Site configuration → Environment variables). All are optional. Where to find the Meta values: [Facebook and Meta setup](../facebook/README.md#6-the-website-optional).

| Variable | What it turns on |
| --- | --- |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | Google Analytics 4 |
| `NEXT_PUBLIC_GOOGLE_ADS_ID` | Google Ads tag (`AW-…`): remarketing audiences |
| `NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL` | Google Ads conversion for a paid order |
| `NEXT_PUBLIC_GOOGLE_ADS_LEAD_LABEL` | Google Ads conversion for a catering, wholesale, franchise or contact enquiry |
| `NEXT_PUBLIC_META_PIXEL_ID` | Meta Pixel (Facebook and Instagram ads) |
| `NEXT_PUBLIC_FACEBOOK_DOMAIN_VERIFICATION` | Domain verification for Meta Business |
| `NEXT_PUBLIC_FACEBOOK_APP_ID` | `fb:app_id`, for Facebook sharing insights |
| `NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION`, `NEXT_PUBLIC_BING_SITE_VERIFICATION` | Search Console and Bing Webmaster verification |

Events sent to every tag that is on (from [`src/lib/analytics.ts`](../../src/lib/analytics.ts)):

| When | Google (GA4 / Ads) | Meta Pixel |
| --- | --- | --- |
| A menu or catering item page is opened | `view_item` | `ViewContent` |
| An item is added to a cart (menu, catering, wholesale) | `add_to_cart` | `AddToCart` |
| Checkout is started | `begin_checkout` | `InitiateCheckout` |
| An order is paid | `purchase` + Ads purchase conversion | `Purchase` |
| A catering, wholesale or franchise enquiry is sent | `generate_lead` + Ads lead conversion | `Lead` |
| The contact form is sent | `generate_lead` + Ads lead conversion | `Contact` |

Keyword groups map onto ad campaigns directly: one campaign per `group`, ad groups by `category`, landing page = `target_page`, plus [negative-keywords.txt](negative-keywords.txt).

## Open recommendations

- [ ] Connect Google Ads and Search Console (see above), then run `volumes --reprioritise`: no volumes are recorded yet.
- [x] Give each store its own page (`/stores/north-hobart`, `/stores/sandy-bay`, …) with address, hours, nearby suburbs and `Restaurant` structured data, and point that store's `location` keywords at it. Done 2026-12-04.
- [ ] Set up a Google Business Profile for every store, and set its website link to the store's own page (`https://saigonexpress.com.au/stores/<slug>`). Most "near me" and suburb searches are won on Google Maps.
- [ ] Set the advertising IDs in Netlify (see **Social and advertising tags**), after the privacy policy that mentions advertising cookies is live.
- [ ] Rewrite the catering category descriptions in the admin (see the audit section).
- [ ] Have each store check its page: opening hours, phone, the intro paragraph and the Halal note on Sandy Bay.
- [ ] Publish one `/news` article a month from the `question` and `blog` groups. Start with Christmas catering ideas and Lunar New Year / Tết food. See **Blog posts** below.
- [ ] Check the store delivery links. Some point to other domains (`saigonexpressrestaurant.com.au`, `saigonnorthhobart.com.au`), which splits ranking strength away from `saigonexpress.com.au`.
- [ ] Review the `discover` candidates (about 156 on 2026-12-04, including gravy beef pho, beef balls pho and braised beef bún, which the list doesn't cover yet).

A shareable copy of the original list, with the reasoning behind each group, is in Claude Docs: [Saigon Express Tasmania — SEO Keyword Master List](https://claude.ai/artifact/KdUAvRjWxJ4iCYhQ658L7w). This folder is the version to keep up to date.
