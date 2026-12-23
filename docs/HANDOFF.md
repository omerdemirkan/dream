# Handoff: continuing Dream in a new environment

Written 2026-11-09 by the coordinating agent that built and ran Dream in Outerloop, and brought up to date on
2026-12-22 by the agent that maintained it in Niteshift from Dec 4. Dream is live and in daily use. Read this first
(section 5 is where the work stands), then `AGENTS.md` (the project guide; `CLAUDE.md` is a link to it) and
`docs/PLAN.md`. Sections 1 to 4 and 8 describe setting up outside Niteshift; in a Niteshift task, "In a Niteshift
task" under section 3 replaces most of them.

## 1. Get the code

The code lives at **https://github.com/omerdemirkan/dream** (private). Its `main` is the same as the Outerloop
workspace's `main` as of this document. From now on, treat GitHub as the source of truth.

```sh
git clone https://github.com/omerdemirkan/dream.git && cd dream
```

`AGENTS.md` says `main` is "mirrored" to GitHub after each deploy. That was true while Outerloop's own git storage was
the origin. In the new environment GitHub *is* the origin, so `git push origin main` is all that step means now.

## 2. Install the tools

- **Bun 1.4.4.** The repo pins it in `packageManager`. Install with `curl -fsSL https://bun.sh/install | bash`, and
  make sure `~/.bun/bin` is on `PATH`.
- **Node 24 or newer.** dreamd runs on Node 24 inside the sandboxes. Scripts run fine on newer versions; the last
  environment had Node 26.
- **git**, **curl** and **python3** (a few one-off commands use it).

Then:

```sh
bun install
bun run check
```

`bun run check` runs the format check, typechecks every package, then runs all tests (about 1,100; around three
minutes). The typecheck runs all packages in parallel, and on machines with little memory the mobile package gets
killed. If that happens, typecheck one package at a time, then run the tests:

```sh
for p in packages/domain packages/agent-context packages/sandbox-template packages/dreamd apps/api infra apps/mobile; do
  (cd $p && bun run typecheck) || echo "FAILED: $p"
done
bun run format:check && bun run test
```

## 3. Credentials

In Outerloop no credential was ever in an environment variable. Outerloop's proxy added them to outgoing requests by
host, which is why `AGENTS.md` says `CLOUDFLARE_API_TOKEN=anything`. In a new environment you supply the real values.
The scripts read them from the environment when set, and some only gained that ability in the commit that added this
document.

### The root `.env`

`.env` is gitignored and was never committed. Create it at the repo root:

```sh
DREAM_DOMAIN=omer.build
DREAM_R2_ENABLED=true          # without it, a deploy unbinds media storage
DREAM_EMAIL_ENABLED=true       # agent email (dream email); without it a deploy drops the mail subdomain
DREAM_OPERATORS=<the founder's email>   # who sees everyone's costs in the app; it's a plain var, so it must be here
CLOUDFLARE_ACCOUNT_ID=2d98de7c4511e98d2f774c4fcc9b9b93
CLOUDFLARE_API_TOKEN=<real Cloudflare API token>
E2B_API_KEY=<E2B team API key>
NAMESPACE_TOKEN=<Namespace API token>
BROWSERBASE_API_KEY=<Browserbase API key>   # only the daily cost review reads it
```

Scripts expect it loaded into the shell: `set -a; . ./.env; set +a`.

| Credential | What uses it | Where to get it |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Deploys (`bun run infra:deploy`), reading D1 from scripts (costs, review, `qa.ts`), OTA publishing (reads `UPDATES_PUBLISH_SECRET` from D1) | Cloudflare dashboard → My Profile → API Tokens. It needs Workers Scripts, Workers Routes, D1 and R2 edit, Email Sending edit, and DNS and Zone access on `omer.build`. The "Edit Cloudflare Workers" template plus D1, R2 and Email Sending edit covers it. |
| `E2B_API_KEY` | Template builds (`bun run template:build`), every `*-check.ts` script, the cost scripts | e2b.dev dashboard → Team → API keys. It's the same key as the Worker secret of that name. |
| `NAMESPACE_TOKEN` | Mac scripts (`apps/api/scripts/mac-check.ts`, `apps/mobile/scripts/testflight-namespace.ts`), the review's Mac listing | cloud.namespace.so, Dream's workspace `lso1fm36nm1rq` → tokens. Same as the Worker secret of that name. |
| `BROWSERBASE_API_KEY` | The review's open-browser check | Browserbase dashboard → Settings. |
| GitHub | Clone and push | The founder's fine-grained token for `omerdemirkan/dream` expires **2026-12-09**. Make a new one, or use the new environment's own GitHub integration. |

