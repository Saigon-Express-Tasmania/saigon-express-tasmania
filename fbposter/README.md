# fbposter

Makes Facebook posts from what is trending, and publishes them to one Page when you approve them. It works from the command line or a desktop window. You can also write the posts yourself.

Nothing is sent to Facebook until you ask for a live publish. By default every publish is a dry run that shows the exact requests.

## Install

You need [uv](https://docs.astral.sh/uv/). It also gets Python if you don't have 3.11 or newer.

```powershell
winget install --id astral-sh.uv
```

Run every command below from this `fbposter` folder. The first `uv run` installs the rest.

## Connect your Page

You need to be an admin of the Page. [Facebook and Meta setup](../docs/facebook/README.md) explains the accounts and the business portfolio behind it.

1. **Create a Meta app**, if you don't have one. See [The Meta app](../docs/facebook/README.md#4-the-meta-app).
2. **Add the permissions.** A new app does not have all the ones fbposter needs. In the app's dashboard, choose **Customize the Manage everything on your Page use case**, then click **Add** next to:
   - `pages_read_engagement`
   - `pages_manage_posts`
3. **Get a user token.** Open the [Graph API Explorer](https://developers.facebook.com/tools/explorer), choose your app, choose a user token, tick `pages_show_list`, `pages_read_engagement` and `pages_manage_posts`, and generate it. When Facebook asks which Pages to share, include yours. This token lasts one to two hours, which is enough for the next step.
4. **Save it in fbposter.** Start the desktop app with `uv run fbposter-ui`, open **File > Settings**, and fill in the App ID, the App Secret (dashboard > App settings > Basic) and the token from step 3. **Save** swaps the token for a Page token that does not expire. You only need the Page ID if you manage several Pages.

   Or do the same in a terminal:

   ```powershell
   uv run fbposter auth setup
   ```

   If something is wrong with the token, both say what it is and save nothing.
5. **Check it.**

   ```powershell
   uv run fbposter check
   ```

### How long the token lasts

The token from step 3 is short-lived, but it is not the one that gets saved. fbposter swaps it for a long-lived user token and uses that to get a Page token, which has no expiry date. `check` and the status bar of the desktop app then say `valid, does not expire`.

The App ID and App Secret are saved too, so you never type them again. They cannot revive a token that Facebook has cancelled. That happens, for example, if you change your Facebook password, remove the app or lose your role on the Page. Meta also says a permission may expire if the app does not use it for 90 days. In each case, get a new token (step 3) and paste only that under **File > Settings**.

A token is saved as it is, and usually stops working after an hour or two, if you paste it straight into `.env` or leave the App ID and App Secret empty.

A token from a system user, an account for software, does not depend on your password. Meta does not offer it to every business. See [A system user](../docs/facebook/README.md#a-system-user).

### Before your first real post

Meta says that anything an app creates in Development mode can only be seen by people with a role on that app. Switch the app to Live mode in its dashboard, or your followers may not see the posts.

Meta's docs say App Review is only needed when people without a role on the app will use it.

## Generate posts

Claude plans, writes and checks. Google's Gemini draws, because Claude cannot make images. Every post becomes a draft that you look at and publish yourself.

### Set it up

1. Get a [Claude API key](https://platform.claude.com/settings/keys) and a [Gemini API key](https://aistudio.google.com/apikey). The Gemini key needs billing turned on: its image models are not free.
2. Save both in the desktop app, under **File > Settings**.
3. Describe your old pictures once:

   ```powershell
   uv run fbposter seeds update
   ```

   In the desktop app this is **File > Update seeds...**

### Make a post

In the desktop app, press **Generate posts...** in the Drafts tab. On the command line:

```powershell
# One post about something that is trending
uv run fbposter generate

# Three posts about a subject you choose, with tall images
uv run fbposter generate --count 3 --topic "new banh mi at Sorell" --shape portrait
```

A post takes a few minutes and costs about US$0.50 to 1 (an estimate). Several posts in one run cost less each. Then, in the Drafts tab:

- **Read the notes in orange.** They are problems that the checks found, such as a price you did not give.
- **Double-click the image** to see it full size. Look closely at the food: AI food can look different from what you serve.
- **Open file** to change the text, then press **Refresh**.
- **Publish** it like any other draft, or **Reject** it. A rejected draft moves to `data/rejected/`, and its subject is not suggested again.

**Offers, prices and opening hours** are only used if you write them in the topic. The generator is told never to make them up, and the text is checked for them.

The images are marked as made by AI, so Facebook may show an "AI info" label on them.

### Where the ideas come from

| What | From |
|---|---|
| Searches that are popular or rising | The website's keyword tool: `node scripts/seo-keywords.mjs trends`. fbposter runs it when its result is more than a day old. [Its sources](../docs/seo/README.md#any-time-what-is-being-searched-now) include Google Ads, once you connect it |
| Food trends, local events and holidays | Claude searches the web, at most once a day |
| Facts about the business | `../scripts/blog-brand-brief.md` |
| Rules for Facebook posts | `brand/facebook-brief.md`. Change it to change the posts |
| Your voice and what people liked | `seeds/playbook.md`, made from your old posts |
| Your look and your dishes | `seeds/descriptions.jsonl`: one description for each old picture |

### Old posts and pictures (seeds)

`seeds update` does three things:

1. **Gets your old posts** of the last 24 months with their photos, and keeps them in `data/archive/`. It only reads. `--all` gets every post Facebook returns.
2. **Describes each picture once**, from those posts and from `refs/POSTER FB INSTA SAIGON`. It tells you how many are new and what they will cost, and asks first.
3. **Writes the playbook** from the texts, if there is none yet. `--playbook` writes it again.

**A picture is never paid for twice.** It is recognised when the file was renamed or moved, or when Facebook saved it smaller. Pictures that Claude could not describe are remembered too. If you stop half-way, everything finished so far is kept.

**Commit `seeds/` to git after an update.** The descriptions are what you paid for, and `deploy.bat` stops while a tracked file has changes.

```powershell
# What is described, and what is new
uv run fbposter seeds status

# Try it with 10 pictures, without getting old posts
uv run fbposter seeds update --no-fetch --limit 10

# Describe one picture again
uv run fbposter seeds redo "poster 12.png"
```

Pictures with people in them are described, but never sent to Gemini.

## Write a draft yourself

A draft is a Markdown file directly inside `drafts/`:

```markdown
---
type: photo
images: [images/pho.jpg]
schedule: 2026-12-10T18:00:00+11:00
---
Post text here. It becomes the message or the photo caption.
```

| Key | Needed for | Value |
|---|---|---|
| `type` | every draft | `text`, `link`, `photo` or `photos` |
| `link` | `link` | A full `https://` address |
| `images` | `photo` (exactly 1), `photos` (2 or more) | File paths relative to `drafts/`, or public URLs |
| `schedule` | optional | ISO 8601 time **with a UTC offset** |

- **Text:** sent as it is. Facebook does not format Markdown, so `**bold**` shows the asterisks. Only `text` posts must have a body.
- **Images:** JPEG, PNG, GIF, BMP or TIFF, up to 4 MB each. WebP is not accepted.
- **Schedule:** 10 minutes to 30 days ahead. One of Meta's pages says 75 days and another says 30, so fbposter uses the limit both allow. Hobart is `+11:00` in summer and `+10:00` in winter.
- **Unknown keys are errors.** A misspelled `schedule` would otherwise post straight away.

There are three examples in `drafts/`: `example-text.md`, `example-link.md` and `example-photo.md`. Copy one instead of publishing it: they are tracked by git, so moving one shows up as a change and stops `deploy.bat`.

## Commands

`<draft>` is a file name in `drafts/`, with or without `.md`.

```powershell
# Verify the settings and token; show the Page name and ID
uv run fbposter check

# Show exactly what would be sent
uv run fbposter preview example-photo

# Dry run
uv run fbposter publish example-photo

# Publish for real, after a question
uv run fbposter publish example-photo --live

# Publish for real without a question
uv run fbposter publish example-photo --live --yes

# Recent posts, then scheduled posts
uv run fbposter list
uv run fbposter list --scheduled

# Delete a post; always asks first
uv run fbposter delete 1234567890_987654321
```

After a live publish, the draft moves to `drafts/published/` with the post ID in its name, and the result is added to `data/history.jsonl`.

Add `--verbose` to `check`, `publish`, `list`, `delete` or `auth setup` to see Meta's original error. Tokens are removed from it.

### Duplicate protection

fbposter never repeats a publish request by itself. It also refuses a live publish when:

- the same content was already published, or
- an earlier try ended without a clear answer from Facebook, for example after a dropped connection.

In the second case, look at `list` and `list --scheduled` first. If the post is not there, add `--allow-duplicate` to publish anyway.

### For scripts and AI agents

`check`, `publish`, `list`, `generate`, `seeds update` and `seeds status` accept `--json` and print one JSON object on stdout.

| Exit code | Meaning |
|---|---|
| 0 | Success |
| 1 | Nothing was posted: bad draft, settings or arguments, possible duplicate, or not confirmed |
| 2 | Facebook, Claude, Gemini or the network returned an error |

```powershell
uv run fbposter publish example-text --live --yes --json
```

- On success: `ok` is `true`, and `outcome` is `dry_run`, `published` or `scheduled`, with `post_id`, `permalink` and `warnings`.
- On failure: `ok` is `false`, and `error` has a `kind` and a `message`.
- **If `error.kind` is `outcome_unknown`, do not retry.** The post may already be on the Page.
- A live publish with `--json` also needs `--yes`, and so does `seeds update` when there is something new to describe.
- `delete` cannot be automated. It needs a person at a terminal.

## Desktop app

```powershell
uv run fbposter-ui
```

- **Drafts tab:** your drafts with their status, a preview with thumbnails, and any problems found. **Generate posts...** makes new ones. See [Generate posts](#generate-posts).
- **The bar at the bottom** shows what is being generated or described. **Stop** takes effect after the current step, and keeps what is finished.
- **Live mode** is off every time the app starts, even with `DRY_RUN=false`. While it is off, Publish only shows the requests. While it is on, Publish asks first and names the Page, post type and schedule.
- **Posts on the Page tab:** recent and scheduled posts. Delete asks first, then deletes for real, whatever Live mode is set to.
- **Status bar:** the Page name and the state of the token.
- **File > Update seeds...:** gets old posts and describes new pictures. It asks before it uses Claude.
- **File > Settings:** your Meta app, Page and token, and API keys for Claude, Gemini and free image libraries. Saved keys are never shown again: you can replace or remove them. See [API keys](#api-keys).
- **File > Exit:** closes the app. It does not close while a post is being published, deleted or generated.

## Settings

These live in `.env` in this folder. `.env.example` is the template. Environment variables with the same names win over the file.

| Name | Default | Meaning |
|---|---|---|
| `FB_APP_ID`, `FB_APP_SECRET` | | Your Meta app. Used to get a Page token that does not expire |
| `FB_PAGE_ID` | | Numeric Page ID |
| `FB_PAGE_TOKEN` | | Page access token |
| `GRAPH_API_VERSION` | `v26.0` | Graph API version |
| `DRY_RUN` | `true` | `false` makes `fbposter publish` live without `--live`. It still asks, unless you add `--yes` |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Plans, writes and checks posts |
| `GEMINI_IMAGE_MODEL` | `gemini-3-pro-image` | Draws. `gemini-nano-banana-2.1` costs about a third, but is weaker at words |
| `SEED_MODEL` | `claude-haiku-5-5` | Describes old pictures. Changing it does not describe them again |
| `SEED_IMAGES_DIR` | `../refs/POSTER FB INSTA SAIGON` | Your own posters |

### API keys

The desktop app saves these in `.env`, under **File > Settings**. Generating posts needs the first two. **Nothing in fbposter uses the others yet.**

| Name | Where to get it | Good to know |
|---|---|---|
| `ANTHROPIC_API_KEY` | <https://platform.claude.com/settings/keys> | Claude. Usage is billed to your account |
| `GEMINI_API_KEY` | <https://aistudio.google.com/apikey> | Gemini. Needs billing turned on |
| `PIXABAY_API_KEY` | <https://pixabay.com/api/docs/> | Shown on that page once you log in |
| `UNSPLASH_ACCESS_KEY` | <https://unsplash.com/developers> | The Access Key of your Unsplash app, not the secret |
| `PEXELS_API_KEY` | <https://www.pexels.com/api/> | New keys were paused in December 2026 |
| `OPENVERSE_CLIENT_ID`, `OPENVERSE_CLIENT_SECRET` | <https://api.openverse.org/v1/#tag/auth> | Optional. Openverse works without them, with lower limits |
| `FLICKR_API_KEY` | <https://www.flickr.com/services/apps/create/> | Needs Flickr Pro, and Flickr's permission for business use |
| `EUROPEANA_API_KEY` | <https://www.europeana.eu/how-to-register-for-and-manage-an-api-key> | European museums and archives |
| `SMITHSONIAN_API_KEY` | <https://api.data.gov/signup/> | Smithsonian Open Access |

Wikimedia Commons and The Met need no key.

### Another folder

`FBPOSTER_HOME` (an environment variable, not in `.env`) points to another folder for `.env`, `drafts/`, `data/`, `seeds/` and `brand/`.

## Keeping the token safe

- `.env`, `data/`, `drafts/published/` and generated drafts (`auto-*`) are ignored by git. Never commit a token.
- The token, the App Secret and the API keys are stored in `.env` as plain text. Anyone who can read that file can post to your Page, act as your Meta app and use your keys.
- No command takes a token or secret as an argument, and fbposter removes tokens from everything it shows.
- If `.env` leaks, remove the app in your Facebook settings under Business integrations, reset the App Secret in the app's dashboard, then connect your Page again with the new secret. Replace the API keys too.

## When something fails

| Message | What to do |
|---|---|
| Facebook rejected the access token (190) | Get a new token (step 3 above) and paste it under **File > Settings** |
| Facebook did not accept the App ID and App Secret | Copy both again from the app's dashboard, under App settings > Basic |
| The token is missing a permission (10, 100, 200) | Add the named permission to the app (step 2 above), create a **new** user token with it ticked (step 3), then paste it under **File > Settings** |
| Facebook returned no Pages for this token | With your own login: create a new token and include your Page when Facebook asks (step 3 above). If you reach the Page through a business portfolio, also tick `business_management`. With a system user: [assign the Page to it and tick `business_management`](../docs/facebook/README.md#a-system-user) |
| Temporarily blocked (368) | Wait, and check the Page's Support Inbox |
| Facebook rejected a value (100) | Read the rest of the message; `--verbose` shows more |
| Gemini refused the request because of a limit | Turn on billing for the key's project in Google AI Studio |
| Token expiry and permissions "unavailable" | Harmless. Meta may not let a Page token look itself up. Save the App ID and App Secret to see them |

If every call fails although the token is new, check whether the app has **Require app secret** turned on in its advanced settings. fbposter does not support that option, so turn it off.

## Development

```powershell
uv run ruff check .
uv run ruff format .
uv run pytest
```

The tests mock all HTTP and fail if anything opens a real connection.

`src/fbposter/core/` holds all the logic. `cli.py` and `ui/` only ask, show and call it. `core/publisher.py` builds the requests once for previews, dry runs and live publishing. `core/generate.py` makes drafts and must never import it: a test checks that.
