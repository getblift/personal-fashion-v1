# Analytics and try-on traces

Everything goes to PostHog (product analytics and AI observability) through the API. The app never
talks to PostHog directly, so there is one place where personal data is filtered and one key to rotate.

## What gets recorded

| Where | What | Kept |
|---|---|---|
| PostHog, funnel events | App events (below) plus server events: `profile_saved`, `photo_uploaded`, `consent_updated`, `try_on_requested`, `try_on_completed`, `try_on_failed`, `try_on_limit_reached` | 1 year (PostHog free plan) |
| PostHog, AI traces | One `$ai_trace` per try-on with `$ai_generation` (decide, check: prompt, answer, model, tokens, latency, cost) and `$ai_span` (plan, render: FLUX prompt, seed, reference paths, cost) | 1 year |
| Blob Storage `traces/<trace id>/` | `person.jpg`, `item-N-photo-M.jpg`, `render-N.jpg` and `trace.json` (the full record) | 30 days (lifecycle rule) |
| API logs | Trace ID, fingerprints, timings, pass/fail. No prompts, answers, body descriptions or profile values | 30 days |

Images never go to PostHog; traces point at the Blob Storage paths. Users appear as `u_<hashed user ID>`
(signed in) or `d_<hashed device ID>` (signed out), never by email. Signed-out history is joined to the
account on the first signed-in batch.

`try_on_completed` carries `decide_ms`, `render_ms`, `check_ms`, `cost_usd`, `renders`, `retried`,
`check`, `decided_by` (`model` or `rules`), `decide_model` and `trace_id`, so slow steps, fallbacks and
retries can be charted directly.

## Consent

Nothing is tracked for a user until they agree, except in dev (`ANALYTICS_DEFAULT=on`) for testing.

- `PUT /v1/me/consent` with `{ "analytics": true | false }` stores the choice; `GET /v1/me` returns it as
  `analyticsConsent` (`null` = not asked yet).
- A stored "no" wins over anything the app sends.
- Without consent there is no trace and no stored images for that user's try-ons.

## For the mobile app

Send these headers on every API request, so server events line up with app events:

| Header | Value |
|---|---|
| `x-device-id` | A random UUID created on first launch and kept |
| `x-session-id` | A new UUID each cold start (or after 30 minutes in the background) |
| `x-app-platform` | `ios`, `android` or `web` |
| `x-app-version` | e.g. `1.2.0` |

Send app events in batches (at most 50, at most 600 an hour per install), only after the user agreed:

```http
POST /v1/events
x-device-id: 0f8fad5b-d9cb-469f-a165-70867728950e
Authorization: Bearer <token>          (when signed in)

{
  "consent": true,
  "device": { "platform": "android", "appVersion": "1.2.0" },
  "events": [
    { "name": "screen_viewed", "at": "2026-11-28T10:00:00Z", "sessionId": "<uuid>", "props": { "screen": "photo_upload" } },
    { "name": "screen_left", "at": "2026-11-28T10:00:45Z", "sessionId": "<uuid>", "props": { "screen": "photo_upload", "duration_ms": 45000 } }
  ]
}
```

Event names are fixed in `packages/contracts` (`ClientEventName`); unknown names are rejected.
Properties are flat: lowercase snake_case keys, at most 20, values are numbers, booleans or text up to
200 characters. Never put photos, emails or free text the user typed into properties.

Suggested use: `screen_viewed` / `screen_left` (with `duration_ms`) on every screen, so time per step
shows which one overwhelms people; `error_shown` with a short `code` whenever an error is displayed;
`result_rated` with `trace_id` from the try-on response, to link ratings to traces.

## Looking at a trace

- In PostHog: LLM analytics → Traces, filter by `trace_id` or user.
- Images and the full record: `ENV=dev scripts/trace.sh <trace id>` (needs `az login`).

## Setup

1. Create a PostHog project (US or EU cloud) and copy its project API key.
2. Deploy with `POSTHOG_API_KEY=<key> ENV=dev infra/scripts/10-deploy.sh --apply` (set `posthogHost`
   in the `.bicepparam` file for EU). `scripts/restore-local-secrets.sh` restores the key locally.
3. In PostHog, set a billing limit per product, so going past the free tier cannot cost money.
