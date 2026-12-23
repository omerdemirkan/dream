# Verified facts (checked against primary sources, 2026-11-04)

## Subscriptions / ToS
- Anthropic (code.claude.com/docs/en/legal-and-compliance): a platform MAY host the unmodified Claude Code
  binary in sandboxes, and an end user MAY sign in to it with their own Claude subscription, via Anthropic's
  own sign-in flow. Developers may NOT offer Claude.ai login in their own apps, route requests through
  Pro/Max credentials on users' behalf, or collect/store/intermediate Claude.ai credentials or session tokens.
  Agent SDK products should use API keys. Hosting requires agreeing to Commercial Terms; no reselling usage.
  => pi-durable / Agent SDK on a Claude subscription is not allowed. Claude token must not go through Dream's vault.
- OpenAI "Sign in with ChatGPT" plan usage (DevDay 2026-09-29, limited preview, 16 partners incl. Pi, OpenCode):
  third-party apps can spend a Plus/Pro user's plan allowance. Access token 1h, refresh 30d (rotating).
  Per-app weekly caps set by user. Apps expected to show "Using ChatGPT plan" + Manage usage link.
  Source: thenewstack.io/sign-in-with-chatgpt/
- OpenAI Realtime API (voice) is API-key billed only; ChatGPT plans don't cover it.

## Packages (npm, 2026-11-04)
- effect 4.1.2 (v4 stable). @effect/atom-react 4.1.2, @effect/platform-browser 4.1.2, @effect/vitest 4.1.2.
- alchemy 2.0.0-beta.85 (Effect-based v2 line).
- [DROPPED by user 2026-11-04 — do not use] @earendil-works/pi-durable 1.5.0 (experimental): durable harness; SQLite/JSONL/memory storage; tasks with
  checkpoints; durable sleep/wake; child tasks/subagents; usage+cost docs; built on pi-ai + chord.
- @earendil-works/pi-ai 1.5.0: providers incl. OpenAI w/ Sign in with ChatGPT OAuth, Anthropic, etc.
- ai 7.0.162; @ai-sdk/harness 1.0.173 (HarnessAgent, experimental) + @ai-sdk/harness-claude-code
  (backed by claude-agent-sdk), @ai-sdk/harness-codex (backed by @openai/codex-sdk), @ai-sdk/harness-pi.
  Sandbox providers: @e2b/ai-sdk-sandbox 0.3.0 (official E2B), ai-sdk-sandbox-local, @ai-sdk/sandbox-vercel.
- durable-harness 0.0.1 (vercel-labs): runs Claude Code/Codex only in Vercel Sandbox -> not usable with E2B.
- e2b 2.63.0; @browserbasehq/sdk 2.25.0; @browserbasehq/stagehand 4.4.0; expo 58.0.23; @infisical/sdk 5.0.2.

## Infra behaviors (from research, verify again during build)
- E2B: lifecycle onTimeout:"pause" + autoResume:true; HTTP to exposed port resumes paused sandbox.
- E2B egress rules (checked 2026-11-08 in a sandbox): a rule's header transform applies to HTTPS and to WebSocket
  upgrades alike. Hosts with a rule are re-signed with E2B's CA, which the system bundle trusts (curl, Python's
  urllib) but Node, Bun and Python's requests/httpx don't, so dreamd sets NODE_EXTRA_CA_CERTS, SSL_CERT_FILE and
  REQUESTS_CA_BUNDLE to /etc/ssl/certs/ca-certificates.crt for every process it starts, under every harness: without
  them a Node app can't reach any connected service's host.
  Public URL https://<port>-<id>.e2b.app; allowPublicTraffic:false requires e2b-traffic-access-token header.
  E2B network rules can transform requests at egress (header injection) — verify.
- Infisical Agent Vault: HTTPS_PROXY forward proxy, sandbox holds session token, proxy injects real creds.
  Header swap can't do SigV4 / HMAC-signed / JWT-assertion auth without proxy-side re-signing.
- Namespace: macOS (M4 Pro / M5 Max) instances via API/CLI, Xcode + simulators, SSH. Billed per unit-minute.
- Browserbase: CDP/Playwright connect, recordings, live view URL, persistent contexts.
- APNs: collapse-id only coalesces undelivered; removing delivered notifications needs on-device code
  (silent push -> removeDeliveredNotifications). Live Activities: push-to-start (iOS 17.2+) / update tokens,
  direct APNs (not Expo push), 4KB payload, ~8h active / 12h lock screen.
- Competitors: Lovable (chat + Details timeline), Replit Agent (task board kanban), Devin (progress tab),
  Instinct (Noah Shinn; personal agent over text/phone; user sees only messages it chooses to send),
  Meta Muse (personal agent, surfaces outcomes not steps).
- Prompting: Claude Code system prompt cut ~80% for Fable 5 ("this new class of models want a smaller system
  prompt; examples tend to constrain it"). Principles: context over rules, goals over procedures, explain why,
  no conflicting rules, progressive disclosure via skills.

## Decisions so far
- v1 audience: the user + a few friends; operator pays infra. Record per-project machine time from day one
  so credits / pass-through billing can be added later.
- Harness: Vercel AI SDK `@ai-sdk/harness` HarnessAgent with Claude Code and Codex adapters. No pi-durable.
- Support both Claude and ChatGPT subscriptions. Sign-in runs through each CLI's own login flow inside the
  sandbox, with Dream relaying the link/code (Codex device code; Claude paste-back code).
- Voice: option 1 (voice model leads, foreman listens in and can inject notes). ChatGPT users: Codex app-server
  experimental `thread/realtime/*` (WebRTC SDP from phone, billed to ChatGPT plan, appendText for notes).
  Claude-only users: OpenAI Realtime/GPT-Live on operator API key, Dream builds the listen-in bridge.
- Code lives in code.storage (Pierre): repo per project via @pierre/sdk, JWT-authenticated git remotes usable
  from E2B, ephemeral branches / forks (good for throwaway prototypes), GitHub sync for export, webhooks.
  Docs: https://code.storage/docs/llms.txt
- Claude sign-in: user-scoped token in Infisical, injected by egress proxy (sandbox gets a placeholder).
  One sign-in per user via Anthropic's flow run by Dream (`claude setup-token` in a throwaway sandbox, user
  taps Authorize + pastes code once). Plan as of 2026-11-04; friends' tokens are the residual ToS exposure.

## Scope cut (2026-11-04, founder): test core assumptions, not the whole product
- Codex / ChatGPT only. Claude Code is out for now (simplicity; voice via Codex realtime).
- Project repo lives only in the E2B sandbox. No code.storage, no GitHub. Publishing to GitHub = agent requests
  a GitHub integration through the normal credential flow.
- Integrations and the ChatGPT sign-in are user-scoped: entered once, shared by all of a user's projects.
  Note: ChatGPT refresh tokens rotate on each refresh, so a shared login must be refreshed centrally (proxy holds
  real tokens; sandboxes get placeholders) or sandboxes will invalidate each other.
- REVERSED same day: Claude Code is back, built upfront alongside Codex (operator already pays for sandboxes,
  browsers, simulators, so paying for voice for Claude users is fine). Claude sign-in: user-scoped, once.
- Proposed: one voice path for everyone — OpenAI realtime (GPT-Live / gpt-realtime) on the operator's API key,
  with Dream's own listen-in bridge to whichever foreman (Claude Code or Codex). Avoids depending on Codex's
  undocumented experimental realtime API.
- v1 scope adds (founder): Namespace Mac for iOS apps; Live Activities; Google OAuth integration
  (interpreted as: Google is the first one-tap integration — Gmail/Calendar/Drive/Sheets; everything else by
  pasted key with header swap). Google OAuth app will show "unverified app" warning until verified (fine for
  friends; verify 100-user cap / restricted-scope behavior during build; avoid "Testing" status because its
  refresh tokens expire after 7 days).

