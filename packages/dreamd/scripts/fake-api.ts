/**
 * A stand-in for the Worker's `SandboxRpcs`, for running dreamd end to end
 * without the control plane: it keeps a Status card and wakes in memory,
 * accepts media uploads, and prints every call as a JSON line.
 *
 *   node packages/dreamd/scripts/fake-api.ts [port]     (default 8787)
 *
 * Point dreamd at it with DREAM_API_URL=http://127.0.0.1:<port>. It accepts
 * the project token "dev-project-token".
 *
 * It also stands in for the gateway, roughly: once something is published, `/gw/<path>` on its port goes to the
 * published port, each request goes in the log `dream logs` reads (`ReadLog`), and the published URL it hands out
 * is `FAKE_PUBLIC_URL` (e.g. http://127.0.0.1:8787/gw) when that's set. With `FAKE_DAEMON_URL` and
 * `FAKE_DAEMON_TOKEN`, three server errors outside a turn make it tell the agent once, as the ProjectDO would (an
 * `Alert` with `noticed`). The real rules are the ProjectDO's (`apps/api/src/project/ProjectLog.ts`).
 *
 * The project starts with Dream's placeholder name (`FAKE_TITLE`, default "Something to show up in Apple podcasts"),
 * which `dream status --title` replaces, as the ProjectDO does, unless the person renamed it: `POST /fake/rename?title=…`
 * stands in for their `RenameProject`. `dream status` shows the name and who gave it. Likewise the agent's
 * `--icon` sets the project's icon unless the person chose one: `POST /fake/icon?icon=…` stands in for their
 * `SetProjectIcon` (no `icon` clears theirs).
 */
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { availableParallelism } from "node:os"
import {
  AgentEvent,
  DaemonAuth,
  DaemonRpcs,
  EventId,
  type LogEntry,
  LogLimits,
  matchesLogQuery,
  type AccessMessage,
  type AppLink,
  type AppNotification,
  type AppSender,
  CurrentProject,
  InvalidRequest,
  LinkId,
  HttpRpcSerialization,
  MediaId,
  type MediaRef,
  mediaKind,
  MessageId,
  type NoteBlock,
  noteProblems,
  nowFromNote,
  type QuestionMessage,
  NotFound,
  type ProjectId,
  type ProjectIconChoice,
  projectIconProblem,
  type ProjectName,
  projectTitleProblem,
  type Relay,
  RelayId,
  Routes,
  SandboxAuth,
  SandboxRpcs,
  type StatusCard,
  type StatusNote,
  Unauthorized,
  UpstreamFailure,
  type UsageSnapshot,
  type UserId,
  type Wake,
  WakeId,
  type Workstream,
  WorkstreamId,
  type MachineMove,
  machineInfo,
  sizeForCpus
} from "@dream/domain"
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { DateTime, Effect, Layer, Option, Ref, Schema } from "effect"
import { FetchHttpClient, Headers, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { RpcClient, RpcMiddleware, RpcServer } from "effect/rpc"

const port = Number(process.argv[2] ?? 8787)
const projectId = "prj_dev" as ProjectId
let counter = 0
const id = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(counter++).toString(36)}`
const log = (rpc: string, payload: unknown) =>
  Effect.sync(() => console.log(JSON.stringify({ at: new Date().toISOString(), rpc, payload })))
const encode = <S extends Schema.Codec<unknown, unknown, never, never>>(schema: S, value: S["Type"]) =>
  Schema.encodeUnknownSync(Schema.toCodecJson(schema))(value)

// The fake gateway's state: the published port, its log, whether a turn is running, and the errors outside turns.
let publishedPort: number | undefined
let turnRunning = false
let alerted = false
const gatewayLog: Array<LogEntry> = []
// The project's name and who gave it, as the ProjectDO keeps it (`apps/api/src/project/Handlers.ts`).
let projectName: ProjectName = {
  title: process.env.FAKE_TITLE ?? "Something to show up in Apple podcasts",
  by: "dream"
}
// The project's icon and who chose it, as the ProjectDO keeps it.
let projectIcon: ProjectIconChoice | undefined
const iconOf = () => (projectIcon === undefined ? {} : { icon: projectIcon })
const serverErrors: Array<string> = []

/** Tell dreamd, as the ProjectDO would, once three requests failed with server errors outside a turn. */
const tellAgent = (reason: string) =>
  Effect.gen(function* () {
    const url = process.env.FAKE_DAEMON_URL
    const token = process.env.FAKE_DAEMON_TOKEN
    if (url === undefined || token === undefined) return
    const client = yield* RpcClient.make(DaemonRpcs)
    const at = yield* DateTime.now
    yield* client.Deliver({
      events: [
        AgentEvent.cases.Alert.make({ id: EventId.make(`evt_${randomUUID()}`), at, reason, noticed: "server-errors" })
      ],
      name: projectName
    })
    yield* log("TroubleNoticed", { reason })
  }).pipe(
    Effect.scoped,
    Effect.provide(
      RpcClient.layerProtocolHttp({ url: `${process.env.FAKE_DAEMON_URL}${Routes.daemon}` }).pipe(
        Layer.provide([FetchHttpClient.layer, HttpRpcSerialization])
      )
    ),
    Effect.provide(
      RpcMiddleware.layerClient(DaemonAuth, ({ request, next }) =>
        next({
          ...request,
          headers: Headers.set(request.headers, "authorization", `Bearer ${process.env.FAKE_DAEMON_TOKEN ?? ""}`)
        })
      )
    ),
    Effect.catchCause((cause) => Effect.logWarning("Couldn't tell the agent", cause))
  )

const Gateway = HttpRouter.add(
  "*",
  "/gw/*",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const url = new URL(request.url, "http://fake")
    const path = `${url.pathname.replace(/^\/gw/, "") || "/"}${url.search}`
    const started = Date.now()
    if (publishedPort === undefined) return HttpServerResponse.text("Not published yet", { status: 404 })
    const response = yield* Effect.tryPromise(() =>
      fetch(`http://127.0.0.1:${publishedPort}${path}`, { method: request.method, redirect: "manual" })
    ).pipe(Effect.option)
    const at = yield* DateTime.now
    const ms = Date.now() - started
    if (Option.isNone(response)) {
      gatewayLog.push({
        at,
        source: "gateway",
        level: "warn",
        text: `${request.method} ${path} never reached the app: nothing answered`
      })
      return HttpServerResponse.text("Waking up", { status: 503 })
    }
    const status = response.value.status
    const text = `${request.method} ${path} → ${status} in ${ms} ms`
    gatewayLog.push({ at, source: "gateway", level: status >= 500 ? "error" : ms >= 3000 ? "warn" : "info", text })
    if (status >= 500 && !turnRunning) serverErrors.push(text)
    if (serverErrors.length >= 3 && !alerted) {
      alerted = true
      yield* Effect.forkDetach(
        tellAgent(
          `Your published app answered ${serverErrors.length} requests with server errors outside your turns, so ` +
            `whoever was using it saw them fail. The latest:\n${serverErrors
              .slice(-5)
              .map((line) => `- ${line}`)
              .join("\n")}`
        )
      )
    }
    return HttpServerResponse.text(yield* Effect.promise(() => response.value.text()), {
      status,
      contentType: response.value.headers.get("content-type") ?? "text/plain"
    })
  })
)