**Credentials you don't need to supply.** These already live where Dream needs them and survive deploys:

- **Worker secrets in Cloudflare**, readable by name only: `APNS_*`, `ASC_TESTFLIGHT_KEY_P8`, `BROWSERBASE_*`,
  `DEV_LOGIN_SECRET`, `DREAM_ENCRYPTION_KEY`, `DREAM_SIGNING_KEY`, `E2B_API_KEY`, `GOOGLE_*`, `NAMESPACE_TOKEN`,
  `UPDATES_PUBLISH_SECRET`, and a few flags.
- **D1 `dream-ops`** (uuid `3f029b08-1f70-4f63-be13-6dc90ffd5f03`): its `settings` table holds `DEV_LOGIN_SECRET`
  and `UPDATES_PUBLISH_SECRET` for scripts. `qa.ts` and `updates.ts` read them with the Cloudflare token.
- **Namespace's vault** holds the App Store Connect key used for TestFlight builds (`docs/setup/testflight.md`).

**Never rotate `DREAM_ENCRYPTION_KEY`.** Every stored user credential (Claude and ChatGPT tokens, Google tokens,
pasted keys) is encrypted with it, and a new key makes them all unreadable. `infra/scripts/ensure-secrets.ts` never
replaces it.

### In a Niteshift task

The work moved to Niteshift on 2026-12-04, and `.niteshift/` sets a task's sandbox up, so sections 2 and 3 are
already done there:

- `.niteshift/setup` installs Node 24 and the pinned Bun under `/opt`, runs `bun install`, and writes the root
  `.env` with the plain settings only (domain, R2, email, account id).
- The credentials in the table above are Niteshift repository environment variables and are never written to disk.
  Run anything that needs them through the wrapper, which also loads `.env`:

  ```sh
  .niteshift/files/with-secrets bun run infra:plan
  .niteshift/files/with-secrets node packages/sandbox-template/scripts/resource-review.ts
  ```

  In a shell that isn't a login shell, run `. .niteshift/files/env.sh` first, or `bun` isn't found and `node` is the
  sandbox's own.

  It names any credential nobody has saved yet. `DREAM_OPERATORS` is kept there too (it's the founder's email), so
  deploy through the wrapper or the operator's view goes away.
- Git goes through Niteshift's GitHub integration, so the founder's token isn't needed for pushes.
- `.niteshift/services.yaml` runs Metro on the fixtures backend, and `.niteshift/mobile.yaml` declares the app's
  development build (`ns mobile build dream`), so Simulator checks run on Niteshift's rented simulators, not a
  Namespace Mac.
- **Pull requests, not pushes to `main`.** Branch as `omerdemirkan/<slug>`, open a PR, merge it, then deploy from a
  checkout of the merged `origin/main`. A second worktree kept on `main` (the last agent used `/root/ship`, with a
  copy of the root `.env`) keeps deploys apart from work in progress; `updates.ts publish` insists on a local branch
  named `main` that matches the origin.
- **Checking a screen.** Rent a simulator with the mobile tools (bundle id `build.omer.dream`), give the app about
  30 seconds to load from Metro, then open a fixtures link:
  `lim ios open-url "dream://fixtures/signed-in?to=/project/prj_liftlog"`. Scenarios combine with commas
  (`dream://fixtures/signed-in,live-slow?to=…`); `apps/mobile/README.md` lists them. The development menu covers the
  first launch (tap it away), `lim ios screenshot <path>` and `lim ios tap x y` work in a 402 by 874 point space, and
  there is no long-press, so hold menus go unchecked. Release the simulator when done. The simulator leaves after
  five minutes without a `lim` action.
- Subagents' worktrees under `.claude/worktrees` break `bun run check` (biome finds a nested config). Run checks from
  a checkout outside the repo's tree, and remove the worktree afterwards.

## 4. Deploying from a new machine

Read "Deploying" in `AGENTS.md`. What's different on a fresh machine:

