# Metering what Dream pays for

Dream pays providers to run each project: E2B for sandbox time (by far the largest), Browserbase for cloud browsers,
Namespace for Macs, and a little R2 and email. This document is the design for metering all of it per project, showing
it in the app, and later sending it to a usage-billing platform instead of keeping it in D1. Nothing here bills anyone
or enforces a limit. Research behind it: `docs/research/metering.md`.

Model tokens are not among it: they always come from the person's own Claude or ChatGPT plan, so Dream neither pays
for them nor meters them here.

This is a different thing from the person's Claude or ChatGPT usage (`packages/domain/src/Usage.ts`): that's their
own subscription, measured in a plan's percentages, and Dream doesn't pay for it. The two never share a type, a
table, a total or a row in the app.

## The ledger

Everything that costs Dream money is recorded as a **meter event**, through one service, `Meter`
(`apps/api/src/metering/Meter.ts`). Events are an append-only stream of immutable facts, the shape any usage-billing
platform takes:

| Field | Value |
| --- | --- |
| `id` | Derived from the source, so a retry or a second path records nothing new (the idempotency key) |
| `owner` | The Dream user who caused it, or `dream` (`OperatorOwner`) for checks and throwaway sandboxes |
| `meter` | `sandbox_run`, `browser_session`, `mac_session`, `storage_day`, `email_sent` |
| `at` | When the cost was incurred (a run's end, a session's) |
| `quantities` | Raw amounts as numbers in their own units: milliseconds, bytes, recipients; never prices |
| `dimensions` | Strings to group and filter by |

Dimensions every event has when they apply: `project`, `payer` (always `dream` today; `person` is kept for a cost a
credential of theirs might carry through Dream), `provider`. Then per meter:

