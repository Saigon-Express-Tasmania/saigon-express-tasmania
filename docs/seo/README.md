# SEO keywords

The keyword list Saigon Express Tasmania targets in search, and the routine for keeping it up to date. It was built on 2026-12-04 from the live menu, catering range, wholesale catalogue and the 8 store locations.

| File | What it is |
| --- | --- |
| [keywords.csv](keywords.csv) | **Source of truth.** One keyword per row: group, priority, target page, and Google Ads data once imported. Edit this file (Excel, Google Sheets or a text editor). |
| [KEYWORDS.md](KEYWORDS.md) | Readable report generated from the CSV. Don't edit it by hand: run `build`. |
| [negative-keywords.txt](negative-keywords.txt) | Negative keywords for Google Ads campaigns. |
| [`scripts/seo-keywords.mjs`](../../scripts/seo-keywords.mjs) | Tool to export, import Google Ads data, discover new keywords, audit page copy and rebuild the report. |

## How the list is organised

**Columns in `keywords.csv`**

| Column | Meaning |
| --- | --- |
| `keyword` | Lowercase search phrase. Dishes appear both unaccented (`banh mi`) and accented (`bánh mì`). Australians mostly search unaccented, so use that form in titles and the accented form in body copy. |
| `language` | `en` or `vi`. Vietnamese keywords target the `/vi` pages. |
| `group` | `brand`, `cuisine`, `dish`, `location`, `catering`, `wholesale`, `franchise`, `modifier`, `question`, `vietnamese`, or `unsorted` (new ideas waiting for review). |
| `category` | Sub-group: menu group, store, wholesale category, season… |
| `priority` | `P1` = high intent and volume, target now. `P2` = solid long tail. `P3` = niche or blog content. Before any Google Ads data is imported, these are estimates. |
| `target_page` | The one page that should rank for the keyword. `/menu/[item]` and `/catering/[item]` mean the matching item page; `/vi/...` means the Vietnamese page. |
| `notes` | Season, meaning of a Vietnamese keyword, where a keyword came from. |
| `avg_monthly_searches`, `competition`, `cpc_low_aud`, `cpc_high_aud`, `volume_updated` | Filled in by `import` from a Google Ads Keyword Planner export. Volume is a number (`1300`) or a range (`1000-10000`) when the Ads account shows ranges only. |

**One keyword, one page.** Two pages chasing the same keyword compete with each other. To move a keyword, change its `target_page` instead of adding a second row.

**Stores** (for location keywords): North Hobart, 335 Elizabeth St · Saigon Lounge & Bar, 329 Elizabeth St · Hobart CBD, 95 Liverpool St · Sandy Bay, 236 Sandy Bay Rd (Halal-certified) · Kingston, Channel Hwy · Glebe Hill Village, Howrah · Sorell, 12a Gordon St · Sorell, Gateway Shopping Centre.

**Seasonal keywords:** Christmas and end-of-year catering (push from November). Lunar New Year / Tết catering (6 February 2027; push from early January).

## Updating the keywords

Run the tool from the repo root. `npm run seo:keywords -- <command>` and `node scripts/seo-keywords.mjs <command>` both work. Run it with no command for the full help.

```powershell
node scripts/seo-keywords.mjs stats
```

### Every quarter: refresh search volumes from Google Ads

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
   - `--add-new` also adds Keyword Planner's own ideas as `unsorted` rows. Use it after **Discover new keywords** in Keyword Planner. Then give each new row a `group` and `target_page`, or delete it.

4. The report `KEYWORDS.md` rebuilds automatically. Commit the CSV and the report.

### When the menu, catering range or stores change: discover new keywords

```powershell
node scripts/seo-keywords.mjs discover          # list live products and store suburbs no keyword covers
node scripts/seo-keywords.mjs discover --add    # append them as P3 rows to review
```

This reads the live `products` table (available, published à la carte and catering items) and `store_locations` from Supabase. It uses the publishable key in `.env.local`, so it only reads. Candidates are product names, so review them: shorten long names (`stir fried veggies tofu soft egg noodles` → `vegetarian egg noodles`) and delete the ones nobody searches (`gravy large`).

### After editing page copy: audit titles and descriptions

```powershell
node scripts/seo-keywords.mjs audit
```

For every static page in `STATIC_PAGES` (`src/lib/seo-metadata.ts`), the audit:

- reads the page's title and description from `messages/en.json` and `messages/vi.json` → `Metadata.pages.<page>`
- lists which of the page's P1/P2 keywords appear (✓ exact phrase, ~ all words present)
- lists the strongest P1 keywords that are missing
- flags titles over 60 characters (including the " | Saigon Express Tasmania" suffix) and descriptions over 160 or under 70 characters, which Google cuts off or pads.

The audit only reads. Titles and descriptions are written by hand: work in the top one or two missing keywords naturally, and update the Vietnamese copy with the `vi` keywords. Menu and catering item pages take their titles from product names in Supabase, so check those in Google Search Console.

## Where keywords should appear

For each page's main keyword, in order of weight: page title → H1 → first paragraph → image alt text → internal link text from other pages. The site's `<meta name="keywords">` tag has no effect on Google ranking, which is why this list is not wired into one.

## Open recommendations

- [ ] Run the first Keyword Planner import (no volumes recorded yet), with `--reprioritise`.
- [ ] Give each store its own page (`/stores/north-hobart`, `/stores/sandy-bay`, …) with address, hours, nearby suburbs and `Restaurant` structured data. Then point that store's `location` keywords at it. All 8 stores currently share `/stores`, which can rank well for only one area at a time.
- [ ] Set up a Google Business Profile for every store, and link it to the store page. Most "near me" and suburb searches are won on Google Maps.
- [ ] Publish one `/news` article a month from the `question` group. Start with Christmas catering ideas and Lunar New Year / Tết food.
- [ ] Check the store delivery links. Some point to other domains (`saigonexpressrestaurant.com.au`, `saigonnorthhobart.com.au`), which splits ranking strength away from `saigonexpress.com.au`.
- [ ] Review the `discover` candidates (about 156 on 2026-12-04, including gravy beef pho, beef balls pho and braised beef bún, which the list doesn't cover yet).

A shareable copy of the original list, with the reasoning behind each group, is in Claude Docs: [Saigon Express Tasmania — SEO Keyword Master List](https://claude.ai/artifact/KdUAvRjWxJ4iCYhQ658L7w). This folder is the version to keep up to date.