- **Alchemy state.** It was kept locally in `.alchemy/`, which is gitignored and not in the repo. `infra:deploy`
  already passes `--adopt`, and the D1 database and R2 bucket names are pinned in `apps/api/src/Resources.ts`. So a
  fresh machine adopts the live Worker, DO classes, D1, R2, routes and DNS instead of creating new ones.
- **Run a plan before the first deploy.** Run `bun run infra:plan` first and read it. From a checkout with no
  `.alchemy/` state, every plan says `[Api]`, `[GatewayWildcard]` and `[Mail]` "create" and the zone, D1 and R2
  "adopted". That's expected: the deploy then finds the live `dream-api` and updates it in place (its log says "found
  dream-api"). If it plans to *create* the D1 database, an R2 bucket or the zone, or to *delete* or *replace*
  anything, stop and find out why before deploying.
- **Deploy only from an up-to-date `main`.** Every deploy replaces the whole Worker, so deploying from a stale branch
  rolls back other people's fixes.

| What changed | Command | Then |
| --- | --- | --- |
| Worker (`apps/api`, domain shapes it uses) | `bun run infra:deploy` | `curl https://dream.omer.build/health` returns 200 |
| dreamd, `dream` CLI, prompts, skills (`packages/dreamd`, `packages/agent-context`, `docs/prompts`) | `bun run template:build` (about 5 min; runs a turn on each harness against fake models before making the build current) | Running sandboxes pick it up between turns |
| App JavaScript (`apps/mobile`) | `node apps/mobile/scripts/updates.ts publish` | Phones get it on next launch. Native changes need a TestFlight build, and `publish` says so. |

Pushing to GitHub is part of every deploy (`git push origin main`).

Live identifiers, in case something needs checking:

- **API:** `https://dream.omer.build`. Published apps are served at `*.omer.build`.
- **Cloudflare:** Worker `dream-api`. Main D1 is `Dream-Database-prod-kccyzam25lk62vk7` (uuid
  `9bb56e9d-a0b2-47f9-a10c-a18d51c7d86f`). R2 buckets are `dream-media` and `dream-updates`.
- **E2B templates:** `dream-sandbox` and `dream-sandbox-large`. The current build is `release-447ed721665bedc9`.
  Roll back with `bun run template:build promote <release>`.
