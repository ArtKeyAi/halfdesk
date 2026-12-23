<!-- Generated from packages/types/src/catalog.json and packages/types/src/setup.ts by `pnpm --filter @halfdesk/cli run docs`. Edit those, not this file. -->

# Setup and services

People set a suite up in one short chat that the app runs. A suite never draws its own onboarding screen: it declares what the chat needs in `suite.yaml`, and every suite's setup looks and feels the same.

## What people see

1. **"Drop your website link, or tell me about your business."** The app reads the site and fills in the parts of the shared profile the suite names in `profile:` (business, voice, audience, brand). It keeps them once, in Environment → About you, and every suite reuses them.
2. **"What do you want me to do?"** One chip per entry under `features:`, with the recommended ones already on.
3. **Connect what they picked.** One connect card per service the picked features need (`services:`). A service whose command-line tool the agents run shows **Install**, then **Sign in** (the tool's own sign-in, in the browser); a service with an official MCP server signs in with one click; otherwise **Get your key** opens the exact page, shows short steps, and the key is checked as soon as it's pasted. If they picked a feature that works in their browser, **Your browser** is here too: one extension to add, once, and a test.
4. **A few preferences** from `setup.questions`, as buttons with the recommended answer selected.
5. **A first result**, when the suite offers one in `setup.firstWin`. It is optional.

Every step has **Skip** or **Later**. Anything not connected is asked for when it's first needed: the run pauses, a popup and a notification ask for that one service, and the run carries on by itself once it's connected.

## Declaring it

```yaml
profile: [business, voice, audience, brand]
features:
  - id: publish
    title: Publish to your blog
    unlocks: Posts go live on your site when you approve them.
    needs: [[wordpress, ghost]]        # a list inside the list: any one of them
  - id: voice
    title: Voice-overs
    needs: [elevenlabs]
    recommended: false
services:
  elevenlabs: { mcp: official, key: ELEVENLABS_API_KEY }   # a catalog service: everything else is inherited
  wordpress: { key: [WORDPRESS_URL, WORDPRESS_USER, WORDPRESS_APP_PASSWORD] }
  ghost: { key: [GHOST_URL, GHOST_ADMIN_API_KEY] }
setup:
  questions:
    - { ask: How often should I post?, choices: [1, 2, 3, 5], default: 2, saves: postsPerWeek }
  firstWin: { run: check-site, title: Check your site now }   # optional
```

- **A catalog service** (an id from the table below) inherits its name, MCP sign-in, key page, steps, free plan and key check. Use the catalog's key names: they are the environment variables your scripts read.
- **Your own service** (any other id) gives `title`, `link` (the exact page where people make the key; it may start with `{{NAME}}` of a site address key) and `steps`, and declares its keys under `keys:` with their titles.
- **`mcp: official`** offers the catalog's MCP sign-in first, and the key stays the fallback. Agents call its tools as `mcp__<id>__<tool>`; give a tool a gate under `mcp:` with the same id.
- **`cli: official`** (`github: { cli: official }`) means your agents run the catalog's command-line tool (the CLI column below, such as `gh`). Setup installs it with its official installer, with no window, and starts the tool's own sign-in; it's connected once the tool's own status says it's signed in. The app never sees the token. An import adds it when the instructions run the tool (`gh pr create` in a code block).
- **The person's browser is optional**, and most suites don't use it. A suite whose agents work on sites where the person is signed in adds `browser:` and lists `browser` in the `needs` of the features that use it. Only someone who picks one is asked to connect their browser; with `recommended: false`, nobody is asked at the start. `validate` never asks for it.
- **A question's `saves`** names a parameter (the answer sets it, and people change it later from the dashboard) or a name of your own (the answer joins the setup answers every agent sees under "Setup").
- **An action's `needs`** may name a service: the action waits until it's connected, either way.

`halfdesk docs reference` has every key's rules. The older `setup:` (a map of fields) still loads.

## What `halfdesk validate` checks

Errors:

- A secret key that belongs to no service: it has no page to get it, and no feature uses it. (A key with `secret: false`, such as a folder or an address, is a setting, not a key.)
- A service no feature needs.
- A service outside the catalog without its own `title`, or with a key but no `link` and `steps`.
- `mcp: official` on a service the catalog has no official MCP server for, `cli: official` on one without a command-line tool, and a key name that isn't the catalog's and isn't declared under `keys:`.

Warnings:

- Text the setup shows that reads as a paragraph (more than two sentences, or over 160 characters): the suite's description, a feature's `unlocks`, a key's description, an MCP server's `why`, a question.
- A key-only service whose catalog entry has an official MCP server: offer `mcp: official` first.

Not rules, on purpose: how many steps there are or how long they are, and a missing first result.

## Scripts: the connection helper

A script reaches a service the same way whichever way the person connected it. Keys still arrive as environment variables, so a script that only reads `process.env` keeps working; the helper also gives the MCP connection, and waits while the person connects.

- `HALFDESK_SERVICES_URL` and `HALFDESK_SERVICES_TOKEN` are set for every action of a suite with `services:`. Send `Authorization: Bearer <token>` with every request.
- `GET {HALFDESK_SERVICES_URL}/<service>` answers `{ "service", "via": "mcp" }` or `{ "service", "via": "key", "keys": { "NAME": "value" } }`.
- `POST {HALFDESK_SERVICES_URL}/<service>/tools/<tool>`, with the tool's arguments as the JSON body, answers the MCP tool's result (`{ content, structuredContent?, isError? }`). A gated tool waits for approval, as an agent's call does.
- **Not connected yet:** the run pauses (its timeout too), the person gets the connect popup and a notification, and the request answers once they connect. A request waits about a minute at most: **202** `{ "status": "waiting" }` means send the same request again. `?wait=0` answers at once instead.
- **409** `{ "error": "not_connected", "message" }`: not connected (with `?wait=0`, or the person chose Later). Go on without the service, or stop with a clear message. **404** `unknown_service`: the suite doesn't declare it.

The starting suite's `scripts/lib/services.mjs` wraps this for Node (`connect(service, { wait })`, then `call(tool, args)` or `keys`); copy it into any suite. In other languages, it's two HTTP calls.

In `halfdesk dev` and `halfdesk run`, services connect by key only: a service is connected when each of its keys has a value in `.halfdesk-dev/keys.env`, and nothing waits (a 409 comes at once). MCP sign-in runs in the app (`halfdesk open`).

## The catalog

The app ships this catalog and refreshes it from `https://api.halfdesk.io/v1/services`, so a changed key page is fixed without an app update. Catalog of 2026-12-16:

| id | Service | MCP sign-in | CLI | Key names | Free plan |
|---|---|---|---|---|---|
| `elevenlabs` | ElevenLabs: Voices and speech from text. | yes | no | `ELEVENLABS_API_KEY` [key page](https://elevenlabs.io/app/developers/api-keys) | yes |
| `wordpress` | WordPress: Your self-hosted WordPress site. | no | no | `WORDPRESS_URL`, `WORDPRESS_USER`, `WORDPRESS_APP_PASSWORD` `{{WORDPRESS_URL}}/wp-admin/profile.php#application-passwords-section` | yes |
| `ghost` | Ghost: Publishing and newsletters on Ghost. | no | no | `GHOST_URL`, `GHOST_ADMIN_API_KEY` `{{GHOST_URL}}/ghost/#/settings/integrations` | yes |
| `ahrefs` | Ahrefs: SEO data: backlinks, keywords, Domain Rating. | yes | no | `AHREFS_API_KEY` [key page](https://app.ahrefs.com/account/api-keys) | yes |
| `dataforseo` | DataForSEO: SEO data: search results, keywords, backlinks. | yes | no | `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` [key page](https://app.dataforseo.com/api-access) | no |
| `resend` | Resend: Sends email through an API. | yes | no | `RESEND_API_KEY` [key page](https://resend.com/api-keys) | yes |
| `hunter` | Hunter: Finds and verifies work email addresses. | yes | no | `HUNTER_API_KEY` [key page](https://hunter.io/api-keys) | yes |
| `stripe` | Stripe: Payments, customers and subscriptions. | yes | `stripe` | `STRIPE_SECRET_KEY` [key page](https://dashboard.stripe.com/apikeys) | yes |
| `gmail` | Gmail: Your Gmail inbox. | no | no | `GMAIL_ADDRESS`, `GMAIL_APP_PASSWORD` [key page](https://myaccount.google.com/apppasswords) | yes |
| `youtube` | YouTube: Public YouTube data: videos, channels, search. | no | no | `YOUTUBE_API_KEY` [key page](https://console.cloud.google.com/apis/credentials) | yes |
| `hubspot` | HubSpot: CRM: contacts, companies and deals. | no | no | `HUBSPOT_ACCESS_TOKEN`  | yes |
| `pipedrive` | Pipedrive: Sales CRM: deals, people and activities. | yes | no | `PIPEDRIVE_API_TOKEN` [key page](https://app.pipedrive.com/settings/api) | no |
| `notion` | Notion: Notes, docs and databases. | yes | no | `NOTION_TOKEN` [key page](https://app.notion.com/developers/connections) | yes |
| `linear` | Linear: Issues and projects for software teams. | yes | no | `LINEAR_API_KEY` [key page](https://linear.app/settings/account/security) | yes |
| `pexels` | Pexels: Free stock photos and videos. | no | no | `PEXELS_API_KEY` [key page](https://www.pexels.com/api/) | yes |
| `pixabay` | Pixabay: Free stock images and videos. | no | no | `PIXABAY_API_KEY` [key page](https://pixabay.com/api/docs/) | yes |
| `tinyfish` | TinyFish: Web search, page reading and browser automation for agents. | yes | no | `TINYFISH_API_KEY` [key page](https://agent.tinyfish.ai/api-keys) | yes |
| `smtp` | Mail server: Sends email through any mail server. | no | no | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM`  | yes |
| `colab` | Google Colab: Notebooks with free GPUs, run in the cloud. | no | `colab` | none  | yes |
| `google-cloud` | Google Cloud: Projects, storage and compute on Google Cloud. | no | `gcloud` | none  | yes |
| `github` | GitHub: Code, issues and pull requests. | no | `gh` | none  | yes |
| `vercel` | Vercel: Deploys and hosting for web apps. | no | `vercel` | none  | yes |
| `supabase` | Supabase: Postgres database, auth and storage. | no | `supabase` | none  | yes |

A service missing here? Declare it as your own service (`title`, `link`, `steps`), and ask for it to be added to the catalog.
