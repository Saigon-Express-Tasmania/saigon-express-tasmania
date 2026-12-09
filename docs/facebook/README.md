# Facebook and Meta setup

How to set up the Facebook accounts and the business behind them, so that:

- the business owns its Page, and losing one person's account does not lose the Page
- [fbposter](../../fbposter/README.md) can publish to the Page
- the website can use Meta's advertising tools (optional).

The steps were checked against Meta's own help pages on 9 December 2026, but not clicked through in our account. Meta renames its menus often. If something looks different, open the linked Meta page.

## How the pieces fit together

| Piece | What it is | How many |
| --- | --- | --- |
| Personal account | A real person's Facebook login. Everything else is reached through one | One for each person |
| Page | What customers see: [facebook.com/saigonexpresstasmania](https://www.facebook.com/saigonexpresstasmania) | One |
| Business portfolio | Owns the Page, the Instagram account, the app and the Pixel, and says who may use them. It used to be called Business Manager | One |
| Meta app | Lets fbposter post to the Page. Customers never see it | One |
| System user | An account for software instead of a person (optional) | One, if you use it |

Do the steps in this order, and skip what you already have:

1. [Personal accounts](#1-personal-accounts)
2. [The Page](#2-the-page)
3. [The business portfolio](#3-the-business-portfolio)
4. [The Meta app](#4-the-meta-app)
5. [Connect fbposter](#5-connect-fbposter)
6. [The website](#6-the-website-optional) (optional)

## 1. Personal accounts

Everyone who works on the Page uses their own Facebook account.

- **Don't create a personal account for the business or share one login.** Meta [allows one personal account for each person](https://www.facebook.com/help/975828035803295), and a personal profile is not for commercial use.
- **Turn on two-factor authentication** for every account that can manage the Page: profile picture > **Settings and privacy** > **Settings** > **Meta Account** (or **Accounts Centre**) > **Login and security** > **Two-factor authentication**. An authenticator app is the best choice. Save the recovery codes somewhere other than your phone. ([Meta's guide](https://www.facebook.com/help/148233965247823))

## 2. The Page

We already have a Page. Check that your account has full access to it, because the next steps need that.

<details>
<summary>Creating a new Page</summary>

On a computer ([Meta's guide](https://www.facebook.com/help/104002523024878)):

1. Log in to Facebook and click **Pages** on the left, then **Create page**.
2. Select **Public page**, click **Next**, then **Get started**.
3. Enter the name and category, then click **Create Page**.
4. Add the contact details, opening hours, profile picture and cover photo. You can skip WhatsApp and inviting friends.

</details>

## 3. The business portfolio

### Create it

A Page can belong to only one portfolio. Before you create one, open [business.facebook.com](https://business.facebook.com) and look in the dropdown menu at the top left. If the business already has a portfolio, use that one.

1. Open [business.facebook.com](https://business.facebook.com) and log in with your own Facebook account.
2. Open the dropdown menu at the top left and click **Create a business portfolio**.
3. Enter the public name of the business, without special characters. Then enter your own name and your business email. Customers don't see the email.
4. Click **Create**, then confirm the email address from the message Meta sends you. You may not be able to add people until you do.

One person can create at most 2 portfolios. ([Meta's guide](https://www.facebook.com/business/help/1710077379203657))

### Add the Page and Instagram

Everything from here on is in **Settings** in Meta Business Suite.

**The Page** ([Meta's guide](https://www.facebook.com/business/help/720478807965744)):

1. Under **Accounts**, click **Pages**, then **+ Add**.
2. Choose **Add an existing Facebook Page** and enter `facebook.com/saigonexpresstasmania`.
3. Agree to the terms and click **Add Page**.

The business now owns the Page. People who could manage it before still can.

**Instagram** ([Meta's guide](https://www.facebook.com/business/help/620548115562686)): under **Accounts**, click **Instagram accounts**, then **Add**, and log in to [@saigonexpresstas](https://www.instagram.com/saigonexpresstas). It has to be a professional account. Meta recommends adding it if it is linked to the Page. fbposter does not post to Instagram.

### Add people

1. Click **People**, then **Invite people**.
2. Enter the email address of the person's Facebook account.
3. Choose their access to the portfolio, then to the Page, and click **Invite**. They have to accept the invitation.

| Who | Access to the portfolio | Access to the Page |
| --- | --- | --- |
| The owner and one other trusted person | Full access | Full access |
| Whoever sets up fbposter | Partial: **Apps and integrations** | Full access |
| Staff who post or answer messages | Partial: **Basic** (the default) | Partial: only the tasks they need |

Meta's older pages call full access "full control". Meta recommends that 2 active people have it, so that one locked account does not lock out the business. Give everyone else only what they need. ([Adding people](https://www.facebook.com/business/help/2169003770027706), [access levels](https://www.facebook.com/business/help/442345745885606), [security advice](https://www.facebook.com/business/help/608572510632070))

## 4. The Meta app

### If you already have an app

Check whether it is in the portfolio: **Settings** > **Accounts** > **Apps**. If not, click **Add**, choose **Connect an app ID** and enter the App ID. The owner of the app then gets a request to approve. ([Meta's guide](https://www.facebook.com/business/help/2199735813629697)) Then go to [Settings to fill in](#settings-to-fill-in).

### Create an app

1. [Register as a Meta developer](https://developers.facebook.com/async/registration) with your own Facebook account. Meta sends a code to your phone and your email address.
2. Open [Create an app](https://developers.facebook.com/apps/creation/). Enter a name and a contact email. **The name must not contain "Facebook" or "FB"**, so don't call it fbposter. "Saigon Express Posts" is fine.
3. Choose the use case **Manage everything on your Page**. You can't remove a use case later.
4. Choose [the business portfolio](#3-the-business-portfolio). It can be "unverified".
5. Click through to the dashboard, then add the two permissions from [step 2 of the fbposter guide](../../fbposter/README.md#connect-your-page).

([Meta's guide](https://developers.facebook.com/documentation/development/create-an-app))

### Settings to fill in

In the app's dashboard, under **App settings > Basic**:

| Field | Value |
| --- | --- |
| Display name | The app's name, without "Facebook" or "FB" |
| Contact email | An address that someone reads. Meta sends its warnings there |
| Privacy Policy URL | `https://saigonexpress.com.au/privacy-policy` |
| Terms of Service URL | `https://saigonexpress.com.au/terms-of-service` |
| User data deletion | `https://saigonexpress.com.au/privacy-policy`. Section 5 says how to ask for deletion |
| App icon | Our logo. It must not contain a Meta logo |
| Category, app purpose | The closest match. The app is for our own business |

Meta wants the data deletion link to explain how people can have their data deleted, so keep that part of [the policy](../../src/views/PrivacyPolicy.tsx). Check that it is on the live website before you fill in the link.

The **App ID** and **App Secret** are on the same page. The secret works like a password. Don't put it in an email, a chat or git. If someone else has seen it, reset it there. ([Meta's guide](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/basic-settings))

### Go live

A new app is in Development mode, where [only people with a role on the app can see its posts](https://developers.facebook.com/documentation/development/build-and-test/app-modes). Switch it to **Live** with the app mode switch at the top of the dashboard. If there is no switch, look for **Publish** in the menu.

Test posts you made in Development mode become visible to everyone when you switch, so delete them first.

You don't need App Review or business verification. Those are for apps [used by people who have no role on the app or in its business](https://developers.facebook.com/documentation/development/create-an-app).

## 5. Connect fbposter

There are two ways. Start with the first one.

| | Your own login | A system user |
| --- | --- | --- |
| Setup | A few minutes | Longer, and Meta may not offer it |
| Expires | No | No, if you can choose "never" |
| Stops working if | You change your password, lose your role on the Page or remove the app | Someone revokes the token, or the system user loses its access |

### Your own login

Follow [Connect your Page](../../fbposter/README.md#connect-your-page) from step 3. The token belongs to the person who creates it, so that should be someone who is staying with the business.

### A system user

Changing your own password does not affect this token. It worked with fbposter in December 2026.

**It may not be possible for us.** Meta says [not all businesses have system users](https://www.facebook.com/business/help/503306463479099), that [only apps with standard access to its ads API can be installed for one, and that some businesses can only create tokens that last 60 days](https://developers.facebook.com/docs/business-management-apis/system-users/install-apps-and-generate-tokens). If you get stuck, use your own login.

The Page and the app must both be in the portfolio. In **Settings** in Meta Business Suite:

1. Under **Users**, click **System users**, then add one. Call it `fbposter`. If it asks for a role, choose **Employee**, because it only needs the Page.
2. Click **Assign assets**. Choose the app with **Manage app**, and the Page with full access. Both are needed: an employee system user [can't use a Page just because it is in the portfolio](https://developers.facebook.com/docs/facebook-login/guides/access-tokens/). If another business owns the Page and only shares it with us, we can [give only the access it gave us](https://www.facebook.com/business/help/1717412048538897), and "Unable to assign assets" may mean that we chose more. Choose only **Content** then, which should be enough for fbposter.
3. Reload the page, then click **Generate token**. Choose the app, set the expiry to never, and tick `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` and `business_management`. Meta [requires the last one for system users](https://developers.facebook.com/documentation/pages-api/manage-pages.md). If it is not in the list, add it to the app's use case first, like the permissions in [step 2 of the fbposter guide](../../fbposter/README.md#connect-your-page).
4. Copy the token now. Meta shows it only once.
5. In fbposter, open **File > Settings**. Paste it as the access token, with the App ID and App Secret filled in, and click **Save**.

The status bar should then say `Token: valid, does not expire`.

If fbposter says that Facebook returned no Pages, check that the Page is listed under the system user's assigned assets (step 2), then create a new token with all four permissions (step 3).

## 6. The website (optional)

Only needed for Facebook and Instagram ads, and not for fbposter. The website already has the code. It only needs the values, in Netlify under **Site configuration > Environment variables**. They are built into the pages, so deploy the site again after you change one.

| Variable | Where to find the value |
| --- | --- |
| `NEXT_PUBLIC_META_PIXEL_ID` | [Events Manager](https://business.facebook.com/events_manager) > **Connect data** > **Web** > **Connect**. Name the Pixel and click **Create pixel**. Copy the ID and skip the steps that install code. ([Meta's guide](https://www.facebook.com/business/help/952192354843755)) |
| `NEXT_PUBLIC_FACEBOOK_DOMAIN_VERIFICATION` | **Settings** > **Brand safety** > **Domains** > **+ Add** > **Create a domain**. Enter `saigonexpress.com.au` and choose the meta-tag. Copy only the text inside `content="..."`. Deploy the site, then click **Verify domain**. ([Meta's guide](https://www.facebook.com/business/help/321167023127050)) |
| `NEXT_PUBLIC_FACEBOOK_APP_ID` | The App ID from step 4. Only for statistics about shared links |

**Before you turn on the Pixel**, check that the privacy policy on the live website mentions advertising cookies and Meta. The Pixel loads only after a visitor accepts cookies. What it records is listed under [Social and advertising tags](../seo/README.md#social-and-advertising-tags).

## When someone leaves

1. If they created fbposter's token, let someone else create a new one first (step 5). The old one stops working when they lose access to the Page.
2. Check that 2 people still have full access to the portfolio.
3. Remove the person under **Settings** > **People**.
4. If they knew the App Secret, reset it under **App settings > Basic** and save the new one in fbposter.

## When something does not work

| Problem | Likely reason |
| --- | --- |
| **People** or **Apps** is missing in Settings | You don't have full access to the portfolio. Ask someone who does |
| The Page can't be added | It belongs to another portfolio. The owner has to remove it there first |
| You can't invite people | Confirm your business email under **Settings** > **Business info** |
| A new member can't see everything | Meta says it can take a few days until all features appear |
| Only you can see the posts fbposter makes | The app is still in Development mode. See [Go live](#go-live) |
| The Graph API Explorer does not list your app | You need a role on the app. For an app in a portfolio, roles are given in Meta Business Suite |
| fbposter shows an error | See [When something fails](../../fbposter/README.md#when-something-fails) |