- **App:** the newest TestFlight build is `30766857` (runtime version `0482e0606c430d1e39776f618265c2f36798cd11`); the
  one before it is `26858598` (`a1f567dbc9c6183f7d3fbf850f60f325cec74a1d`), whose last OTA is `3cc0be5e` (commit
  `d0d9b18`, PR #30). `node apps/mobile/scripts/updates.ts status` shows what's live for each.
- **Everything on `main` up to PR #30 is deployed** (Worker with D1 migration 0025, template, OTA), and PR #18 is in
  the TestFlight build.

## 5. Where we left off

### Shipped Dec 4–20 from Niteshift (all live)

The founder's direction through all of it: "I want to simplify and reduce complexity wherever possible."

- **The Status card above Chat is gone.** So are milestone bars and steps, everywhere (project screen, Home, the
  prompts). What replaced them is one line the agent writes with `dream note`, shown as the subtitle under the
  project's name; without one, the subtitle is the deterministic line (`apps/mobile/src/ui/subtitle.ts`). The old
  wire fields (`StatusNote.blocks`, `quiet`, milestones) still decode, since a phone may be a build behind, but
  nothing produces or shows them. The turn prompt tells the agent when it hasn't written a line (`NotePresence`).
- **The project header is as plain as it gets:** Back, the name (tap to rename) and its one-line subtitle, the bell
  when there is something, and a cog. Several expandable-header versions were built and dropped on the way (PRs
  #17–#21); don't bring them back. Nothing is pinned above Chat, questions included.
- **The cog opens the project's settings** (`ProjectSettings.tsx`): what share of the plan's week or session this
  project used, and the plan and agent choices. The full cost breakdown per project lives under Settings → Dream
  usage (`app/costs/[id].tsx`), not in the project.
- **Usage figures say how old they are.** Claude's figures come only from Claude Code's `rate_limit_event` during a
  turn that calls the model, so the plan page gives the reading's age and whether the window has reset since
  (`resetSinceReading`). `docs/research/verified-facts.md` has what was established.
- **Project names and icons.** Dream notices an unnamed project and names it; the person can rename it (tap the
  name) and change its icon from Home's hold menu (`SetProjectIcon`, `Project.iconBy`, D1 migration 0024). The
  person's choice wins over the agent's.
- **Archived projects** have a group of their own in Settings, apart from the account. They are not on Home (PR #22
  put a line there and was reverted).
- **A plan that stops working says so** in Chat instead of being retried silently (PR #10).
- **Loading.** A project opening before its snapshot shows nothing, then "Catching up", then "Can't reach Dream.
  Trying again." as one quiet line. No card, and no light corners while the screen slides in.
- Smaller: New idea no longer counts words; dreamd's socket refuses `ReportProgress`; `architecture.html` at the
  root explains how Dream fits together; the status-card mocks are in `mocks/screens/status-directions/`.

### Shipped on Nov 8–9 (all live)

- **Reply crash.** Reply on an expanded question or access card no longer crashes the app. A test
  (`apps/mobile/test/worklets.test.ts`) catches the cause.
- **App crash and error reports.** These go to `POST /client-errors` and are stored in D1 `client_errors`. Read them
  at `GET /admin/client-errors` with header `x-dream-dev-secret: <DEV_LOGIN_SECRET>`.
- **Keyboard.** Chat and threads show a "Hide the keyboard" button while typing. Opening a question or thread puts
  the keyboard away.
- **Advanced button.** On New idea it's now a round icon button like the mic, paperclip and send buttons.
- **Agent observability.**
  - Each project keeps a log. dreamd writes the sandbox half to `~/.dream/logs/*.jsonl`; the ProjectDO keeps the
    gateway's requests, notifications, relay alerts and refreshes.
  - `dream logs` merges both halves.
  - "Dream noticed a problem" alerts fire for a failing published app, a scheduled job failing repeatedly, and low
    memory or disk.
  - Each turn reports memory and swap peaks into D1 `turn_usage`.
  - The system prompt now makes the agent own the experience after shipping (`docs/prompts/system/opening.md`,
    `success.md`, `once-its-live.md`).
- **Resource telemetry and a daily review.**
  - D1 `sandbox_usage` stores hourly CPU, memory and disk per sandbox. `sandbox_wakes` records why a sandbox woke
    between turns.
  - `node packages/sandbox-template/scripts/resource-review.ts` is the daily review. It exits 2 when something needs
    action.
- **Live-loading state.** The project screen no longer goes blank while its live connection reconnects. It shows the
  last view, then "Catching up", then "Can't reach Dream".
- **Settings B.** Settings was redesigned as an index of rows, each opening a page. The founder picked this direction
  from three mocks.
- **Mac costs.** Mac idle-stop is based on probes (stops after 15 min unused) and logged in D1 `mac_activity`. This
  came out of the Mac cost investigation.
- **GitHub mirror.** The repo was pushed to GitHub.

### Open items, most important first

1. **TestFlight build `30766857` is on the founder's phone** (they said so on Dec 22, Pacific). It has PR #18's Swift
   (no step segments in the Live Activity), so `main`'s runtime version is now `0482e060…`; `26858598` gets no more
   updates. Nobody has reported how the Live Activity looks on the phone yet. Builds expire 90 days after
   upload, so the next one is due by late March 2027. This one took 7 min 28 s on a 6 vCPU Mac: 8 billed minutes at
   $0.09, about $0.72 at list price (not checked against an invoice).
2. **Which Claude account Dream is using: almost certainly the founder's old one.** They changed account once, from
   work to personal, and say the work account is long gone. But the token in use was pasted on the connect page on
   2026-11-05T03:16Z and nothing has replaced it, and it still runs turns. Its week resets Wednesdays 14:00 UTC, while
   their personal account's resets Tuesdays 11:00 UTC. In November its usage also rose between Dream's turns, so they
   were using that account themselves; since Dec 4 only Dream moves it. Reconnecting in the app (Settings → Claude →
   Reconnect, on the personal account) settles it: a new `model_connections` row, then a Tuesday reset after the next
   turn. If the reset stays on Wednesdays after that, setup tokens are metered apart from the app and the account was
   right all along. Read-only checks only, and never print the token.
   Their first try (2026-12-23) failed on a bug in the sign-in, fixed in PR #31. Their second connected at 04:01 UTC
   (`mcn_RSSPIsHMWHGpRkvCshxjFX`) and replaced the old connection. Still to see: a turn on it, and its weekly reset.
3. **Nothing from this period was seen on a physical iPhone.** Everything was checked in the Simulator on fixtures.
   Not checked at all: the "Change icon" entry in Home's hold menu (no long-press in the simulator tools), a real
   agent writing its line with `dream note`, and the Live Activity without steps.
4. **The daily cost and resource review is scheduled** since Dec 22 (see Recurring duties). The standing finding is
   that The Morning Build's large sandbox is more than it needs. Usual spend is $0.20 to $0.40 a day, nearly all of it
   visits to two published apps (The Morning Build, Arabic Vocab Podcast).
5. **Namespace works again.** The old token had expired and the free trial has ended. The founder made a new token on
   Dec 22 (Pacific), saved in Niteshift and set as the Worker secret, and a TestFlight build ran on a Mac with it, so
   Macs start and are pay-as-you-go now ($0.06 a minute for 4 vCPUs, $0.09 for 6). It was to be made with
   `--expires_in 365d`, so extend it before late December 2027 with `nsc token refresh`, which keeps its value (an
   expired one can't be refreshed). Not tried yet: a project renting a Mac through the Worker, and the command
   service, which was down from Nov 8 (`RunCommandSync` timed out on every new Mac). While it's down a forgotten Mac
   stops 60 minutes after its last SSH instead of 15. The planned fallback is dreamd probing the Mac over the SSH it
   already has.
6. **Leftovers of the simplification:**
   - `dream work --help` and `dream work list` still talk about rows on the card.
   - `dream note` accepts about two lines' worth of text; the header shows one.
   - `docs/PLAN.md`, `apps/api/README.md` and the HTML mocks (`mocks/deck-v3.html` included) still describe the
     Status card and milestones. The app is the truth where they differ.
   - Settings lists "AnkiWeb" twice because two projects (Arabic conversation partner, Arabic Vocab Podcast) each hold
     an AnkiWeb key file of their own. The rows just don't say which project they belong to.
7. **On hold or parked:** a Google (Antigravity) plan as a third harness. The founder's decision (2026-12-22, Pacific):
   wait for Vercel's adapter, check every day, and add it once it exists. The daily review checks (below); what's known
   is in `docs/research/verified-facts.md`. Also parked: follow-up questions on
   `architecture.html`; `harness:update` currently wants to cross a major version of a CLI, so read
   `harness:update status` before running it.
8. **Older known gaps:**
   - Optional credential hygiene: on Nov 8 a sub-agent's transcript captured Anki Voice's injected credentials from
     E2B's sandbox details. Nothing left the workspace; replacing the OpenAI key is the founder's call.
   - `turn_usage` cost is null for turns stopped at a usage limit.
   - The Codex half of `scripts/prompt-refresh-check.ts` never ran.
   - `test/daemon.test.ts` in dreamd fails now and then with `EADDRINUSE`; a rerun passes.
   - The Morning Build sits on a large sandbox it rarely needs, about $2 a month. Only its agent can move it.
   - The `dream-updates` R2 bucket has no pruning. It held 673 MB on Dec 22, far inside R2's free 10 GB.
   - E2B is on the Hobby plan (1-hour run cap, handled by pausing and resuming); see `docs/setup/e2b-pro.md`.

### Recurring duties

- **Daily cost and resource review (was 15:00 UTC).** Run each through `.niteshift/files/with-secrets`:

  ```sh
  node packages/sandbox-template/scripts/costs.ts --days 1 --budget 5
  node packages/sandbox-template/scripts/resource-review.ts
  ```

  Chase each finding to its root cause and fix it. Only bring the founder genuine decisions. The founder made the
  agent own cost and resource monitoring and doesn't want routine findings.

  The Niteshift automation "Dream: daily cost and resource review" (`aut_wMvWyYOdaCWhx8WWslfQC`) runs this every day
  at 15:10 UTC on Sonnet. It reads this file for what's already known, so keep the open items current. It may open a
  draft pull request with a fix, but never merges or deploys; the maintaining agent does that.
- **Vercel's Antigravity adapter.** The same automation looks for it on npm (`@ai-sdk/harness-antigravity`, or any
  `@ai-sdk/harness*` package naming Antigravity, Gemini or Google) and at vercel/ai#25990, and tells the maintaining
  task when it's there. That task adds it. Once the work starts, say so in open item 7, which stops the daily notice.

## 6. How the founder works

These are standing preferences, learned over the build. Follow them without being asked.

- **Ship without asking.** Build, test and deploy whatever they ask for. Offer options or design docs only when they
  ask for them. For a substantial new feature, ask questions one at a time, then show mocks: several only if the
  directions are truly divergent. Settings went that way: three directions, they picked one, then it was built.
- **Platform fixes over prompt workarounds.** When the agent in a sandbox misbehaves, fix Dream itself if you can.
- **Agent prompts give context and goals, not rules.** Keep them model-agnostic. Edit sections in `docs/prompts/`,
  then run `bun run sync-prompts`.
- **User-facing text is sparing and natural.** Brevity should come from choosing what matters, not from clipped
  fragments or "Label: value" lines.
- **"Add" affordances** are dashed tiles shaped like the items they add, never a small standalone "+".
- **Vendor-neutral billing design.** Metering is built so a usage-billing vendor can be added later. Don't name a
  vendor or adopt one's shapes until they choose one.
- **Simplify.** When something isn't working after a couple of tries, they would sooner remove it than refine it.
  Delete the code that goes with it in the same change.
- **Read their words narrowly.** "The placement feels weird" meant move it within the page, not to another screen.
  When a request could mean a small change or a large one, make the small one.
- **They report from their phone with screenshots,** usually minutes after an update. Fix, check in the Simulator,
  merge, publish, and say what was and wasn't verified.
- **Delegate heavy work to smaller models.** Subagents run on Opus or smaller unless they ask for more.
- **Restate open questions.** Their UI collapses messages, so repeat any open question at the end of each message.
- **Settled calls.** Claude and ChatGPT terms-of-service risk in Dream is decided; don't re-raise it. Model tokens always
  come from the person's own plan: Dream never pays for or meters them.

## 7. Safety rules

- **Never print, log or commit a secret.** That includes:
  - sandbox output, which can contain the founder's Claude token,
  - E2B's `GET /sandboxes/{id}`, which returns injected credentials in plain text,
  - the founder's email in public places.
- **Keys never pass through chat.** Ask the founder to put credentials into a secret store or the environment, not to
  paste them.
- **Leave the founder's real projects alone.** Don't message them, start turns in them, or change their files:
  - Anki Voice (`prj_fc22f93d64294d6b9ba03eda1eda0ac1`)
  - Arabic conversation partner (`prj_50afbb8354364385a4bac4bcf6380bbc`)
  - The Morning Build (`prj_07bb28f6d1524f67830c55ba4396b5e8`)
  - Arabic Vocab Podcast (`prj_1c4548dce94c4965aa62a2f493588309`), First Word, and anything else on their account
    that a check of yours didn't create

  Read-only checks are fine. Never stop or touch a project agent's Namespace Mac.
- **Don't spend the founder's Claude or ChatGPT subscription on tests.** The checks run against fake model servers
  (`packages/dreamd/scripts/fake-*.ts`). `qa.ts` signs in as the founder by default, and `qa.ts idea` starts a real
  turn on their subscription, so don't use it for testing. End any QA run with `qa.ts done`.
- **Throwaway sandboxes** carry `devSandboxMetadata(...)`, and the Worker reaps orphans after an hour. Dev Macs on
  Namespace are labelled `dream=sim-check` or `dream=mac-check`. Destroy them when done; there's one Mac slot.
- **One deployer at a time.** If several agents work in parallel, only one deploys, from an up-to-date `main`.

## 8. What doesn't carry over from Outerloop

- **Credentials** came from Outerloop's proxy. Now they come from `.env` (section 3).
- **Sub-agents, timers and background jobs** used `ol threads`, `ol listen` and `ol jobs`. Use whatever the new
  environment offers, or a person and a calendar. The duties in section 5 are what those timers were for.
- **iOS Simulator checks** ran on a Namespace Mac (Xcode 26.4 or newer), because Outerloop's Simulator only has Expo
  Go. See "Screens" and "TestFlight" in `apps/mobile/README.md`; the scripts need `NAMESPACE_TOKEN`. Every screen
  state has a fixtures link (`DREAM_BACKEND=fixtures`).
- **Showing mocks to the founder** used a temporary public link from the sandbox. The Settings mocks are in
  `mocks/screens/settings-directions/` on branch `settings-directions`, with PNGs, for reference.
- **The agent's memory notes** for this founder are folded into section 6.
