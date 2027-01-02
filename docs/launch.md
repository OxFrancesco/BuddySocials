# Launch guide

What has to happen before anyone outside the test accounts can use BuddySocials. Checked against each
platform's own documentation on 22 December 2026.

## Status on 22 December 2026

| Step | State |
| --- | --- |
| TikTok developer account | Registered for TTFunnel, Inc. under francesco@ttfunnel.ai |
| TikTok Accounts API access form | Submitted |
| TikTok app "BuddySocials" | Pending review. Scopes: Account user, Get account media, Account comment |
| D-U-N-S number | Requested, D&B case 11481671. Free, up to 30 business days |
| Meta business verification | Submitted on 22 December 2026, in review. About 2 working days |
| Meta App Review, Google verification | Not started |
| Google Play account | Waits for the D-U-N-S number |

When TikTok approves the app, set its ID and secret as described below. The app sends people back to
the production address, so test the sign-in there or add the test address first.

## Order

1. Keep the legal pages in `site/` current with `scripts/deploy-site.sh`. Reviewers open them.
2. Submit TikTok, Meta and Google. They run in parallel and each takes days to weeks.
3. Keep the production backend on `main` with `bunx convex deploy`. Last done on 24 December 2026.
   Uploaded files and desktop builds live in Cloudflare R2, not Convex. `scripts/deploy-media.sh prod`
   publishes the Worker in front of them; `MEDIA_URL` and `MEDIA_SECRET` on Convex point at it.
4. Build with EAS and start the Play test.
5. Turn each platform on in production as its approval arrives.

A platform whose keys are missing from the production backend doesn't appear under Add account, so the
app can launch with the approved ones and add the rest later.

## Company details for the forms

Every form asks for the company. Use TTFunnel, Inc. exactly as registered:

| Field | Value |
| --- | --- |
| Legal name | TTFunnel, Inc. |
| Type | Delaware C Corporation, incorporated 9 November 2026 |
| Address | 2810 N Church St, STE 91613, Wilmington, DE 19802, United States |
| Representative | Francesco Oddo |
| Privacy contact | privacy@ttfunnel.ai |
| App website | https://socials.buddytools.org |
| Company website | https://ttfunnel.ai |

The EIN, phone number and Delaware file number are in `COMPANY.md` in the TTFunnel repository. The
business document to upload is the Certificate of Incorporation, from Stripe Atlas under Company.

## Platforms

| Platform | Works for your accounts | Needed for everyone else |
| --- | --- | --- |
| TikTok (stats, inbox posting) | Yes | The Login Kit app approved for `user.info.basic`, `user.info.stats`, `video.list`, `video.upload` |
| TikTok (comments, insights) | After approval | Access form, then the developer app. See below |
| Instagram | Yes | Business verification, App Review for Advanced Access on the four `instagram_business_*` permissions, app set to Live |
| Facebook Pages | With a role on the app | Same Meta app: App Review for the six Page permissions in `convex/social/facebook.ts` |
| YouTube | Yes | Google OAuth verification for the YouTube scopes. No audit is needed for public uploads |
| LinkedIn profile | Yes, posting only | Nothing. Share on LinkedIn is self-serve |
| LinkedIn Pages | No | Community Management API approval, then set `LINKEDIN_PAGES_ENABLED=1` |
| X | Yes, billed per use | Credits on the X developer account |

Two running costs to decide on first:

- **X** charges the app $0.005 for each post it reads, once per post per day. Someone with 50 or more
  posts costs about $7.50 a month. X is off in production: its keys were removed on 22 December 2026.
  To bring it back, set `X_CLIENT_ID` and `X_CLIENT_SECRET` there again; they are still on dev.
- **YouTube** shares 10,000 quota units a day across every user. At one sync an hour that is
  likely a hundred or more channels in use. More needs the YouTube audit and quota form.

## TikTok comments and insights

The code is deployed and hidden. It appears as "Add comments and insights" under a connected TikTok
account once the three variables below are set.

1. Create a TikTok for Business account and a developer profile at
   https://business-api.tiktok.com/portal. Company: TTFunnel, Inc. Type: Technology Company.