const Handlers = SandboxRpcs.toLayer(
  Effect.gen(function* () {
    const start = yield* DateTime.now
    const apps = yield* Ref.make<ReadonlyArray<AppSender>>([])
    const move = yield* Ref.make<MachineMove | undefined>(undefined)
    const sentByApps = yield* Ref.make<ReadonlyArray<AppNotification>>([])
    const status = yield* Ref.make<StatusCard>({
      phase: "new",
      phaseSince: start,
      media: [],
      milestones: [],
      updatedAt: start
    })
    const wakes = yield* Ref.make<ReadonlyArray<Wake>>([])
    const usage = yield* Ref.make<Option.Option<UsageSnapshot>>(Option.none())
    const links = yield* Ref.make<ReadonlyArray<AppLink>>([])
    const workstreams = yield* Ref.make<ReadonlyArray<Workstream>>([])
    const report = Effect.map(Ref.get(workstreams), (all) => ({ workstreams: all, waiting: [] }))
    const changeWorkstream = (workstreamId: WorkstreamId, change: (w: Workstream, now: DateTime.Utc) => Workstream) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now
        const all = yield* Ref.get(workstreams)
        if (!all.some((w) => w.id === workstreamId))
          return yield* new NotFound({ entity: "workstream", id: workstreamId })
        yield* Ref.set(
          workstreams,
          all.map((w) => (w.id === workstreamId ? change(w, now) : w))
        )
        return yield* report
      })
    const relays = yield* Ref.make<ReadonlyArray<Relay>>([])
    const about = { projectTitle: "Dev project", publicUrl: "https://dev-3000.dream.example" }
    const findLink = (linkId: LinkId) =>
      Effect.flatMap(Ref.get(links), (all) => {
        const found = all.find((link) => link.id === linkId)
        return found === undefined ? Effect.fail(new NotFound({ entity: "link", id: linkId })) : Effect.succeed(found)
      })
    const unavailable = (service: string) =>
      Effect.fail(new UpstreamFailure({ service, message: "not available in the fake API" }))
    const message = { projectId, createdAt: start }
    const uploads = new Map<MediaId, MediaRef>()
    const fakeRef = (mediaId: MediaId): MediaRef => ({
      id: mediaId,
      kind: "image",
      contentType: "image/png",
      sizeBytes: 1
    })
    const asked = new Map<MessageId, QuestionMessage>()
    const clear = <A>(value: A | null | undefined, previous: A | undefined) =>
      value === null ? undefined : value === undefined ? previous : value
    return {
      SendMessage: (payload) =>
        log("SendMessage", payload).pipe(
          Effect.as({
            _tag: "Text" as const,
            ...message,
            id: MessageId.make(id("msg")),
            from: "agent" as const,
            text: payload.text,
            media: [],
            ...(payload.workstream === undefined ? {} : { workstream: payload.workstream }),
            ...(payload.replyTo === undefined ? {} : { replyTo: payload.replyTo })
          })
        ),
      // Nothing is mailed: the call is printed, and Chat's copy comes back as the Worker's would.
      SendEmail: ({ subject, markdown, ...place }) =>
        log("SendEmail", { subject, markdown, ...place }).pipe(
          Effect.as({
            _tag: "Text" as const,
            ...message,
            id: MessageId.make(id("msg")),
            from: "agent" as const,
            text: markdown,
            media: [],
            email: { subject, to: "you@example.com", sentAt: message.createdAt },
            ...place
          })
        ),
      AskQuestion: ({ previews, ...payload }) =>
        log("AskQuestion", { ...payload, ...(previews === undefined ? {} : { previews }) }).pipe(
          Effect.as<QuestionMessage>({
            _tag: "Question" as const,
            ...message,
            id: MessageId.make(id("msg")),
            ...payload,
            ...(previews === undefined
              ? {}
              : {
                  previews: previews.map(({ option, media }) => ({
                    option,
                    media: media.map((mediaId) => uploads.get(mediaId) ?? fakeRef(mediaId)) as [
                      MediaRef,
                      ...Array<MediaRef>
                    ]
                  }))
                }),
            state: { _tag: "Open" as const }
          }),
          Effect.tap((question) => Effect.sync(() => asked.set(question.id, question)))
        ),
      ReviseQuestion: ({ messageId, previews: _, why, context, meanwhile, ...change }) =>
        log("ReviseQuestion", { messageId, ...change }).pipe(
          Effect.andThen(Effect.sync(() => asked.get(messageId))),
          Effect.flatMap((question) => {
            if (question === undefined) return Effect.fail(new NotFound({ entity: "question", id: messageId }))
            const { why: w, context: c, meanwhile: m, ...rest } = question
            const nextWhy = clear(why, w)
            const nextContext = clear(context, c)
            const nextMeanwhile = clear(meanwhile, m)
            return Effect.map(DateTime.now, (revisedAt) => {
              const revised: QuestionMessage = {
                ...rest,
                ...change,
                ...(nextWhy === undefined ? {} : { why: nextWhy }),
                ...(nextContext === undefined ? {} : { context: nextContext }),
                ...(nextMeanwhile === undefined ? {} : { meanwhile: nextMeanwhile }),
                revisedAt
              }
              asked.set(messageId, revised)
              return revised
            })
          })
        ),
      WithdrawQuestion: (payload) =>
        log("WithdrawQuestion", payload).pipe(
          Effect.andThen(Effect.fail(new NotFound({ entity: "question", id: payload.messageId })))
        ),
      RequestAccess: (payload) =>
        log("RequestAccess", encode(SandboxRpcs.requests.get("RequestAccess")!.payloadSchema, payload)).pipe(
          Effect.as({
            _tag: "Access" as const,
            ...message,
            id: MessageId.make(id("msg")),
            ...payload,
            state: { _tag: "Open" as const }
          })
        ),
      ListAccess: () => log("ListAccess", {}).pipe(Effect.as([])),
      ListWorkstreams: () => log("ListWorkstreams", {}).pipe(Effect.andThen(report)),
      StartWorkstream: (payload) =>
        log("StartWorkstream", payload).pipe(
          Effect.andThen(DateTime.now),
          Effect.flatMap((now) =>
            Ref.update(workstreams, (all) => [
              ...all,
              {
                id: WorkstreamId.make(id("ws")),
                title: payload.title,
                ...(payload.now === undefined ? {} : { now: payload.now }),
                state: "active" as const,
                startedAt: now,
                updatedAt: now
              }
            ])
          ),
          Effect.andThen(report)
        ),
      UpdateWorkstream: (payload) =>
        log("UpdateWorkstream", payload).pipe(
          Effect.andThen(
            changeWorkstream(payload.workstreamId, ({ now: previous, ...w }, now) => {
              const line = clear(payload.now, previous)
              return {
                ...w,
                title: payload.title ?? w.title,
                ...(line === undefined ? {} : { now: line }),
                updatedAt: now
              }
            })
          )
        ),
      EndWorkstream: (payload) =>
        log("EndWorkstream", payload).pipe(
          Effect.andThen(
            changeWorkstream(payload.workstreamId, (w, now) => ({
              ...w,
              state: payload.state,
              ...(payload.result === undefined ? {} : { result: payload.result }),
              updatedAt: now,
              endedAt: now
            }))
          )
        ),
      RouteMessage: (payload) =>
        log("RouteMessage", payload).pipe(
          Effect.andThen(Effect.fail(new NotFound({ entity: "message", id: payload.messageId })))
        ),
      WithdrawNotification: (payload) => log("WithdrawNotification", payload),
      // Apps that notify: allowed as soon as they're set up, since nobody is here to tap Allow.
      SetUpAppNotifications: (payload) =>
        log("SetUpAppNotifications", payload).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              const now = yield* DateTime.now
              const card: AccessMessage = {
                _tag: "Access",
                id: MessageId.make(id("msg")),
                projectId,
                createdAt: now,
                request: {
                  _tag: "Notifications",
                  app: payload.app,
                  name: payload.name,
                  often: payload.often,
                  ...(payload.icon === undefined ? {} : { icon: payload.icon }),
                  ...(payload.color === undefined ? {} : { color: payload.color })
                },
                why: payload.why,
                state: { _tag: "Allowed", allowedAt: now }
              }
              const app: AppSender = {
                id: payload.app,
                name: payload.name,
                ...(payload.icon === undefined ? {} : { icon: payload.icon }),
                color: payload.color ?? "blue",
                ...(payload.url === undefined ? {} : { url: payload.url }),
                why: payload.why,
                often: payload.often,
                messageId: card.id,
                state: { _tag: "Allowed", allowedAt: now },
                delivery: "immediate",
                createdAt: now
              }
              yield* Ref.update(apps, (list) => [...list.filter((a) => a.id !== app.id), app])
              return { app, card }
            })
          )
        ),
      SendAppNotification: (payload) =>
        log("SendAppNotification", payload).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              const app = (yield* Ref.get(apps)).find((a) => a.id === payload.app)
              if (app === undefined) {
                return yield* new InvalidRequest({ message: `No app "${payload.app}" is set up to notify them.` })
              }
              const notification: AppNotification = {
                id: crypto.randomUUID() as AppNotification["id"],
                app: app.id,
                ...(payload.title === undefined ? {} : { title: payload.title }),
                text: payload.text,
                ...(payload.url === undefined ? {} : { url: payload.url }),
                ...(payload.key === undefined ? {} : { key: payload.key }),
                outcome: payload.quiet ? "quiet" : "sent",
                sentAt: yield* DateTime.now
              }
              if (!payload.dryRun) yield* Ref.update(sentByApps, (list) => [notification, ...list])
              return notification
            })
          )
        ),
      ListAppNotifications: (payload) =>
        log("ListAppNotifications", payload).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              const keep = (app: string) => payload.app === undefined || app === payload.app
              return {
                apps: (yield* Ref.get(apps)).filter((a) => keep(a.id)),
                notifications: (yield* Ref.get(sentByApps)).filter((n) => keep(n.app))
              }
            })
          )
        ),
      GetStatus: () =>
        log("GetStatus", {}).pipe(
          Effect.andThen(Ref.get(status)),
          Effect.map((card) => ({ ...card, name: projectName, ...iconOf() }))
        ),
      UpdateStatus: (payload) =>
        log("UpdateStatus", encode(SandboxRpcs.requests.get("UpdateStatus")!.payloadSchema, payload)).pipe(
          Effect.andThen(() => {
            const title = payload.title?.trim()
            const problem = title === undefined ? undefined : projectTitleProblem(title)
            const icon = payload.icon?.trim()
            const iconProblem = icon === undefined || icon === "" ? undefined : projectIconProblem(icon)
            return problem !== undefined
              ? Effect.fail(new InvalidRequest({ message: `--title ${problem}. A few words that name it.` }))
              : iconProblem !== undefined
                ? Effect.fail(new InvalidRequest({ message: `--icon ${iconProblem}.` }))
                : Effect.void
          }),
          Effect.andThen(DateTime.now),
          // Their name stays; the agent's replaces Dream's placeholder or its own.
          Effect.tap((now) =>
            Effect.sync(() => {
              const title = payload.title?.trim()
              if (title !== undefined && projectName.by !== "person" && title !== projectName.title)
                projectName = { title, by: "agent", at: now }
              // Their icon stays too.
              const icon = payload.icon === null ? "" : payload.icon?.trim()
              if (icon !== undefined && projectIcon?.by !== "person")
                projectIcon = icon === "" ? undefined : { icon, by: "agent" }
            })
          ),
          // The note as the ProjectDO keeps it, roughly: its limits are checked, its media taken as uploaded, and
          // `now` follows its line. Asks aren't checked against Chat here.
          Effect.tap(() => {
            const problems = payload.note ? noteProblems(payload.note) : []
            return problems.length === 0
              ? Effect.void
              : Effect.fail(
                  new InvalidRequest({
                    message: `Nothing changed; the note can't be pinned yet:\n- ${problems.join("\n- ")}`
                  })
                )
          }),
          Effect.flatMap((now) =>
            Ref.updateAndGet(status, (card) => {
              const note: StatusNote | undefined =
                payload.note === null
                  ? undefined
                  : payload.note === undefined
                    ? card.note
                    : {
                        ...(nowFromNote(payload.note) === undefined ? {} : { line: nowFromNote(payload.note)! }),
                        ...(payload.note.quiet === true ? { quiet: true } : {}),
                        blocks: (payload.note.blocks ?? []).map(
                          (block): NoteBlock =>
                            block._tag === "Media"
                              ? {
                                  ...block,
                                  items: block.items.map((item) => ({
                                    ...item,
                                    media: uploads.get(item.media) ?? fakeRef(item.media)
                                  }))
                                }
                              : block
                        ),
                        writtenAt: now
                      }
              const fromNote =
                payload.note !== undefined && payload.note !== null && payload.now === undefined
                  ? (nowFromNote(payload.note) ?? null)
                  : payload.now
              const now_ = clear(fromNote, card.now)
              const justDid = clear(payload.justDid, card.justDid)
              const next = clear(payload.next, card.next)
              return {
                phase: payload.phase ?? card.phase,
                phaseSince: payload.phase !== undefined && payload.phase !== card.phase ? now : card.phaseSince,
                media: card.media,
                milestones: [],
                updatedAt: now,
                ...(now_ === undefined ? {} : { now: now_ }),
                ...(justDid === undefined ? {} : { justDid }),
                ...(next === undefined ? {} : { next }),
                ...(card.workstreams === undefined ? {} : { workstreams: card.workstreams }),
                ...(note === undefined ? {} : { note })
              }
            })
          ),
          Effect.map((card) => ({ ...card, name: projectName, ...iconOf() }))
        ),
      StartLiveActivity: (payload) => log("StartLiveActivity", payload),
      UpdateLiveActivity: (payload) => log("UpdateLiveActivity", payload),
      EndLiveActivity: (payload) => log("EndLiveActivity", payload),
      ScheduleWake: (payload) =>
        Effect.gen(function* () {
          yield* log("ScheduleWake", encode(SandboxRpcs.requests.get("ScheduleWake")!.payloadSchema, payload))
          const wake: Wake = {
            id: WakeId.make(id("wak")),
            ...payload,
            ...(payload.when._tag === "At" ? { nextAt: payload.when.at } : {}),
            createdAt: yield* DateTime.now
          }
          yield* Ref.update(wakes, (all) => [...all, wake])
          return wake
        }),
      ListWakes: () => log("ListWakes", {}).pipe(Effect.andThen(Ref.get(wakes))),
      CancelWake: (payload) =>
        log("CancelWake", payload).pipe(
          Effect.andThen(Ref.update(wakes, (all) => all.filter((w) => w.id !== payload.wakeId)))
        ),
      WakeNow: (payload) => log("WakeNow", payload),
      Publish: (payload) =>
        log("Publish", payload).pipe(
          Effect.tap(() => Effect.sync(() => (publishedPort = payload.port))),
          Effect.as({ url: process.env.FAKE_PUBLIC_URL ?? `https://dev-${payload.port}.dream.example` })
        ),
      ReadLog: (query) =>
        log("ReadLog", query).pipe(
          Effect.as({
            entries: gatewayLog.filter((entry) => matchesLogQuery(entry, query)).slice(-(query.limit ?? LogLimits.read))
          })
        ),
      AddLink: (payload) =>
        Effect.gen(function* () {
          yield* log("AddLink", payload)
          const all = yield* Ref.get(links)
          if (all.length >= 3) return yield* new InvalidRequest({ message: "This project already has 3 links." })
          const now = yield* DateTime.now
          const link: AppLink = {
            id: LinkId.make(id("lnk")),
            ...payload,
            projectId,
            addedBy: "agent",
            createdAt: now,
            updatedAt: now
          }
          yield* Ref.set(links, [...all, link])
          return { link, ...about }
        }),
      UpdateLink: ({ linkId, icon, ...rest }) =>
        Effect.gen(function* () {
          yield* log("UpdateLink", { linkId, icon, ...rest })
          const found = yield* findLink(linkId)
          const { icon: previous, ...kept } = found
          const nextIcon = clear(icon, previous)
          const link: AppLink = {
            ...kept,
            ...rest,
            ...(nextIcon === undefined ? {} : { icon: nextIcon }),
            updatedAt: yield* DateTime.now
          }
          yield* Ref.update(links, (all) => all.map((l) => (l.id === linkId ? link : l)))
          return { link, ...about }
        }),
      RemoveLink: ({ linkId }) =>
        log("RemoveLink", { linkId }).pipe(
          Effect.andThen(findLink(linkId)),
          Effect.andThen(Ref.update(links, (all) => all.filter((l) => l.id !== linkId)))
        ),
      ListLinks: () =>
        log("ListLinks", {}).pipe(
          Effect.andThen(Ref.get(links)),
          Effect.map((all) => ({ links: all, ...about }))
        ),
      CreateMediaUpload: (payload) =>
        Effect.gen(function* () {
          yield* log("CreateMediaUpload", payload)
          const mediaId = MediaId.make(id("med"))
          const { filename: _, ...fields } = payload
          const media: MediaRef = { id: mediaId, kind: mediaKind(payload.contentType), ...fields }
          uploads.set(mediaId, media)
          return {
            media,
            upload: {
              url: `http://127.0.0.1:${port}/upload/${mediaId}`,
              method: "PUT" as const,
              headers: {},
              expiresAt: DateTime.add(yield* DateTime.now, { minutes: 10 })
            }
          }
        }),
      StartBrowser: () => log("StartBrowser", {}).pipe(Effect.andThen(unavailable("Browserbase"))),
      StopBrowser: (payload) => log("StopBrowser", payload).pipe(Effect.andThen(unavailable("Browserbase"))),
      GetBrowserRecording: (payload) =>
        log("GetBrowserRecording", payload).pipe(Effect.andThen(unavailable("Browserbase"))),
      StartMac: () => log("StartMac", {}).pipe(Effect.andThen(unavailable("Namespace"))),
      GetMac: () => log("GetMac", {}).pipe(Effect.as({ state: "stopped" as const, idleTimeoutMinutes: 20 })),
      GetMacSsh: () => log("GetMacSsh", {}).pipe(Effect.andThen(unavailable("Namespace"))),
      StopMac: () => log("StopMac", {}).pipe(Effect.andThen(unavailable("Namespace"))),
      GetUsageLimits: () => log("GetUsageLimits", {}).pipe(Effect.as({ limits: {} })),
      GetProjectCosts: () => Effect.die("GetProjectCosts: not faked yet"),
      GetUsage: () =>
        log("GetUsage", {}).pipe(
          Effect.andThen(Ref.get(usage)),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(new NotFound({ entity: "usage", id: projectId })),
              onSome: Effect.succeed
            })
          )
        ),
      ReportUsage: (payload) =>
        log("ReportUsage", encode(SandboxRpcs.requests.get("ReportUsage")!.payloadSchema, payload)).pipe(
          Effect.andThen(Ref.set(usage, Option.some(payload.usage)))
        ),
      AddRelay: (payload) =>
        Effect.gen(function* () {
          yield* log("AddRelay", payload)
          const relay: Relay = {
            id: RelayId.make(id("rly")),
            ...(payload.label === undefined ? {} : { label: payload.label }),
            source: payload.source,
            target: payload.target,
            createdAt: yield* DateTime.now,
            state: "connecting",
            waiting: 0,
            delivered: 0,
            dropped: 0,
            problems: []
          }
          yield* Ref.update(relays, (all) => [...all, relay])
          return relay
        }),
      ListRelays: () => log("ListRelays", {}).pipe(Effect.andThen(Ref.get(relays))),
      RemoveRelay: ({ relayId }) =>
        Effect.gen(function* () {
          yield* log("RemoveRelay", { relayId })
          const all = yield* Ref.get(relays)
          if (!all.some((relay) => relay.id === relayId)) return yield* new NotFound({ entity: "relay", id: relayId })
          yield* Ref.set(
            relays,
            all.filter((relay) => relay.id !== relayId)
          )
        }),
      RestartRelay: ({ relayId }) =>
        Effect.gen(function* () {
          yield* log("RestartRelay", { relayId })
          const relay = (yield* Ref.get(relays)).find((each) => each.id === relayId)
          if (relay === undefined) return yield* new NotFound({ entity: "relay", id: relayId })
          return relay
        }),
      ReportTurn: (payload) =>
        log("ReportTurn", payload).pipe(
          Effect.tap(() => Effect.sync(() => (turnRunning = payload.state === "started")))
        ),
      ReportTask: (payload) =>
        log("ReportTask", encode(SandboxRpcs.requests.get("ReportTask")!.payloadSchema, payload)),
      ReportProgress: (payload) => log("ReportProgress", payload),
      StayAwake: (payload) => log("StayAwake", payload),
      Sleep: (payload) => log("Sleep", payload),
      // It runs in the sandbox, so the machine it reports is the one it's on.
      GetMachine: () =>
        log("GetMachine", {}).pipe(
          Effect.andThen(Ref.get(move)),
          Effect.map((pending) => machineInfo(sizeForCpus(availableParallelism()), pending))
        ),
      MoveMachine: (payload) =>
        Effect.gen(function* () {
          yield* log("MoveMachine", payload)
          const size = sizeForCpus(availableParallelism())
          const pending =
            payload.to === size ? undefined : { to: payload.to, why: payload.why, requestedAt: yield* DateTime.now }
          yield* Ref.set(move, pending)
          return machineInfo(size, pending)
        })
    }
  })
)