## Design decisions (2026-11-04)
- Direction: Deck (dark, decisions-first home, project = roadmap with needs pinned to milestones).
- Project screen = two tabs: Status (default, live-updating roadmap card) | Chat.
- Chat is Instinct/Muse-style: only messages the agent explicitly chooses to send (plus the user's). Never tool
  calls, thinking, or streamed output. Implies a `send_message`-style tool for the agent.
- Never expose "foreman" or the orchestrator concept to the user.
- NO live voice conversation (GPT-Live dropped entirely). Input everywhere = keyboard + dictation (speech to
  text into the composer, then send). Rationale (founder): no foreground agent filling the air; the background
  agent researches as much as it can and asks sharp, direct questions; long pauses are fine.
- Dictation engine: on-device iOS speech recognition (no API key) unless quality forces otherwise.
- iOS distribution: each person's own Apple Developer account ($99/yr), connected once as an integration
  (App Store Connect API key: issuer ID + key ID + .p8), requested by the agent when the first iOS app is ready to
  install. User is their own internal tester → no TestFlight review. Builds expire after 90 days → agent
  re-uploads as maintenance. Open design issue: xcodebuild/altool need the .p8 on the Mac; either place it on the
  ephemeral Namespace Mac only for the signing/upload step (pragmatic exception to "no secrets in sandbox"), or
  have the proxy mint the ES256 JWT for api.appstoreconnect.apple.com and keep signing assets server-side.
- Design LOCKED: Deck v3 (mocks/deck on origin, commit d3ba192). Change: "Something else…" (free text + dictation)
  only in the expanded full-screen view, not inline on chat cards.

## Implementation research (verified 2026-11-04)
- @ai-sdk/harness-claude-code: backed by claude-agent-sdk; ships a bridge process inside the sandbox that talks to
  the host over WebSocket on a loopback port. Installs its own pinned claude CLI with pnpm (~1.5 GB peak; template
  needs pnpm + >=2 GB RAM). @ai-sdk/harness-codex: runs `codex app-server` in the sandbox over JSON-RPC.
- HarnessAgent host can run on the same machine via a local sandbox provider (ai-sdk-sandbox-local 0.1.2,
  ai-sandbox-local 0.1.1; "no isolation", fine inside the E2B VM). Resume: session.detach()/stop() return resume
  state; createSession({ sessionId, resumeFrom }).
- E2B (e2b 2.63.0): lifecycle { onTimeout: "pause", autoResume: true }; resume triggered by SDK ops AND HTTP to
  exposed ports; after resume min 5-min timeout. Pro $150/mo: 24h max continuous runtime (pause/resume resets it),
  paused sandboxes retained indefinitely (Hobby too), 100 concurrent. allowPublicTraffic + trafficAccessToken exist.
- E2B egress: network.rules = per-host (exact or *.wildcard) header-injection transforms applied by E2B's egress
  proxy (HTTPS only; headers only; values resolved client-side, never enter the VM); allowOut/denyOut;
  egressProxy = BYO SOCKS5 tunneled on host (sandbox can't bypass). Rules updatable on a running sandbox.
  => Credential injection can be E2B-native, with Infisical as the vault of record.
- Namespace macOS: $0.04–$0.20/min by shape; plan gating unclear (pricing page: Team $100/mo+; limits doc lists
  Developer too). Access: nsc ssh / native ssh with key / GetSSHConfig API short-lived creds.
- APNs: no server-side way to remove delivered notifications; best effort = silent push -> app removes by id,
  plus cleanup on app open. Live Activities: build widget target via @bacons/apple-targets (expo-live-activity
  deprecated per npm — verify); APNs direct from Worker (ES256 JWT via WebCrypto).
- Dictation: expo-speech-recognition 58.0.1.

## Architecture decisions (2026-11-04, founder)
- Global relational DB for everything above a project (users, invites, devices/push tokens, model connections,
  integrations metadata, projects index, usage ledger, cross-project projections like open asks for Home).
  Per-project state (chat, asks, status card, schedules, sandbox lifecycle, live activity) in one Durable Object
  per project. No per-user DO for data. Proposed global DB: Cloudflare D1 via @effect/sql-d1 4.1.2;
  DO SQLite via @effect/sql-sqlite-do 4.1.2.
- Agent context (not a rule): users may later turn a project into something serving millions. Keep a clean seam
  between product code that would survive and the single-sandbox scaffolding that would be torn out (local DB,
  local queues/cron, process supervision, hosting from the sandbox).
- Credential injection: E2B egress network.rules header transforms; Infisical is the vault of record; Dream backend
  pushes values to E2B on sandbox create/resume and on token refresh. Fallback if trouble: Infisical Agent Vault
  proxy (via E2B egressProxy/HTTPS_PROXY + CA).
- Private apps PUNTED. Web apps are public at an unguessable URL: https://<slug>-<random>.<domain> via a small
  gateway Worker → the project's E2B port URL (stable across sandbox re-creation; wakes the sandbox). Agent context:
  anyone with the link can open it; protect sensitive data inside the app if needed.
- Agent continuity: event-driven turns. The agent works within a turn as long as it wants; when it stops it sleeps
  until something wakes it (user message/answer, a self-scheduled wake, an alert from its app via `dream wake`,
  usage reset). Dream never auto-"continues" it. Agent reaches Dream through one `dream` CLI in the sandbox, usable
  by apps it builds too.

## Build kickoff (2026-11-04)
- Founder approved the plan. Implementation subagents: Opus. No per-step review / UX review rounds; target is
  functional and matching Deck v3.
- Credentials requested via ol connections (workspace scope): cloudflare-api (api.cloudflare.com, bearer),
  e2b-api (api.e2b.app, X-API-KEY), infisical-api (app.infisical.com, bearer, Token Auth identity),
  browserbase-api (api.browserbase.com, X-BB-API-Key), namespace-compute (us.compute.namespaceapis.com, bearer),
  expo-api (api.expo.dev, bearer). Test each before building on it.
- Production runtime secrets live in Infisical (operator folder); the deployed Worker gets one Infisical
  credential. ol connections are for dev/testing only and can't be read by the deployed Worker.
- Cloudflare verified 2026-11-04: account 2d98de7c4511e98d2f774c4fcc9b9b93, zone omer.build (7607e25c5b01b03ce152488e2dffb0cc,
  Free plan, no DNS records). Worker upload/delete OK, D1 create/delete OK, DO namespaces list OK, routes/DNS OK.
  R2 NOT enabled (needs dashboard enable). No workers.dev subdomain yet. Universal SSL covers only first-level
  wildcard (*.omer.build), so app hosts should be first-level: <slug>-<rand>.omer.build.
- E2B verified 2026-11-04 (account on HOBBY plan: "Timeout cannot be greater than 1 hours" → needs Pro):
  * Node E2B SDK bypasses env proxies (own undici Agent); pass `proxy: process.env.HTTPS_PROXY` in opts when the key
    is injected by an HTTPS proxy (dev only; production Worker has the real key).
  * network.rules header injection WORKS: placeholder Authorization replaced, secret absent from sandbox env.
  * Setting `network` makes public URLs require `e2b-traffic-access-token` (sbx.trafficAccessToken). Gateway adds it.
  * HTTP to exposed port of a PAUSED sandbox (with token) auto-resumed in ~180 ms; background server process survived.
  * Base template = 2 vCPU / 512 MB / Node 20 → npm i of CLIs OOM-killed. Custom template via
    Template().fromNodeImage('24')...; Template.build(tpl, name, {cpuCount, memoryMB}) built in ~52 s.
- E2B `dream-sandbox` template verified 2026-11-05 (template f6mkmzgx3xm1n2vt1j8b, team-private; build ~2 min):
  * node:24 is Debian 12 (bookworm), Node 24.22.2; pnpm 12.14.0, Bun 1.4.4, Playwright 1.64.1 Chromium in
    /opt/playwright; Claude Code 2.1.290 and codex-cli 0.165.0 (the adapters' pins) pre-installed by
    `dreamd bootstrap`. 4 vCPU / 7956 MB, 14 GB disk with 11 GB free. Sandbox.create ~1.4 s.
  * The start command's process (the dreamd supervisor) is in the snapshot: every new sandbox already has dreamd
    running, waiting for /home/user/.dream/dreamd.env. Writing that file starts it within a second (dreamd checks for it every second).
  * Sandbox.create in e2b 2.63.0 is secured by default: port URLs return 403 without `e2b-traffic-access-token`
    even when no `network` is set (correcting the note above).
  * With lifecycle pause + autoResume: pause took 0.8 s; Deliver to the paused sandbox's port URL resumed it and
    returned in 1.3 s; the same dreamd process ran the next turn in the same Codex thread.
  * Codex in API-key mode against a chatgpt.com-style base URL sends `Authorization: Bearer <CODEX_API_KEY>` and no
    ChatGPT-Account-ID, so the egress rule must add both (ModelEgress does). Real chatgpt.com still untested.
  * Claude Code 2.1.318 with placeholder CLAUDE_CODE_OAUTH_TOKEN: no local validation, reaches API → 401 "OAuth access
    token is invalid" (so header swap on api.anthropic.com should work). Codex 0.166.0 without auth.json uses
    api.openai.com/v1/responses; ChatGPT-auth path (chatgpt.com/backend-api/codex) still to test.
- INFISICAL DROPPED (founder, 2026-11-04). User credentials (Claude token, ChatGPT tokens, Google OAuth tokens,
  pasted keys, App Store Connect keys) are stored AES-GCM encrypted in D1 (`secrets` table; envelope key held only
  as a Worker secret). Operator keys (E2B, Browserbase, Namespace, APNs .p8, Google client secret) are Cloudflare
  Worker secrets entered by the founder in the dashboard. Infisical Agent Vault remains the fallback only if E2B
  egress injection falls short.
- Namespace verified 2026-11-04: Connect JSON over HTTPS to us.compute.namespaceapis.com works with the bearer
  token (Node fetch through proxy). CreateInstance {shape:{virtualCpu:4,memoryMegabytes:7168,os:"macos",
  machineArch:"arm64",selectors:[{name:"macos.version",value:"26.x"}]}, deadline} → RUNNING in ~17 s.
  GetSSHConfig {instanceId} returns sshPrivateKey (base64 bytes), username, endpoint — needs the token's "ssh"
  action (first token lacked it → 403). DestroyInstance works.
- Browserbase verified 2026-11-04: project 4f21c650-4b2a-4f5d-b890-e2c0d5b3404e ("Personal project", concurrency 3,
  defaultTimeout 300 s — looks like the free plan). POST /v1/sessions {projectId,timeout} → connectUrl (CDP, signed,
  no API key needed to connect); GET /v1/sessions/:id/debug → debuggerFullscreenUrl (live view);
  playwright-core connectOverCDP works; POST /v1/sessions/:id {projectId,status:"REQUEST_RELEASE"} ends it.
- Namespace SSH verified with the new token (instance actions "*"): GetSSHConfig → endpoint ssh.iad2-a.namespace.so
  (port 22), username = instance id, sshPrivateKey base64. Plain `ssh -i key user@endpoint` works. Image
  macos.version=26.x: macOS 26.3.1, Xcode 26.1.1, iOS/visionOS simulator runtimes present. RUNNING in ~12 s.
- NO EAS / Expo account (founder, 2026-11-04). Dream's own iOS builds use the same path as users' iOS apps:
  `expo prebuild` → xcodebuild archive/export on a Namespace Mac with an App Store Connect API key
  (-allowProvisioningUpdates -authenticationKey*) → upload to TestFlight. Expo the open-source framework stays.
  Open: how the ASC .p8 reaches the Mac without passing through a sandbox (candidates: Worker writes it via Namespace
  CommandService; Namespace's own vault secrets).
- ASC key path (docs, not yet tested): Namespace Vault secrets (dashboard/`nsc vault add`/VaultService API) are
  injected as env vars at instance creation via `env_vars: [{name, from_secret_id}]` on ContainerRequest
  (check ApplicationRequest for macOS). Founder's ASC .p8 for Dream's own TestFlight builds → Namespace Vault; never
  passes through a sandbox. For users' ASC keys, the Worker could create per-user Vault secrets via VaultService.
- Namespace quota (2026-11-05): macOS limit on the founder's plan is 6 vCPU / 14 GB TOTAL across instances
  ("0th instance limit ... used all of 6 vCPU 14 GB RAM"), so only one 6x14 Mac at a time. 8x14 is rejected (429).
  Mac image has Homebrew, node 25, CocoaPods 1.16.2, xcbeautify, ruby 3.4, git; NO rsync (use tar over ssh), no bun.
  New workspace connections DO appear in an existing child thread on its next turn.

## Control plane research (2026-11-05, ws/control-plane; source-read and run against real binaries/APIs)
- E2B (live): a background process started over envd `process.Process/Start` (Connect+JSON) keeps running after the
  stream is dropped. `PUT /sandboxes/{id}/network` on a PAUSED sandbox → 404 (update rules only while running; the
  ProjectDO marks rules dirty and pushes them on the next resume). `GET /sandboxes/{id}` echoes the rules, values included.
- Codex 0.166.0 (codex-rs): device auth prints to stdout (no TTY needed): URL https://auth.openai.com/codex/device and
  code like `054Q-3BC5A` (15 min); exit 0 + stderr "Successfully logged in"; writes $CODEX_HOME/auth.json (dir must exist).
  Refresh: POST https://auth.openai.com/oauth/token JSON {client_id:"app_EMoamEEZ73f0CkXaXp7hrann",
  grant_type:"refresh_token", refresh_token, refresh_reason} → {id_token?, access_token?, refresh_token?}; refresh
  tokens are single-use (`refresh_token_reused`). Env CODEX_REFRESH_TOKEN_URL_OVERRIDE redirects Codex's own refreshes.
  Placeholder auth.json that never refreshes and still sends the header: access_token = JWT-shaped with exp 4102444800,
  id_token = any valid 3-part JWT carrying the REAL chatgpt_account_id/plan/email claims (no signature check),
  account_id = real id, last_refresh = any RFC 3339 time (if absent, NO Authorization header is sent). A backend 401
  → Codex refreshes via the override URL; if that fails the turn dies. Model traffic: chatgpt.com/backend-api
  (codex/responses tries a WebSocket first, then HTTPS), headers `authorization: Bearer <access>` and
  `chatgpt-account-id`. GET /backend-api/wham/accounts/check must list the account id.
- Claude Code 2.1.318: `claude setup-token` needs a PTY (no flags); headless it prints the URL at once:
  https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&…; wrapped lines are
  OSC 8 hyperlinks carrying the full URL; prompt "Paste code here if prompted >"; paste `CODE#STATE`, then CR in a write of its own (masked);
  success prints "Your OAuth token (valid for 1 year):" then the `sk-ant-oat…` token; exit 0. With
  CLAUDE_CODE_OAUTH_TOKEN set (no local validation) all bearer traffic goes to api.anthropic.com
  (`authorization: Bearer`, `anthropic-beta: …oauth-2025-04-20…`).
- Browserbase (live): projectId optional on create (inferred from key); recording on by default; connectUrl embeds a
  signing key (no API key needed to connect); GET /v1/sessions/{id}/debug → debuggerFullscreenUrl (shareable, ≤6 h);
  POST /v1/sessions/{id} {status:"REQUEST_RELEASE"} is synchronous and idempotent. rrweb recordings are GONE (410):
  MP4 via POST /v1/sessions/{id}/recording/downloads (202) then GET same path until COMPLETED → signed downloadUrl (6 h,
  no key), only after the session ended. Billing per minute, 1-minute minimum.
- Namespace (live): shape {virtualCpu:4, memoryMegabytes:7168, os:"macos", machineArch:"arm64",
  selectors:[{name:"macos.version",value:"26.x"}]}; CreateInstance is non-blocking (RUNNING in 8–18 s; poll
  DescribeInstance); GetSSHConfig → {sshPrivateKey (b64), username (= instance id), endpoint "ssh.<site>.namespace.so",
  sshHostKeys[b64]}, no expiry, same key per instance; ExtendInstance {instanceId, ensureMinimum:"1800s"};
  DestroyInstance idempotent. No idle auto-stop: only `deadline` (Developer plan max 3 h). macOS allowed on every plan
  (Developer: 12 vCPU / 28 GB concurrent).
- Cloudflare deploy (2026-11-05, control plane): the API Worker `dream-api` is live at https://dream.omer.build
  (custom domain) with zone route `*.omer.build/*` and a proxied `*.omer.build` AAAA 100:: record for the gateway.
  Alchemy's state bootstrap needs a workers.dev subdomain (created: omer-build.workers.dev) and its Cloudflare state
  store needs Secrets Store access, which the cloudflare-api token lacks (also lacks KV and Workers Observability);
  state is local with `--adopt` until then. Secrets set outside alchemy (API or dashboard) survive `alchemy deploy`
  (verified with a dummy secret). `POST /accounts/:id/workers/scripts/dream-api/tails` works for live logs.
  A DO stub's `fetch` turns `https://project/internal/rpc` into `https://localhost/internal/rpc/` (trailing slash), and
  a deployed DO can keep running its previous code for a few minutes after a deploy.
- Deploy hazard found and fixed (2026-11-05): alchemy state is local, and its default D1 name has a random suffix,
  so a deploy from another machine with `--adopt` created a NEW empty D1 and rebound the Worker to it (invites,
  connections, secrets "vanished"). Fixed by pinning `name` on the D1 database ("Dream-Database-prod-kccyzam25lk62vk7",
  the original) and the R2 bucket ("dream-media") in apps/api/src/Resources.ts; redeployed, Worker is bound to the
  original DB again, stray DB deleted. Any machine can now deploy safely with `bun run infra:deploy`.
- E2B runtime cap handled (fix/sandbox-continuity, merged): keepalive every 5 min during a turn; resumes a sandbox
  paused mid-turn; proactively pause+resumes before the cap. Cap = E2B_SANDBOX_MAX_RUN (default "1 hour" for Hobby;
  set "24 hours" on Pro). E2B: setTimeout beyond the cap is silently clamped; setTimeout on a paused sandbox → 404;
  resume resets the sandbox start time.
- FIRST REAL END-TO-END RUN (2026-11-05 03:17 UTC): founder's Claude token connected via the one-time link
  (feat/connect-link). CreateProject → ProjectDO created the E2B sandbox from dream-sandbox, wrote the env file,
  dreamd started in ~1 s, the turn ran ~45 s on Claude Code (default model) with the real token injected by E2B
  egress (sandbox env holds only Dream tokens). Agent built a to-do app, `dream publish` → https://simple-one-page-
  bfqbqj53.omer.build served through the gateway, `dream status` set title/kind/phase/headline, `dream message`
  landed in Chat. The app itself had a bug (server returns a JSON-serialized Buffer); the agent tested via API only
  and said so. Harness logs "credential brokering does not work, falling back to credential forwarding" with the
  local sandbox provider — benign here because it forwards the placeholder.

## Sandbox refresh (2026-11-05, feat/sandbox-refresh; on real E2B with throwaway templates `dream-sandbox-refresh*`)
- E2B template tags: a build can carry several tags (`Template.build(..., { tags })`, `Template.assignTags("name:tag",
  "default")`), `GET /templates/{id}/tags` lists `{buildID, tag}`, `Sandbox.create("name:tag")` picks a build, and
  `Sandbox.create("name")` gets the build tagged `default`. `GET /templates/aliases/{alias}` resolves an alias to its
  id (`GET /templates/{alias}` is a 404). Sandbox info doesn't say which build a sandbox came from.
- Sandbox to sandbox: another sandbox's envd `/files` download works from inside a sandbox with only its
  `x-access-token` (no traffic token): an ~800 MB tar of /opt/dream (115 MB) and ~/.ai-sdk-harness/.harness-bootstrap
  (705–817 MB) moved at ~114 MB/s. gzip of the same took 61 s, so it goes uncompressed.
- A refresh (donor create, tar, download, check, swap, restart, wait for the new release) takes ~45–55 s. A broken
  new dreamd is rolled back after the 90 s wait (2 m 24 s in all), back on the old release with its servers up.
  When the build's release tag matches what dreamd reports, the check takes ~1 s and no donor is started.
- Survives a refresh: the project's files (same sha256), ~/.dream (inbox, session.json), ~/.claude and ~/.codex,
  and servers the agent started detached (`nohup … &`, `setsid … &`: Claude Code's Bash tool gives each command
  its own process group, so dreamd's group kill of the bridge doesn't reach them). The Claude Code session resumed
  across 2.1.290 → 2.1.318 with the same session id and full history.
- Claude Code's `run_in_background` tasks died when the turn ended (the bridge disposed of the CLI at the first
  `result`), with or without a refresh. Turns now wait for them (Background work in turns, below); a server is
  still started detached, since it shouldn't hold a turn.
- Claude Code honors `env.ANTHROPIC_BASE_URL` in ~/.claude/settings.json (dreamd keeps other settings), so a fake
  Messages API can run real Claude Code turns (packages/dreamd/scripts/fake-anthropic.ts).
- The newest adapters (@ai-sdk/harness 1.0.174, harness-claude-code 1.0.178, harness-codex 1.0.176) still pin
  Claude Code 2.1.290 (agent SDK 0.3.290) and Codex 0.165.0; npm had 2.1.318 / 0.3.318 and Codex 0.166.0. The bridge
  runs the agent SDK's bundled binary (`@anthropic-ai/claude-agent-sdk-linux-x64`); the SDK's `claudeCodeVersion`
  says which Claude Code it is. Dream pins 2.1.318 and it runs turns with the 1.0.178 bridge.
- Codex 0.166.0 breaks harness-codex 1.0.176: every turn fails with "This chat uses agent_bridge_openai, but your
  current provider is openai" (the bridge sets `model_provider` per thread; 0.166 checks it against the global one).
  Codex stays on 0.165.0. The harness check in `template:build` catches this kind of break.
- Sandbox resources, measured 2026-11-05 in a fresh dream-sandbox (template resources cpuCount 4, memoryMB 8192):
  `nproc` 4; 7956 MB total, ~457 MB used at idle; no swap; no cgroup v2 memory limit visible; / is 14 GB with 11 GB
  free; vm.overcommit_memory 0. Headless Chromium (Playwright 1.64.1) with a ~2,000-element page plus a light JS
  timer: "used" grew ~190 MB for 1 browser, ~130 MB each for 4, ~120 MB each for 8 (8 ≈ 1 GB; summed RSS overcounts
  shared pages); load average stayed ~0.1. A process allocating until failure was OOM-killed at ~7.4 GB RSS; the
  kernel picked the largest process (supervisor, dreamd and user processes all have oom_score_adj 100), and dreamd
  survived. So the risk is total memory across builds, tests, dev servers and browsers, not browsers alone.
- Browserbase: the account moved to a paid plan on 2026-11-05; `dream browser` start/stop verified from a sandbox.
- Namespace macOS 27 image (2026-11-05): selector `macos.version=27.x` gives macOS 27.2 with /Applications/Xcode_26.6,
  Xcode_27 (27.0, the xcode-select default), Xcode_27.1 and Xcode_27.2; iOS 26.5 and 27.x simulator runtimes; no bun.
  Dream's `build-ios.sh` picks Xcode 26.6 and, from a fresh checkout, builds for the Simulator (Release, ~7 min) and
  archives for devices unsigned (~4 min) with no patches. The `26.x` image stops at Xcode 26.3. Outerloop's own
  simulator (`ol simulator`) has only Expo Go and no app install, so Dream's screens are checked on the Namespace Mac
  (simctl, `axe` from Homebrew for taps and typing; type in short chunks, fast input drops characters).

## Model families (2026-11-12, model-families; Claude Code 2.1.322 / agent SDK 0.3.322, Codex 0.167.1)
A project's model choice is a family (`AgentModels`), and each turn runs on the family's newest model in the
installed CLI (`packages/dreamd/src/harness/Models.ts`). Checked against the CLIs themselves (`bun run harness:update`
reads both lists from the pinned binaries, and `packages/dreamd/test/models.test.ts` runs on them when
`DREAM_HARNESS_BINS` is set), against fake Messages/Responses servers, and in a test template's harness check. No
real subscription was used.
- Claude Code 2.1.322 resolves `fable` to claude-fable-5-2 (2.1.318: claude-fable-5-1); `opus`, `sonnet` and `haiku`
  stay claude-opus-5-5, claude-sonnet-5-5 and claude-haiku-5-5. Seen in the requests (`claude -p --model fable` against
  a fake Messages API sends `model: "claude-fable-5-2"`) and in the CLI's own model list.
- Claude Code's model list comes from its `initialize` control request, answered before any model call and with no
  login: `claude --input-format stream-json --output-format stream-json --verbose` with
  `{"type":"control_request","request_id":…,"request":{"subtype":"initialize"}}` on stdin answers a
  `control_response` whose `models` are `{value, resolvedModel, displayName, description, supportedEffortLevels, …}`
  (value `default` is the account's default, not a family), then exits at EOF. About 0.8 s. dreamd runs it with its
  own `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` and a dead `ANTHROPIC_BASE_URL`, so nothing of the
  agent's is read and nothing goes out. The Agent SDK's `query().initializationResult()` returns the same.
- Haiku orchestrates: its `supportedEffortLevels` are low, medium, high, xhigh, max (the same as Fable, Opus and
  Sonnet), and the CLI sends each as `output_config.effort` with adaptive thinking. The CLI gates effort per model,
  so this is a real capability: for claude-haiku-4-5 it sends no effort at all, and for claude-opus-4-5 it clamps
  xhigh and max to high. The Agent tool is in every model's tool list (12 tools in `-p` mode for each).
- Codex 0.167.1's and 0.167.2's bundled catalogs (`codex debug models --bundled`, about 20 ms, 745 KB of JSON) list
  the same models as 0.165.0's. Newest listed slug with `multi_agent_version` v2 per family: astra gpt-6-astra, sol gpt-6.1-sol,
  terra gpt-6.1-terra, luna gpt-6-luna. gpt-5.6-luna has only v1; gpt-5.5 has none. All four take low…max (all but
  Luna also take ultra, which Dream doesn't offer). gpt-6.1-terra: "GPT-6.1 Terra Codex model", context window 500k,
  priority 7; gpt-5.6-terra is "Older balanced model for straightforward work". So Terra orchestrates and goes in the
  picker, between Sol and Luna.
- harness-codex 1.0.183 (on @ai-sdk/harness 1.0.181, `ai` 7.0.170, provider-utils 5.0.79) pins Codex 0.167.0 and
  passes `model_provider`/`model_providers` as CLI overrides (`-c`) instead of per-thread config, which is what
  0.166.0 rejected ("This chat uses agent_bridge_openai, but your current provider is openai"). So Codex moved with
  that adapter, to 0.167.1: pnpm 12 (the template's) refuses anything published less than a day ago
  (`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`; 0.167.2 was 21 hours old), and `harness:update` now pins nothing newer. harness-claude-code 1.0.185 pins Claude Code 2.1.319. All of Dream's bridge patches apply
  to both new adapters unchanged. pnpm 12 refuses `@anthropic-ai/claude-code`'s install script unless the adapter's
  `pnpm-workspace.yaml` (`allowBuilds`) sits beside the manifest.
- Dream's families rank 1:1 across plans for `equivalentModel`: fable/astra, opus/sol, sonnet/terra, haiku/luna.
- A Codex slug saved before families (`gpt-6-luna`, the founder's Arabic project) reads as its family; a Claude id
  (`claude-haiku-4-5-20251001`) doesn't, since Claude Code itself distinguishes an alias (follows the family) from an
  id (pins a model), and Dream only ever stored aliases.

## Agent fleet (2026-11-05, feat/agent-fleet; Claude Code 2.1.318 / agent SDK 0.3.318, Codex 0.165.0)
Checked against the CLIs' own requests (fake Messages/Responses servers that log them), through the adapters in a
test template (`dream-sandbox-fleet`, whose `harness-check` now asserts all of this), and on the founder's Claude
subscription with real models. No ChatGPT account is connected, so nothing on Codex ran against a real model.
- Top level, as dreamd sets it (`packages/dreamd/src/harness/Fleet.ts`): `HarnessAgent({ model })` plus
  `createClaudeCode({ effort })` / `createCodex({ reasoningEffort })`. Both adapters take low|medium|high|xhigh|max.
  - Claude Code: model `opus`, effort `high`. Aliases in 2.1.318: `opus` → claude-opus-5-5, `fable` →
    claude-fable-5-1 (claude-fable-5-2 in 2.1.322; see Model families), `sonnet` → claude-sonnet-5-5, `haiku` →
    claude-haiku-5-5; all four ran on the founder's
    subscription (Opus 5.5 reports a 1M context window). An alias moves when the CLI does, so no model pin to bump.
    Without a model or effort the CLI defaults to claude-sonnet-5-5 at effort medium. The requests carry
    `output_config.effort` and `thinking: {type: "adaptive"}`. Fable 5.1 is a tier above Opus (newest model in the
    CLI); the founder's rule says Opus.
  - Codex: model `gpt-6.1-sol`, effort `high`. There is no alias that tracks a model family, so it is a pin.
    Codex 0.165.0's bundled catalog (`codex debug models --bundled`; the live one comes from
    chatgpt.com/backend-api/codex/models): gpt-6.1-sol "Latest workhorse model for coding and everyday work"
    (priority 1, Codex's own default; default effort low), gpt-6-astra "Frontier intelligence for the most demanding
    work" (priority 2), gpt-6.1-terra, gpt-6-sol "Previous generation workhorse", gpt-6-luna "Fast and affordable",
    gpt-5.6-sol/terra/luna (older), gpt-5.5 "Legacy coding model", plus hidden cyber and auto-review models. So
    "the latest Sol" is gpt-6.1-sol, but the frontier flagship is gpt-6-astra.
  - Before this branch Codex ran harness-codex's hard-coded default, gpt-5.5, because "GPT-5.6 models use Responses
    Lite, which does not expose their code-mode tools ... through the custom model provider"
    (github.com/openai/codex/issues/31894, open). Newer models (`use_responses_lite`, `tool_mode: code_mode_only`)
    get their tools in an `additional_tools` input item, not top-level `tools`; Codex's built-in `openai` provider
    sends the same shape as the bridge's custom provider. Whether the real ChatGPT backend exposes them to
    gpt-6.1-sol through Dream's route is UNVERIFIED (no ChatGPT account); check one real Codex turn that runs a
    command before deploying.
- Operator overrides (Worker secrets → dreamd env): `DREAM_AGENT_MODEL` (Claude Code projects) and
  `DREAM_CODEX_AGENT_MODEL` (Codex projects) → `DREAM_MODEL`; `DREAM_AGENT_EFFORT` (both) → `DREAM_EFFORT`.
  Unset = the fleet. A set `DREAM_AGENT_MODEL` keeps overriding Opus after a deploy until it is deleted.
- Claude Code subagents: the `Agent` tool. Per call: `model` ∈ {"sonnet","opus","haiku","fable"} (aliases only, no
  ids), `effort` ∈ {"low","medium","high","xhigh","max"}, plus `description` and `prompt` (required),
  `subagent_type`, `run_in_background` (boolean), `isolation` ("worktree"|"remote"). Per-call values beat a
  definition's frontmatter. Omitted, the subagent inherits the parent's model and effort (opus/high). Verified:
  `{model:"haiku", effort:"low"}` → the subagent's requests are claude-haiku-5-5 at effort low (also on the real
  subscription: Opus 5.5 called Agent with haiku/low and Haiku 5.5 answered). The schema's own text tells the model
  to set `effort` "ONLY when the user, or instructions such as CLAUDE.md or a skill, explicitly ask", so Dream's
  prompt has to say explicitly that choosing effort per subagent is expected. Subagents get the Agent tool too.
  - Definitions in `~/.claude/agents/<name>.md` (frontmatter `name`, `description`, `model` alias or id,
    `effort` named level or integer, `tools`, …) load in the harness and are picked with `subagent_type`; built-in
    types are claude, Explore, general-purpose, Plan, statusline-setup. Not needed for model/effort choice, so dreamd
    writes none. (The SDK's `agents` option isn't passed through by harness-claude-code.)
  - `run_in_background` defaults to true. Before Dream's bridge patch, a background subagent still running when the
    turn's last reply was sent was killed with the CLI (a 40 s subagent never finished, the turn ended after 3 s);
    with `run_in_background: false` the turn waited 42 s for it. Turns now wait (below).
  - `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` (2.1.318, checked against a fake Messages API) takes
    `run_in_background` out of both the `Agent` and `Bash` schemas and the Agent description stops saying subagents
    run in the background; a call that still passes `run_in_background: true` runs in the foreground
    (`task_started` with `is_backgrounded: false`) and the turn waits for the report. dreamd set it as an interim
    guard on 2026-11-07 until turns waited. Note that an outer Claude Code session (an operator's) sets it in its own
    environment, so a local check of background work needs a clean environment (`env -i`).
  - Side requests (no tools) also go to the top-level model, at effort medium.
- Codex subagents: the `collaboration` namespace (multi-agent v2): `spawn_agent`, `wait_agent`, `send_message`,
  `followup_task`, `interrupt_agent`, `list_agents`. `spawn_agent` params: `task_name` (required; lowercase,
  digits, underscores), `message` (required), `model` (optional catalog slug), `reasoning_effort` (optional;
  omitted inherits the parent's), `fork_turns` ("all" default | "none"). Its description lists the models it
  accepts with their efforts: gpt-6.1-sol, gpt-6-astra, gpt-6-sol and gpt-5.6-sol take low|medium|high|xhigh|max|
  ultra; gpt-6-luna low…max. "ultra" = "Maximum reasoning with automatic task delegation". Codex validates:
  "Reasoning effort `ultra` is not supported for model `gpt-6-luna`. Supported reasoning efforts: …", "Unknown model
  `gpt-9` for spawn_agent. Available models: …". Verified: model gpt-6-luna + effort low → the child's requests are
  gpt-6-luna at low. Spawning is asynchronous; the parent collects results with `wait_agent` (timeout_ms 10 s–1 h,
  default 30 s). A child outlives the parent's turn (checked 2026-11-07, below).
  - Only models whose catalog entry has multi-agent v2 get these tools; gpt-5.5 gets none. A thread keeps the tool
    set it started with: a thread begun on gpt-5.5 and switched to gpt-6.1-sol has no `collaboration` tools
    ("unsupported call"). Production has no Codex projects (2026-11-05), so nothing needs migrating.
  - Codex v2 has no predefined roles in `spawn_agent` (no `agent_type`), so per-call `model` + `reasoning_effort`
    is the only way to choose.
- Namespace vault → macOS (2026-11-05): `CreateInstance.applications[].envVars[{name, fromSecretId}]`
  (ApplicationRequest) is how a Mac receives a vault secret; `containers` (ContainerRequest) are Linux-only. A macOS
  application needs an `imageRef` ("no support disk selectors specified" without one). A Docker Hub multi-arch
  image (busybox) left the Mac PENDING; a one-layer darwin/arm64 OCI image (ttl.sh, then nscr.io), pinned by
  digest, worked (RUNNING in ~15 s). The app runs as `su -l runner -c 'VAR=value … cmd'` with HOME=/Users/runner, so the value is
  in that root process's argv and in /var/log/so.namespace.vmguest.log (0644) on the Mac for its lifetime. When the
  application exits, the Mac is DESTROYED, so it has to keep running (`exec sleep`). A multi-line PEM value arrived
  byte-exact. An unknown `fromSecretId` gives no error: the Mac stays PENDING. VaultService is at
  global.namespaceapis.com and also answers on us.compute.namespaceapis.com, where the namespace-compute token gets
  permission_denied (it can't list, read or create vault objects). Every SSH command run on the Mac is logged in
  that vmguest.log. `apps/mobile/scripts/testflight-namespace.ts` builds on this.
- Namespace Mac logging (2026-11-05): `/opt/namespace/vector` (config /etc/vector/vector.json) ships
  /var/log/so.namespace.vmguest.log, /var/log/namespace/applications/*.log (application stdout),
  /var/log/programs/*.log and DNS queries to the host (10.0.0.1:9000), i.e. into Namespace's instance logs; host
  metrics carry no process list, so command lines aren't shipped. The vmguest log has the application's env (plain
  `value`s in clear) and every SSH command, so never put a secret on an SSH command line. The namespace-compute
  token gets permission_denied on ObservabilityService (FetchInstanceLogs, StreamInstanceLogs). The Mac's workload
  token (/var/run/nsc/token.json, 0644; `NSC_TOKEN_FILE=… /opt/nsc/bin/nsc`) can push to the workspace registry
  nscr.io/lso1fm36nm1rq (`nsc docker login`; default expiry Never) but lacks vault/object:list and
  vault/object:describe (so `nsc vault export` can't resolve secrets there). Dream's key-application image:
  nscr.io/lso1fm36nm1rq/dream-asc-key-app@sha256:0c318ab18dda8ab8adc9f6f743c4bf3143ae540ca40a1a06b820a2cc523c86e4,
  pulled fine by CreateInstance with the namespace-compute token.
- Namespace vault values are NOT masked (2026-11-05, dummy secret sec_kb618s8tsg): a `fromSecretId` value arrives
  byte-exact but is in clear in /var/log/so.namespace.vmguest.log (shipped to Namespace's instance logs), in
  /Volumes/guestdata/guestdata.json and in the `su` command line. So the vault path is not used for the ASC key, and
  the nscr.io key-application image above is unused.
- Namespace workload identity (2026-11-05): on a Mac, `NSC_TOKEN_FILE=/var/run/nsc/token.json /opt/nsc/bin/nsc auth
  issue-id-token --audience <aud> --duration 5m -o json` → `{id_token}`, an RS256 JWT (kid in the JWKS) with iss
  https://federation.namespaceapis.com, sub `<tenant_id>/<instance_id>`, aud [<aud>], tenant_id, instance_id,
  iat/nbf/exp, jti; the duration is honored (30m → 1860 s). Discovery: /.well-known/openid-configuration, JWKS at
  /.well-known/jwks.json (one RSA and one EC P-256 key). The workload token itself (`nscw_…`, not a JWT) is
  world-readable on the Mac and carries `instance/*: *`, registry, builder and `federation/*: issue_token`
  permissions: any Mac of the tenant can mint ID tokens for any audience and reach (SSH into) the tenant's other
  instances. Dream's TestFlight key release (apps/api/src/http/Testflight.ts) therefore also requires an operator
  grant per instance id and that the build Mac is the tenant's only instance. Verified end to end against a real
  Mac with the release logic running locally (not deployed): released once to a granted Mac (dummy key arrived
  byte-exact, 0600), 403 without a grant and on replay, the key absent from the guest log, app logs and process
  list. ListInstances returns `instances` as bare InstanceMetadata (with `paginationCursor`).

## Codex context window (2026-11-05, feat/agent-fleet-context; Codex 0.165.0)
- Set through the adapter as `createCodex({ codexConfig: { model_context_window } })` (config.toml keys:
  `model_context_window`, `model_auto_compact_token_limit`, `model_auto_compact_token_limit_scope`,
  `model_post_turn_compact_threshold_percent`). dreamd sets `model_context_window = 1000000` (Fleet.ts).
- The bundled catalog gives gpt-6.1-sol `context_window` 272,000 and `max_context_window` 872,000 (so does every
  gpt-6.x/5.6 model; gpt-5.5 is 272,000/272,000). 1M isn't available: Codex clamps the setting to the model's
  max and uses 95% of it. Rollouts record `model_context_window`: 258,400 by default, 828,400 with 872,000 or
  1,000,000. The live catalog (chatgpt.com) may differ; 1M is taken up to whatever it allows.
- Not in the request: the window is client-side (compaction and context accounting). The auto-compact limit
  follows it: with a fake reporting 400k tokens used, the next turn compacted at the default and didn't at 872k.
- Subagents inherit the config: a gpt-6-luna child spawned by gpt-6.1-sol ran at 828,400 too. No separate limit
  needed; a model with a smaller max is clamped to its own. The harness check reports the windows the rollouts
  used and fails if any is the 272k default.
- TestFlight signing on a Namespace Mac (2026-11-05): automatic signing fails there for two reasons. An SSH session
  searches only the common and system keychain lists (`security list-keychains` shows System; the user domain's
  list, login keychain included, is ignored), so Xcode can't install or find certificates ("Write permissions
  error", -61); and the team has 0 devices, so the iOS App Development profiles automatic archiving wants can't
  exist. Cloud-managed distribution certificates need an Admin API key (App Manager gets "Cloud signing permission
  error"). The App Manager key can use the provisioning API: it created an Apple Distribution certificate
  (POST /v1/certificates, DISTRIBUTION, from a CSR made with /usr/bin/openssl), registered build.omer.dream.widget,
  and created IOS_APP_STORE profiles (no devices). Manual signing works from a temporary keychain added to the
  common domain's search list with `sudo security list-keychains -d common -s …` (each SSH connection is its own
  security session, so the build re-unlocks it). Revoking a distribution certificate leaves App Store apps alone,
  but forum reports say TestFlight builds signed with it can stop installing, so Dream keeps one certificate
  (private key sealed in D1 `testflight_identity`) and reuses it. `xcodeproj` (1.28) is usable through CocoaPods'
  gems (`GEM_HOME=/opt/homebrew/Cellar/cocoapods/<v>/libexec`).

## Claude usage windows (2026-11-07, fix/usage-attribution; Claude Code 2.1.318)
- `rate_limit_event.rate_limit_info.unifiedWindows` has a window only when the API response carried its
  utilization header (`anthropic-ratelimit-unified-5h-utilization`, `…-7d-utilization`). Checked with
  `fake-anthropic.ts` serving the unified headers: both headers → `five_hour` and `seven_day`; no 5h header →
  `seven_day` alone. Claude Code's built-in header mock sends no per-window utilization in its "normal" scenario.
- Every reading from the founder's Max plan (the `claude-rate-limit-event.json` fixture at 4%, D1's snapshot at 36%,
  and all eight `turn_usage` rows of 2026-11-06) had the weekly window alone, named as `rateLimitType: seven_day`.
  So the five-hour window is missing because the API doesn't report it, not because dreamd drops it. Dream has no
  other source: `/api/oauth/usage`, which Claude Code's `/usage` reads, needs the profile scope, and Dream's
  `claude setup-token` credential is inference-only (unchecked against the real API, by design: no founder tokens).
- Within a turn the first event comes with the first model response of a new CLI process; dreamd now reports it at
  once, and the Worker uses it as the turn's "before" when the stored reading is over ten minutes older than the
  turn (`freshBefore`).

## Claude's week as Dream reads it vs Claude's app (2026-12-20, usage-truth; Claude Code 2.1.322)
- Claude Code 2.1.322 (read from the npm binary): `unifiedWindows` has `five_hour`, `seven_day` and
  `seven_day_overage_included` (the per-model Fable bucket), from the `anthropic-ratelimit-unified-{5h,7d,7d_oi}-*`
  headers. The top-level `rateLimitType` is the representative claim and can be `seven_day_opus`, `seven_day_sonnet`,
  `seven_day_overage_included` or `overage`; the top-level `utilization` is set only near a limit. dreamd used to read
  any `seven_day*` top-level figure as the plan's week; now only `seven_day` (and `five_hour`) count. The usage
  endpoint also knows `seven_day_oauth_apps`, `seven_day_cowork` and `seven_day_omelette`; the headers carry none.
  `claude setup-token` sessions are `user:inference` only (the binary says so), so `/api/oauth/usage` stays closed.
- D1, read-only: the founder's one Claude connection (since 2026-11-05) has had a `seven_day` window resetting
  Wednesdays 14:00 UTC in every reading since 2026-11-04. In November it rose between Dream's turns (36% → 44%
  overnight), so it counted their use elsewhere. From 2026-12-04 it read 0–2% and moved only during Dream's turns
  ($14.62 of turns → 0% → 1% in the week to 2026-12-23), while Claude's app showed the same person "All models 20%,
  resets Tue 3:00 AM" (Tuesdays 11:00 UTC) on 2026-12-19. So the 7d header Dream's token gets is no longer the
  meter Claude's app shows. Which meter it is (another account or organization the token was made under, or a
  bucket of its own for setup-token traffic) needs the founder's token to tell, and is unchecked.
- No five-hour window has ever come with a reading (all 70 `turn_usage` rows), though the app shows a session limit.

## Scheduled tasks in a session of their own (2026-11-07, feat/fresh-session-tasks; Claude Code 2.1.318, Codex 0.165.0)
- `dream wake --task` runs through `@ai-sdk/harness`'s `HarnessAgent` like the agent's session, with its own
  adapter instance (the effort is per adapter), `model`, `instructions: taskPrompt` and the skills (one `dream` skill then; since 2026-11-08 Dream's eight), a new
  `sessionId` and a new local sandbox session in the project directory; `session.destroy()` after the run. Both
  harnesses work: `scripts/task-check.ts` on a test template (`dream-sandbox-tasks`), against `fake-anthropic.ts`
  and `fake-responses.ts`, saw the task's requests on claude-sonnet-5-5/medium and gpt-6-luna/low carrying the
  task prompt and never the agent's, `ReportTask` with tokens (Claude Code also with `costUsd`), no turn of the
  agent's, and on Claude Code the task's own `dream wake` reaching the Worker as `WakeNow`.
- Codex tasks report no usage readings (`before`/`after`): dreamd reads Codex's rate limits from the rollout of the
  agent's thread, and doesn't look for the task's. The Worker then uses the latest stored reading as `after`.
- Claude Code's `rate_limit_event` can name no window (status only); dreamd ignores those as readings.

## New guidance in a running session (2026-11-07, fix/prompt-refresh; Claude Code 2.1.318 / agent SDK 0.3.318, Codex 0.165.0)
- Claude Code records a conversation's system prompt on its first request (a `prompt_snapshot` attachment in the
  transcript, with the tools) and sends that record on every later request and `--resume`, ignoring a different
  `--append-system-prompt` or SDK `systemPrompt.append` passed by a later launch, until the conversation compacts
  (the SDK's `systemPrompt.snapshot`, default on; documented in `sdk.d.ts`: "a different `append` … passed on a
  later launch of the same session is ignored until compaction or a new session"). `snapshot: false` renders the
  prompt fresh on every request, history kept; going back to `snapshot` on (or omitted) sends the old record
  again, because the record is the last `prompt_snapshot` in the transcript. Seen against `fake-anthropic.ts`
  with the CLI, the SDK and Dream's adapter. There's no env var to turn it off; `set_model`'s `system_prompt`
  also waits for compaction under snapshots.
- So every prompt change before this branch reached only new Claude Code sessions: a project's session (weeks
  long) kept the prompt of its first turn. `@ai-sdk/harness-claude-code` 1.0.178 passes
  `{ type: "preset", preset: "claude_code", append, excludeDynamicSections }` and has no setting for `snapshot`, so
  Dream patches its bridge to add `snapshot: false` (`bridgePatches` in `src/harness/Bridges.ts`; a test fails if
  the patch stops applying). With it the rendered prompt is byte-identical across launches while the text is the
  same (the same hash as the old record), so the cache prefix only moves when the text does.
- Skills on Claude Code refresh: the adapter rewrites `~/.claude/skills/<name>/SKILL.md` on each session start,
  Claude Code announces a changed description in its next skill listing, and loading the skill gives the new
  body. Bodies loaded earlier stay in the conversation as they were.
- A Codex thread keeps its developer instructions: `codex exec resume` with a new `developer_instructions`, and
  app-server `thread/resume` with a new `developerInstructions` or `config.developer_instructions`, all go on
  sending the thread's first developer message. After `thread/compact/start` the rebuilt context carries the
  resume's new `developerInstructions` (and user messages survive). `@ai-sdk/harness-codex` 1.0.176 has no
  manual compaction.
- `@ai-sdk/harness-codex` fingerprints `instructions` + tools (kept in the resume state as
  `turnConfigurationFingerprint`) and checks whether `writeSkills` changed anything; if either changed it sends
  `restartThread`, and the bridge starts a new thread. So on Codex every prompt or skill change before this
  branch gave the agent the new guidance and a new, empty conversation, without a word about the old one.
- What dreamd does now (`src/harness/Session.ts`): `session.json` keeps hashes of the prompt and the skill the
  session runs on. On a change, Claude Code's session goes on and its next turn opens with a note saying what
  changed (reload the skill); Codex gets a new thread from dreamd, opening with a handoff: the old thread's
  rollout path and its last 12 messages (2,000 characters each, 12,000 in all), no model call. A session saved
  before (no hashes) counts as changed. Checked by `scripts/prompt-refresh-check.ts` (both harnesses, one process
  per turn, fakes) and on E2B with a throwaway `dream-sandbox-promptcheck`: projects started on main's build
  (release e9d655321f17c1e6), refreshed to this branch's with marked prompt and skill; the next request carried
  the new prompt on both, Claude Code in the same conversation with the note, Codex in a new thread with the
  handoff; both still recalled the first turn's `REMEMBER` word.

## Background work in turns (2026-11-07, fix/background-work-turns; Claude Code 2.1.318, Codex 0.165.0)
Checked locally through dreamd's real harness (`Harness.layer`, the pinned CLIs, fake-anthropic.ts and
fake-responses.ts, in a clean environment), then in E2B (`packages/sandbox-template/scripts/background-check.ts`).
- Claude Code in streaming-input mode keeps its session open after a `result`: when a background subagent or command
  finishes it emits `task_updated`, `task_notification`, `background_tasks_changed` (the live set, a level signal;
  `ambient` tasks are watchers, not work), then starts a model turn of its own for the notification (`system`/`init`,
  the reply, another `result`, with `origin.kind: "task-notification"`). With
  `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` it also sends `session_state_changed`: a background *agent* keeps it
  `running` until its follow-up turn is done ("the bg-agent do-while"), but a background *command* leaves it `idle`
  right after the `result`, so `idle` alone doesn't say background work is done. With the input closed, the CLI
  holds its results back and waits for running agents itself (`claude -p` behavior).
- The adapter's bridge ended the turn at the first `result` answering the prompt and disposed of the query, which
  stopped the CLI. Dream's patch (`Bridges.ts`, `bridges/claude-code/background.mjs`) holds the turn while the
  non-ambient live set isn't empty and ends it at a `result` or `idle` with nothing live; a 5 s grace covers the
  moment between the set emptying and the follow-up turn starting. Measured: a 15 s background subagent held the
  turn from the model's reply (21.9 s) to its follow-up's end (37.3 s); a steered message mid-hold got its own model
  turn and the hold went on.
- A failed background command reports `task_updated` `{status: "failed"}` without `error`; the adapter would end the
  turn on a failure that carries an `error` string, so the patch drops it for background tasks.
- Claude Code's main transcript records each launch's result as `toolUseResult`: an async agent
  `{status: "async_launched", agentId, description}`, a background command `{backgroundTaskId}`, a Monitor
  `{taskId, timeoutMs}` (Monitor deadlines are capped at 30 min unless persistent), and each completion as a user
  entry with `origin.kind: "task-notification"` and `<task-id>…</task-id>`. That's how dreamd finds what an earlier
  turn left running (`Background.strandedInTranscript`).
- Codex: a `spawn_agent` child keeps running in the app-server after the root's turn completes. Codex never starts a
  root turn for it, also with `features.multi_agent_v2.wait_agent_enabled = false`. The app-server reports children
  on the root's thread as `subAgentActivity` items (`kind: "started"`, then `"completed"`, with `agentThreadId` and
  `agentPath`), even while the root is idle; the child's own thread has its `turn/started`, `turn/completed` and
  `agentMessage` items. Its final answer (`agent_message`, "Message Type: FINAL_ANSWER … Sender: /root/<name>") is
  delivered into the root's input by `wait_agent`, or at the start of a later root turn, not the one that starts
  right after the child completes (not even 1.5 s later). Dream's patch hands the answers over in the follow-up root
  turn's input itself, so the model may see an answer twice.

## E2B egress and TLS in apps (2026-11-08, egress-ca-fix)
- E2B's egress re-signs HTTPS to every host that has a network rule (a model host, a connected service) with its own
  CA, which is in the system bundle (`/etc/ssl/certs/ca-certificates.crt`): curl and Python's urllib accept it. Node
  (and Bun, Python's `requests`/`httpx` with certifi) bring their own roots and refuse it: in a dream-sandbox with a
  rule on httpbin.org, `node -e "fetch('https://httpbin.org/headers')"` failed with `UNABLE_TO_VERIFY_LEAF_SIGNATURE`,
  and passed with the injected header once `NODE_EXTRA_CA_CERTS` pointed at the system bundle. So every Node app
  calling a connected service through its egress rule failed before this. dreamd now sets `NODE_EXTRA_CA_CERTS`,
  `SSL_CERT_FILE` and `REQUESTS_CA_BUNDLE` to the system bundle for everything it starts (`agentEnv`), keeping a value
  already set. Processes started before the new dreamd (servers left running) keep their old environment until
  restarted.

## Carrying a conversation to the other harness (2026-11-10, plan-switch; Claude Code 2.1.318, Codex 0.165.0)
- Neither harness can resume the other's conversation: each keeps its own transcript format and session ids
  (`~/.claude/projects/<cwd>/<session>.jsonl`, `~/.codex/sessions/…/rollout-…-<thread>.jsonl`), and Dream's
  `SavedSession` is per harness. So a move to another plan always starts a new conversation.
- Claude Code's compaction (auto, or `/compact`) writes a `compact_boundary` system line and then a user message
  with `isCompactSummary: true` whose text is the summary in plain text ("This session is being continued from a
  previous conversation that ran out of context. The summary below covers the earlier portion…"; the summarizing
  prompt asks for the requests, decisions, files, errors, pending tasks and current work). Read from the 2.1.318
  binary. A forced compaction rewrites the session the agent goes on in, so it can't be run "just in case" a move
  happens: a move that fails would leave the agent on a summary of its own conversation.
- Codex 0.165.0 compacts remotely for OpenAI providers (`compact_remote_v…`, `RemoteCompactionV…` in the binary):
  the replacement history is `compaction` items with `encrypted_content`, which only OpenAI can read. A local
  compaction writes a `compacted` rollout line whose `payload.message` is the summary; dreamd uses it when it's there
  and non-empty. `@ai-sdk/harness-codex` 1.0.176 has no manual compaction (see "New guidance in a running session").
- So the outgoing agent writes the handoff itself, in a turn (`PlanSwitching`): about the cost of a compaction (one
  pass over the session plus what it writes), but harness-neutral (a markdown file in `~/.dream/handoffs/`),
  Dream-shaped (the person, Chat, what's in flight, the decisions), and it leaves the old session as it was. When
  the old plan can't run a turn (at a limit, disconnected), the move goes without it, and the model-free part
  (dreamd's `Session.planHandoff`: the old log's path, a plaintext compaction summary when there is one, the last
  exchanges; the ProjectDO's `PlanSwitched`: model, tasks, the latest of Chat) is what carries over.

## Antigravity as a harness (2026-12-22)
- Vercel publishes no Antigravity adapter: no `@ai-sdk/harness-antigravity`, `-gemini` or `-google` on npm, nothing in
  vercel/ai's `packages/`. vercel/ai#25990 (opened Dec 2026, open, no maintainer commitment) asks for one.
- A route exists: `@ai-sdk/harness-acp` runs any Agent Client Protocol agent, and Google's CLI has a server for it
  (`agy acp`). It depends on `@ai-sdk/harness` 2.x; Dream is on 1.0.181. Nothing here was run.
- Google's Antigravity Additional Terms (antigravity.google/terms, read 2026-12-22) permit running the unmodified
  harness through its supported interfaces, naming ACP, headless mode and use from another harness. They forbid using
  its OAuth tokens outside the official runtime, using it as a raw model proxy, and sharing one entitlement between
  people. So the CLI itself has to run in the sandbox and make its own calls.
- Unknown: signing in from a sandbox. Headless mode reuses a cached interactive sign-in and otherwise exits with an
  error, and whether Dream may add the token at egress, as it does for Claude and Codex, isn't addressed.

## Connecting Claude in the app (2026-12-23; Claude Code 2.1.322 and 2.1.357)
- The founder's reconnect failed with "Claude didn't confirm the code". `claude setup-token` takes a code and its CR in
  one PTY write as a paste and never submits it (reproduced on E2B with a made-up code); a CR written 500 ms later
  submits. The CLI had also printed a sentence after the token, which Dream's reader glued onto it.
- Sign-in used to install the day's Claude Code, since the template has no `claude` on PATH. It now runs the pinned one.
- Checked end to end in a sandbox with a fake `platform.claude.com` (hosts file, own CA in `NODE_EXTRA_CA_CERTS`): both
  versions print the token and Dream's functions read it exactly. The founder's real sign-in then worked (04:01 UTC).