| `meter` | `id` | Quantities | Dimensions |
| --- | --- | --- | --- |
| `sandbox_run` | `e2b:<E2B event id>` | `ms`, `vcpus`, `memory_mb` | `sandbox`, `execution`, `template`, `cause` (`project`, `refresh`, `sign-in`, `dev`, `harness-check`), `ended` (`paused`/`killed`), `kill_reason` |
| `browser_session` | `browserbase:<session id>` | `ms`, `proxy_bytes` | `session` |
| `mac_session` | `namespace:<instance id>` | `ms`, `vcpus`, `memory_mb`, `idle_ms` (its last use to its end), `ssh_sessions` | `instance`, `stop_reason` (`explicit`, `idle`, `turn-ended`, `deadline`, `provider-gone`, `archived`, `deleted`), `ended_by` (`namespace` when the end is Namespace's `destroyedAt`, else `dream`) |
| `storage_day` | `r2:<project id>:<YYYY-MM-DD>` | `bytes` (stored at the end of the UTC day) | |
| `email_sent` | `email:<message id>` | `recipients` | |

Only the keys that apply are present. Provider rules such as Browserbase's one-minute minimum are pricing, so they
live in the price book, not in the quantities.

**The sink today is D1** (`meter_events`, `MeterD1`): one row per event, the event exactly as above (quantities and
dimensions as JSON columns, `project` and `owner` also as columns for queries) plus columns that exist only for the
app: `center` (a `CostCenter`), `payer`, `cost_usd`, an estimate from the **price book**
(`apps/api/src/metering/Prices.ts`: dated list prices per provider, with their sources), `units` (the
amount in the center's `CostUnit`, as billed: hours, billed minutes, GB-months, messages, so a line's
quantity matches its dollars) and `price_book` (the book's date). The book prices everything past what plans include
(Browserbase's 100 hours, R2's 10 GB, Email Service's 3,000 messages), so a project's estimate doesn't depend on
what the others used first. Inserts are `ON CONFLICT (id) DO NOTHING`, and rows are never updated.

The existing `usage_events` rows (browser and Mac minutes, older sandbox estimates) are copied into `meter_events`
by a migration (0016), and the table stops being written. The sandbox estimates from the last 7 days are left out,
because E2B still has those runs and the backfill records them exactly; older ones become `sandbox_run`s on the
4 vCPU / 8 GB size of the time, with `estimated: "true"` (they counted only turns and their tail, so they're low).

**When billing comes,** a platform becomes another layer for `Meter` that sends each event (batched and retried;
the ids make retries safe), with customers keyed by the Dream user id, meters summing the quantities grouped by
`project`, and the platform's prices replacing the price book. The code that meters doesn't change, and the D1 rows
can be replayed into it. Pricing stays out of the events, so a price change never rewrites history.

## Where each cost comes from

**E2B sandbox time: lifecycle webhooks, with a backfill.** E2B posts every lifecycle event of the team to
`https://<apiHost>/webhooks/e2b`. The Worker checks `e2b-signature` (base64 SHA-256 of secret + raw body) against
the secret it holds, answers at once, and records a `sandbox_run` for each `paused` and `killed` event: those carry
`execution` (milliseconds, vCPUs, memory), exactly one billed run each. The sandbox's metadata says whose it was:
a project's sandbox and its refresh donors belong to the project (`cause` tells them apart), a model sign-in to the
person, anything else (`devSandboxMetadata`) to `dream`. Because E2B keeps events only 7 days and a webhook can fail,
a cron pages `GET /events/sandboxes?types=…paused&types=…killed` every hour (`17 * * * *`) and records what's missing
(same ids): the last 25 hours, and at 00:17 UTC the whole week. A signed delivery always gets a 2xx (204 recorded, 202
when the body doesn't decode), so E2B never retries what it can't fix; a bad signature gets a 401. A run whose
sandbox has a project but no user in its metadata is the project owner's.

The Worker registers its own webhook: an operator route (`POST /admin/metering/e2b-webhook`, behind
`x-dream-dev-secret`) generates the signing secret, keeps it sealed in D1, and creates or updates the webhook with
the Worker's E2B key. Nobody handles the secret, and calling it again rotates it. E2B takes a few seconds to sign with
a new secret (checked live: a delivery 2 s after the PATCH still had the old one, and one 15 s after had the new), so
the Worker keeps the previous secret too and accepts either. `?backfill=7` on the same route also reads the week
E2B still has, for the first deploy. The secret is sealed with the master key in `meter_webhooks`.
`apps/api/scripts/metering-webhook-check.ts` checks all of this against the real E2B with a throwaway receiver.

**Browserbase:** when a session ends (stopped, or found ended by the sweep), `GET /v1/sessions/{id}` gives
`startedAt`, `endedAt` and `proxyBytes`; Machines records a `browser_session`. **Namespace:** when a Mac is destroyed
(stopped, idle, or past its deadline), a `mac_session` with its shape and minutes from Namespace's `createdAt` to its
`destroyedAt` (read back after the destroy; only when Namespace can't be read, to when Dream saw it end, capped at the
deadline Namespace last answered). Each Mac's activity, from the start through every ssh session, deadline extension
and check of what ran on it to its stop, is in D1 `mac_activity` (`apps/api/src/db/MacActivity.ts`), which
GET `/admin/macs/activity?project=…` (or `?instance=…`) summarizes per Mac: minutes, idle tail, busy checks, tools seen. **R2:** the hourly job records each project's bytes once its UTC day has ended, summed from D1's
`media` and `attachments` rows (uploaded ones, with a project); the updates bucket is Dream's and isn't metered.
**Email:** each send, as one message ($0.35 per 1,000): an `EmailAccessLink` and each email the agent sends
(`SandboxRpcs.SendEmail`).

Not metered: Cloudflare Workers, D1 and Durable Objects (account-level, not attributable), and plan fees (E2B Pro,
Browserbase's plan, Namespace's). The operator's view says these are left out.

## Reading it back

`CostReport` (`apps/api/src/metering/Report.ts`) sums `meter_events` by center and payer for a UTC month and by
day for the last 30 days. It serves `AppRpcs.GetProjectCosts`, `AppRpcs.GetAccountCosts` and
`SandboxRpcs.GetProjectCosts` (shapes in `packages/domain/src/Costs.ts`). Operators (`DREAM_OPERATORS`, emails, a
plain binding from `.env`) also get `everyone`: each person's month and the overhead no person caused. A refresh
donor's run is its project's (`cause: refresh`), and a model sign-in's is its person's, with no project
(`unattributed`); overhead is what has no person: checks, probes, throwaway sandboxes. A project that's gone keeps
its costs, titled "Deleted project" and merged into one row by the app. `packages/sandbox-template/scripts/costs.ts` stays the operator's independent
cross-check, rebuilt from E2B's log.

## Watching it

`packages/sandbox-template/scripts/resource-review.ts` is the operator's daily review, read-only: a UTC day's spend by
center and project against the week before, each project's machine time by cause (turns, the tail after them, wakes
with no turn by what woke the sandbox, refresh donors), sandbox sizes against their CPU, memory and disk, the Macs'
idle tails and holds, browsers left open, storage, and whether the ledger keeps up with E2B. Findings come ranked by
what they cost a day, and it exits 2 when one needs action. Two tables exist for it:

- `sandbox_usage` (`metering/SandboxUsage.ts`): the hourly job reads E2B's metrics for every sandbox that ran in
  the last two hours and keeps CPU average and peak, memory used and disk per sandbox and UTC hour. E2B drops a
  sandbox's metrics when it's killed, and answers a long span only every five minutes, so this is what sizing is
  judged from later. E2B reports no swap; memory used near the total stands in for it.
- `sandbox_wakes` (`db/SandboxWakes.ts`): the ProjectDO notes, at most once a minute per reason, each time it uses
  a project's sandbox between turns (a delivery, a scheduled command or task, a visit, a relay delivery, a refresh,
  a move). E2B's runs say when a sandbox ran and `turn_usage` when the agent worked; these say why the rest
  happened. Kept 30 days.

## In the app

Costs sit beside the subscription's usage, never mixed into it: dollars here, the plan's percentages there, no
rings or window bars for costs. Each view of them ends with one short line, as the plan's part does with "Shares
are estimates.": "Estimates. None of this comes out of your plan.", and nothing below it. Only Dream's lines
(`payer: "dream"`) show: a person's own key (OpenAI's, say) goes straight to its service and isn't metered, so the app
has no person-paid part, and ignores one if it appears. (`apps/mobile/src/ui/Costs.tsx`, `src/data/costs.ts`;
fixtures `costs-*`.)

- **A project:** its row on `/costs` (below) opens `/costs/<projectId>`, a page with the total, last month beside it, and a line per cost center with what it bought ("Machine
  time · 41 hours", "Cloud browsers · 52 minutes"). Nothing at all for a project
  that hasn't cost anything this month or last, or against an API without costs. Storage shows no quantity, since
  GB-months so far this month don't read as anything.
- **All projects:** Settings has a "What Dream pays" card under the plans (this month, last month, the 30 days as
  small bars), absent until something cost anything. Its "See more" opens `/costs`, full screen like the plan
  cards' breakdown (`/plan/<provider>`): the 30 days (touch a bar to read a day), what it paid for, the
  projects largest first (each opens its page, above; archived ones say so; deleted ones
  are one row; `unattributed` is "Outside your projects").
- **Operators:** "Everyone on this Dream" at the foot of `/costs`, which only an operator's response makes appear,
  opens `/costs/everyone`: the month, the 30 days, what it paid for, each person's share, and the overhead no one
  caused; its line says Cloudflare and plan fees aren't counted.

What the app assumes of the API's shapes, for the Worker side to match: every center has a name in `centerTitle`
(`data/costs.ts`); a deleted project comes as `{ title: "Deleted project", archived: true }` with no icon, as
`GetAccountUsage` names one (the app folds them into one row); an API without the cost RPCs (or a failed fetch)
shows no costs anywhere rather than an error, since they're extra. A project's page is reachable from its row in
`/costs`; the project's own settings sheet no longer shows costs.

`CostPeriod.models` is always empty: it broke down model spend, which Dream no longer has. Apps and dreamds from before
December 2026 can't decode a period without the key, so the Worker keeps sending `[]` until none are left.

## The agent

`dream usage` prints what the project cost this month. No rules: the agent weighs cost like any other judgment.