const Auth = Layer.succeed(SandboxAuth, (effect, { headers }) =>
  Option.getOrUndefined(Headers.get(headers, "authorization")) === "Bearer dev-project-token"
    ? Effect.provideService(effect, CurrentProject, { projectId, userId: "usr_dev" as UserId })
    : Effect.fail(new Unauthorized({ message: "Wrong project token" }))
)

const Uploads = HttpRouter.add("PUT", "/upload/:id", Effect.succeed(HttpServerResponse.empty({ status: 200 })))

/** The person renames the project, as `AppRpcs.RenameProject` would: `POST /fake/rename?title=…`. */
const Rename = HttpRouter.add(
  "POST",
  "/fake/rename",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const title = (new URL(request.url, "http://fake").searchParams.get("title") ?? "").trim().replace(/\s+/g, " ")
    const problem = projectTitleProblem(title)
    if (problem !== undefined) return HttpServerResponse.text(`The name ${problem}.`, { status: 400 })
    projectName = { title, by: "person", at: yield* DateTime.now }
    yield* log("RenameProject", { title })
    return HttpServerResponse.text(`Renamed "${title}"`)
  })
)

/** The person chooses the project's icon, as `AppRpcs.SetProjectIcon` would: `POST /fake/icon?icon=…`. */
const ChooseIcon = HttpRouter.add(
  "POST",
  "/fake/icon",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const icon = (new URL(request.url, "http://fake").searchParams.get("icon") ?? "").trim()
    if (icon === "") {
      if (projectIcon?.by === "person") projectIcon = undefined
      return HttpServerResponse.text("Cleared their icon")
    }
    const problem = projectIconProblem(icon)
    if (problem !== undefined) return HttpServerResponse.text(`The icon ${problem}.`, { status: 400 })
    projectIcon = { icon, by: "person" }
    yield* log("SetProjectIcon", { icon })
    return HttpServerResponse.text(`Icon ${icon}`)
  })
)

HttpRouter.serve(
  Layer.mergeAll(
    RpcServer.layerHttp({ group: SandboxRpcs, path: Routes.sandbox, protocol: "http" }).pipe(
      Layer.provide([Handlers, Auth, HttpRpcSerialization])
    ),
    Uploads,
    Rename,
    ChooseIcon,
    Gateway
  ),
  { disableLogger: true }
).pipe(
  Layer.provide(NodeHttpServer.layer(() => createServer(), { port, host: "0.0.0.0" })),
  Layer.launch,
  NodeRuntime.runMain
)