2. Send the [Accounts API access form](https://bytedance.sg.larkoffice.com/share/base/form/shrlgu4WEvtSXpEDLcCw56u4Rfc)
   **before** creating the app. TikTok requires that order. It asks for a business document and a
   screen recording; a prototype recording is allowed.
3. Create the app. Scope of permission: **TikTok Accounts** only.
4. TikTok account holder redirect URL, with the trailing slash:
   - test: `https://perfect-vole-798.convex.site/oauth/callback/`
   - production: `https://grand-dog-690.convex.site/oauth/callback/`
5. When it is approved, set these on the Convex deployment:
   `TIKTOK_BUSINESS_APP_ID`, `TIKTOK_BUSINESS_APP_SECRET`, `TIKTOK_BUSINESS_ENABLED=1`.

### Text for the form and the app description

**Use case**

> BuddySocials is an Android and desktop app for creators and small brands who post on several
> networks. A user connects the TikTok account they own and sees its posts, stats and comments next to
> their other networks.
>
> With the Accounts API, BuddySocials shows the user how each of their own videos performed (reach,
> saves, average watch time, watched-in-full rate, audience retention and traffic sources), shows the
> comments on those videos in one inbox, and posts the replies the user writes. It also shows the
> account's daily views, likes, comments and shares.
>
> TikTok Studio shows this for TikTok alone. Our users compare the same video across TikTok, Instagram
> and YouTube and answer comments from one place, which needs the data inside BuddySocials.
>
> Data from the Accounts API is shown only to the user who connected that account. We don't sell or share
> it, download videos with it, or use it to train AI models. Users can disconnect an account or delete
> all their data in the app at any time.
>
> Separately from the Accounts API, users can connect their own AI assistant to BuddySocials. It can save links
> to public posts it found, including TikTok posts, with the author's name and the view count.

**Developer app access controls**

> Shared with external users. Anyone who signs up can connect a TikTok account they own or manage. Each
> user signs in with TikTok and approves the permissions, and can only read their own accounts.

**Website:** https://socials.buddytools.org

The first form said "We don't rank or discover creators". The Ideas feature, added on 25 December 2026, looked
up public TikTok posts through Context.dev, and a correction went out on 27 December 2026. Since January 2027
BuddySocials no longer looks posts up itself. The text above says so and hasn't been sent to TikTok yet.

### What to record

Accounts screen, "Add comments and insights", TikTok's consent page, a video with its retention chart
and traffic sources, the inbox with a TikTok comment, and a reply being sent.

## Ideas and agents

BuddySocials makes no AI requests and needs no AI keys. A button in Ideas leaves a request, and the person's own
agent answers it through the MCP server (`convex/mcp.ts`) or the `buddysocials-cli` command (`cli/`). Both run the
same tools, listed in `convex/lib/mcpTools.ts`. A test in `convex/agent.test.ts` fails when the apps get a
function that no tool covers.

`OPENROUTER_API_KEY`, `CONTEXT_DEV_API_KEY`, `EXA_API_KEY`, `AGENT_DAILY_USD`, `AGENT_MODEL` and
`AGENT_IMAGE_MODEL` are no longer read. Remove them from a deployment that still has them.

Trends may link to public posts on TikTok, Instagram, LinkedIn, X and Facebook. YouTube links are refused,
because its API rules forbid showing scraped data (Developer Policies, III.E.6).

Apps built before this change ask `agent:available`, which now says no, so they hide Ideas until they update.

### The command

`scripts/install-cli.sh` builds it into `~/.local/bin`. It runs on Node 20 or newer.

```sh
buddysocials-cli login                 # signs in through the browser; --no-browser on another machine
buddysocials-cli commands              # everything it can do
buddysocials-cli save-draft --text "Hello" --account-ids <id> --file photo.jpg
buddysocials-cli publish-draft --draft-id <id> --yes
```

It keeps its sign-in in `~/.config/buddysocials/cli.json`. Commands that post, schedule, change
something in public or delete do nothing without `--yes`.

## Meta App Review

- Callbacks: `https://grand-dog-690.convex.site/oauth/callback`, `/meta/data-deletion`, `/meta/deauthorize`.
- The app needs a verified business. The Meta app has no business portfolio yet, so create one for
  TTFunnel, Inc. first.
- One English screen recording per permission, showing the full sign-in and then the feature using it.
- Reviewers need a way in. The app only offers Google sign-in, so give them a Google test account.

## Google verification

- Verify `buddytools.org` in Search Console and put the privacy policy on the consent screen.
- Record the consent screen, then stats, a comment reply, an upload and a title change.

## Google Play

- `eas.json` builds against production: `bunx eas-cli build -p android --profile production`. EAS creates
  and keeps the upload key. Builds so far are signed with the debug key, which Play refuses.
- `--profile preview` gives an APK to try on a phone first. It uses the production backend, so it starts
  empty, and it can't install over the current app because the signing key differs.
- Data safety: collects name, email, user IDs, photos and videos, and app content; encrypted in transit;
  deletion at https://socials.buddytools.org/data-deletion.
- A personal Play account created after 13 November 2023 must run a closed test with 12 testers for 14
  days in a row before going public. Google states this rule for personal accounts. An organization
  account for TTFunnel, Inc. needs a D-U-N-S number, which `COMPANY.md` doesn't list yet.

## iPhone

Not ready to submit. Apple asks apps that offer only Google sign-in to add an equivalent such as Sign in
with Apple, and the build needs a paid Apple developer account.
