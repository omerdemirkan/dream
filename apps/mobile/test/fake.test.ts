/**
 * The app's data layer end to end against the fixtures backend: the real RPC
 * client (through `RpcTest`), sessions, held answers with Undo, and live
 * project state.
 */
import { type MessageId, type ProjectId, RequestId, type WorkstreamId } from "@dream/domain"
import * as Fx from "@dream/domain/fixtures"
import { assert, describe, it } from "@effect/vitest"
import { Clock, DateTime, Effect, Fiber, Layer, Option, Redacted, Result, Stream, SubscriptionRef } from "effect"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { AccountUsages } from "../src/data/AccountUsages.ts"
import { AppClient } from "../src/data/AppClient.ts"
import { Answers } from "../src/data/Answers.ts"
import { withWriteTimeout, writeTimeout } from "../src/data/errors.ts"
import { makeAppLayer } from "../src/data/AppLayer.ts"
import { ProjectArchive } from "../src/data/ProjectArchive.ts"
import { ProjectStates } from "../src/data/ProjectStates.ts"
import { projectTitleInput, renameProject } from "../src/data/rename.ts"
import { ProjectUsages } from "../src/data/ProjectUsages.ts"
import { planRow, serviceRow } from "../src/data/settings.ts"
import { profileHint, usageRow } from "../src/data/usage.ts"
import { chatRowOf, presenceOf, receiptOf } from "../src/data/presence.ts"
import { SecureStorage } from "../src/data/SecureStorage.ts"
import { randomUuid, Session } from "../src/data/Session.ts"
import { unsupportedText } from "../src/data/Tolerant.ts"
import { FakeBackend } from "../src/fake/FakeBackend.ts"
import { defaultPlan, planWaiting, planWaitNote, settingsPlans } from "../src/data/plans.ts"

const cabin = "prj_cabin" as ProjectId
const cabinRule = "msg_cabinrule" as MessageId

const appLayer = makeAppLayer(
  { apiUrl: "https://dream.test", backend: "fixtures" },
  {
    storage: SecureStorage.layerMemory(),
    webSocket: Socket.layerWebSocketConstructorGlobal,
    fetch: globalThis.fetch
  }
).pipe(Layer.provideMerge(Reactivity.layer))

const signIn = Effect.gen(function* () {
  const app = yield* AppClient
  const session = yield* Session
  const result = yield* app.DevSignIn({ email: "ada@example.com", secret: Redacted.make("fixtures") })
  yield* session.signIn({ token: result.sessionToken, user: result.user })
})

const run = <A, E>(effect: Effect.Effect<A, E, any>) => effect.pipe(Effect.provide(appLayer)) as Effect.Effect<A, E>

describe("fixtures backend through the app's services", () => {
  it.effect("refuses authenticated calls until signed in", () =>
    run(
      Effect.gen(function* () {
        const app = yield* AppClient
        const error = yield* Effect.flip(app.ListProjects())
        assert.strictEqual(error._tag, "Unauthorized")
        yield* signIn
        const projects = yield* app.ListProjects()
        assert.deepStrictEqual(
          projects.map((p) => p.project.title),
          ["Lift Log", "Morning Brief", "Cabin", "Recipe Scaler"]
        )
      })
    )
  )

  it.effect("counts what needs them now on Home's rows, leaving out access for later", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const projects = yield* (yield* AppClient).ListProjects()
        assert.deepStrictEqual(
          projects.map((p) => [p.project.title, p.openAsks]),
          [
            ["Lift Log", 0],
            ["Morning Brief", 1],
            ["Cabin", 3],
            ["Recipe Scaler", 1]
          ]
        )
      })
    )
  )

  it.effect("a key file goes to its project only, and removing it marks the card, which takes a key again", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const brief = "prj_morningbrief" as ProjectId
        const messageId = "msg_brieftelegram" as MessageId
        const connected = yield* app.SubmitKeyAccess({
          projectId: brief,
          messageId,
          key: Redacted.make("FAKE:telegram")
        })
        assert.strictEqual(connected.state._tag, "Connected")
        const file = (yield* app.ListIntegrations()).find((i) => i.access._tag === "File")!
        assert.deepStrictEqual(file.access, {
          _tag: "File",
          service: "Telegram",
          name: "telegram-bot-token",
          path: "/home/user/.dream/keys/telegram-bot-token",
          projectId: brief
        })
        yield* app.DisconnectIntegration({ integrationId: file.id })
        const { messages } = yield* app.ListMessages({ projectId: brief })
        const card = messages.find((m) => m.id === messageId)
        assert.strictEqual(card?._tag === "Access" && card.state._tag, "Disconnected")
        const again = yield* app.SubmitKeyAccess({ projectId: brief, messageId, key: Redacted.make("FAKE:again") })
        assert.strictEqual(again.state._tag, "Connected")
      })
    )
  )

  it.effect("connects an OAuth request as if they'd approved it, and lists the integration", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        yield* (yield* FakeBackend).scenario("spotify-ask")
        const asks = yield* app.ListOpenAsks()
        assert.isTrue(asks.some((a) => a.message.id === "msg_spotify"))
        const projectId = "prj_liftlog" as ProjectId
        const messageId = "msg_spotify" as MessageId
        const { authorizeUrl } = yield* app.StartOAuthAccess({ projectId, messageId })
        assert.include(authorizeUrl, "spotify")
        yield* TestClock.adjust("10 seconds")
        const integrations = yield* app.ListIntegrations()
        const spotify = integrations.find((i) => i.access._tag === "OAuth")
        assert.strictEqual(spotify?.label, "Spotify")
        assert.isFalse((yield* app.ListOpenAsks()).some((a) => a.message.id === "msg_spotify"))
        const notOAuth = yield* Effect.flip(app.StartOAuthAccess({ projectId, messageId: "msg_apple" as MessageId }))
        assert.strictEqual(notOAuth._tag, "InvalidRequest")
      })
    )
  )

  it.effect(
    "plan-ended: ChatGPT stops working, Lift Log waits for it and says why, and a new idea goes to Claude",
    () =>
      run(
        Effect.gen(function* () {
          yield* signIn
          const app = yield* AppClient
          const backend = yield* FakeBackend
          yield* backend.scenario("two-plans")
          yield* backend.scenario("plan-ended")
          const connections = yield* app.ListModelConnections()
          const chatgpt = connections.find((c) => c.provider === "chatgpt")
          assert.deepStrictEqual([chatgpt?.status, chatgpt?.problem], ["failed", "plan"])
          assert.strictEqual(settingsPlans(connections).shown.find((c) => c.provider === "chatgpt")?.problem, "plan")
          const lift = (yield* app.ListProjects()).find((s) => s.project.id === "prj_liftlog")!
          assert.strictEqual(lift.activity?.state, "idle")
          assert.strictEqual(planWaiting(connections, lift.project.harness), "ended")
          assert.strictEqual(planWaitNote(connections, lift.project.harness)?.moveTo, "claude")
          assert.strictEqual(defaultPlan(connections, [lift]), "claude")
        })
      )
  )

  it.effect("workstreams: the scenarios put Lift Log in each state, and a message into one is answered in it", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const backend = yield* FakeBackend
        const lift = "prj_liftlog" as ProjectId
        yield* backend.scenario("workstreams")
        const { messages } = yield* app.ListMessages({ projectId: lift })
        assert.strictEqual(messages.find((m) => m.id === "msg_wsandroid")?.workstream, "ws_android")
        assert.strictEqual(messages.find((m) => m.id === "msg_lift1rm")?.workstream, "ws_charts")

        const sent = yield* app.SendMessage({
          projectId: lift,
          text: "Only if it doesn't slow down iPhone",
          workstream: "ws_android" as WorkstreamId
        })
        assert.strictEqual(sent.workstream, "ws_android")
        const stray = yield* app.SendMessage({
          projectId: lift,
          text: "Thanks",
          workstream: "ws_gone" as WorkstreamId
        })
        assert.notProperty(stray, "workstream")
        yield* TestClock.adjust("30 seconds")
        const after = (yield* app.ListMessages({ projectId: lift })).messages
        const replies = after.filter((m) => m._tag === "Text" && m.from === "agent" && m.text.startsWith("Noted."))
        assert.sameMembers(
          replies.map((m) => String(m.workstream)),
          ["ws_android", "undefined"]
        )

        yield* backend.scenario("workstreams-waiting")
        const waiting = (yield* app.ListMessages({ projectId: lift })).messages
        const sound = waiting.find((m) => m.id === "msg_wssound")
        assert.strictEqual(sound?._tag === "Question" ? sound.state._tag : undefined, "Open")
        assert.isTrue((yield* app.ListOpenAsks()).some((a) => a.message.id === "msg_wssound"))
      })
    )
  )

  it.effect("signs out when the API no longer accepts the session", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const session = yield* Session
        const app = yield* AppClient
        const signedIn = Option.getOrThrow(yield* SubscriptionRef.get(session.current))
        yield* session.signIn({ ...signedIn, token: Redacted.make("expired") })
        const error = yield* Effect.flip(app.ListProjects())
        assert.strictEqual(error._tag, "Unauthorized")
        assert.isTrue(Option.isNone(yield* session.token))
      })
    )
  )

  it.effect("shows a message this build can't decode as the neutral row", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        yield* (yield* FakeBackend).scenario("unsupported-message")
        const { messages } = yield* app.ListMessages({ projectId: cabin })
        const row = messages.find((m) => m.id === "msg_unsupported")
        assert.strictEqual(row?._tag, "Text")
        assert.strictEqual(row?._tag === "Text" ? row.text : undefined, unsupportedText)
      })
    )
  )

  it.effect("puts the agent's note in each of the mock's states, with now and Home's line from it", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const backend = yield* FakeBackend
        const states = yield* ProjectStates
        for (const state of Fx.NoteStates) {
          yield* backend.scenario(`note-${state}`)
          const scene = Fx.notes[state]
          const shown = yield* states.state(scene.projectId).pipe(
            Stream.filterMap((s) =>
              Option.isSome(s) && s.value.status.note !== undefined ? Result.succeed(s.value) : Result.failVoid
            ),
            Stream.take(1),
            Stream.runHead,
            Effect.map(Option.getOrThrow)
          )
          const note = shown.status.note!
          assert.strictEqual(note.line, scene.note.line, state)
          assert.deepStrictEqual(
            note.blocks.map((b) => b._tag),
            scene.note.blocks.map((b) => b._tag),
            state
          )
          assert.strictEqual(shown.status.now, scene.note.line, state)
          const row = (yield* app.ListProjects()).find((p) => p.project.id === scene.projectId)
          assert.strictEqual(row?.project.headline, scene.note.line, state)
          // Every ask stands for a question or access request that's open in this world.
          for (const block of note.blocks)
            if (block._tag === "Ask") {
              const asked = shown.messages.find((m) => m.id === block.messageId)
              assert.strictEqual(asked && asked._tag !== "Text" ? asked.state._tag : undefined, "Open", state)
            }
          if (state === "workstreams")
            assert.isAtLeast(shown.status.workstreams?.filter((w) => w.state === "active").length ?? 0, 2)
          if (state === "paused") assert.isDefined(shown.status.pausedUntil)
          if (state === "shipped-tweak") assert.strictEqual(shown.status.phase, "live")
        }
      })
    )
  )

  it.effect("stalls the next write past the timeout, then lets the retry through", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        yield* (yield* FakeBackend).scenario("stall-next-write")
        const send = app.SendMessage({ projectId: cabin, text: "Weekends only" }).pipe(withWriteTimeout)
        const stalled = yield* Effect.forkChild(send)
        yield* TestClock.adjust(writeTimeout)
        const failure = yield* Effect.flip(Fiber.join(stalled))
        assert.strictEqual(failure._tag, "RequestTimedOut")
        const sent = yield* send
        assert.strictEqual(sent._tag === "Text" ? sent.text : undefined, "Weekends only")
      })
    )
  )

  it.effect("an answer goes out at once, and Home's row counts one fewer", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const answers = yield* Answers
        const app = yield* AppClient
        const cabinAsks = Effect.map(app.ListProjects(), (all) => all.find((s) => s.project.id === cabin)?.openAsks)
        assert.strictEqual(yield* cabinAsks, 3)
        const answered = yield* answers.answerNow({
          projectId: cabin,
          messageId: cabinRule,
          answer: { _tag: "Choice", option: "First to ask" }
        })
        assert.strictEqual(answered.state._tag, "Answered")
        assert.strictEqual(yield* cabinAsks, 2)
      })
    )
  )

  it.effect("rejects an option the question doesn't have", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const answers = yield* Answers
        const failure = yield* Effect.flip(
          answers.answerNow({ projectId: cabin, messageId: cabinRule, answer: { _tag: "Choice", option: "Coin toss" } })
        )
        assert.include(failure.message, "isn't one of the options")
      })
    )
  )

  it.effect("folds the live stream into project state, then the agent's reply", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const states = yield* ProjectStates
        const answers = yield* Answers
        const seen: Array<string> = []
        const fiber = yield* states.state(cabin).pipe(
          Stream.filter(Option.isSome),
          Stream.map((state) => state.value),
          Stream.tap((state) =>
            Effect.sync(() => {
              const rule = state.messages.find((m) => m.id === cabinRule)
              seen.push(
                `${rule?._tag === "Question" ? rule.state._tag : "?"}:${state.messages.length}:${state.working}`
              )
            })
          ),
          Stream.runDrain,
          Effect.forkChild
        )
        yield* TestClock.adjust("10 millis")
        yield* answers.answerNow({
          projectId: cabin,
          messageId: cabinRule,
          answer: { _tag: "Choice", option: "First to ask" }
        })
        yield* TestClock.adjust("5 seconds")
        yield* Fiber.interrupt(fiber)
        assert.strictEqual(seen[0], "Open:5:false")
        assert.include(seen, "Answered:5:true")
        assert.strictEqual(seen[seen.length - 1], "Answered:6:false")
      })
    )
  )

  it.effect("a new idea becomes a project whose agent asks its first question and pushes it", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const backend = yield* FakeBackend
        const pushes = yield* backend.pushes.pipe(Stream.take(1), Stream.runCollect, Effect.forkChild)
        yield* TestClock.adjust("10 millis")
        const project = yield* app.CreateProject({ idea: "A tiny app that tracks which plants need water" })
        assert.strictEqual(project.phase, "new")
        yield* TestClock.adjust("7 seconds")
        const asks = yield* app.ListOpenAsks()
        const question = asks.find((a) => a.project.id === project.id)
        assert.strictEqual(question?.project.title, "Tiny Tracks")
        const [push] = yield* Fiber.join(pushes)
        assert.strictEqual(push?.data._tag, "OpenMessage")
        assert.strictEqual(push?.category, "question")
      })
    )
  )

  it.effect("the session survives a restart and the device id is stable", () =>
    Effect.gen(function* () {
      const storage = yield* Layer.build(SecureStorage.layerMemory())
      const launch = Effect.gen(function* () {
        return yield* Session
      }).pipe(Effect.provide(Session.layer.pipe(Layer.provide(Layer.succeedContext(storage)))))
      const first = yield* launch
      yield* first.signIn({ token: Redacted.make("tok"), user: Fx.user })
      const second = yield* launch
      assert.strictEqual(second.deviceId, first.deviceId)
      const restored = Option.getOrUndefined(yield* SubscriptionRef.get(second.current))
      assert.strictEqual(restored?.user.email, "ada@example.com")
      assert.strictEqual(restored && Redacted.value(restored.token), "tok")
      yield* second.signOut
      assert.isTrue(Option.isNone(yield* SubscriptionRef.get((yield* launch).current)))
    }).pipe(Effect.scoped)
  )
})

describe("the agent's presence in fixtures (A+B+C)", () => {
  const recipe = "prj_recipescaler" as ProjectId

  it.effect("a message to a sleeping project: Sent, starting and Seen, working, then the reply and Done for now", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const states = yield* ProjectStates
        // The plans are fetched again when a turn ends: one the provider turned away shows as stopped at once.
        let plansFetched = 0
        const unregister = (yield* Reactivity.Reactivity).registerUnsafe(["connections"], () => void plansFetched++)
        const seen: Array<string> = []
        const fiber = yield* states.state(recipe).pipe(
          Stream.filter(Option.isSome),
          Stream.map((state) => state.value),
          Stream.tap((state) =>
            Effect.gen(function* () {
              const now = DateTime.makeUnsafe(yield* Clock.currentTimeMillis)
              const presence = presenceOf({
                activity: state.activity,
                working: state.working,
                pausedUntil: state.status.pausedUntil,
                now
              })
              const row = chatRowOf(presence, state.messages, now)
              const receipt = receiptOf(state.messages, state.activity)
              const step = `${presence._tag}|${row?._tag ?? "-"}|${receipt ? (receipt.seen ? "Seen" : "Sent") : "-"}`
              if (seen.at(-1) !== step) seen.push(step)
            })
          ),
          Stream.runDrain,
          Effect.forkChild
        )
        yield* TestClock.adjust("10 millis")
        yield* app.SendMessage({
          projectId: recipe,
          text: "Metric too, please",
          requestId: RequestId.make(randomUuid())
        })
        yield* TestClock.adjust("10 seconds")
        yield* Fiber.interrupt(fiber)
        assert.deepStrictEqual(seen, [
          "Asleep|-|Seen",
          "Asleep|Sent|Sent",
          "Starting|Starting|Sent",
          "Starting|Starting|Seen",
          "Working|Working|Seen",
          "Awake|Done|Seen"
        ])
        unregister()
        assert.strictEqual(plansFetched, 1)
        const [home] = (yield* app.ListProjects()).filter((s) => s.project.id === recipe)
        assert.strictEqual(home?.activity?.state, "idle")
      })
    )
  )

  it.effect("the header's usage starts from the fetch, then follows each turn's Usage event and the scenarios", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const usages = yield* ProjectUsages
        const backend = yield* FakeBackend
        const lift = Fx.liftLog.id
        const seen: Array<string> = []
        const fiber = yield* usages.glance(lift).pipe(
          Stream.tap((glance) => Effect.sync(() => seen.push(usageRow(glance).line))),
          Stream.runDrain,
          Effect.forkChild
        )
        yield* TestClock.adjust("10 millis")
        assert.deepStrictEqual(seen, ["Usage and limits", "4% of your ChatGPT week"])
        const sheet = yield* usages.sheet(lift)
        assert.strictEqual(sheet.weekly?.projectPercent, 4)
        assert.deepStrictEqual(
          sheet.projects.map((p) => [p.title, p.sharePercent]),
          [
            ["Recipe Scaler", 19],
            ["Lift Log", 4],
            ["Cabin", 3],
            ["Morning Brief", 2]
          ]
        )

        yield* app.SendMessage({ projectId: lift, text: "Add a rest timer", requestId: RequestId.make(randomUuid()) })
        yield* TestClock.adjust("10 seconds")
        const after = yield* usages.sheet(lift)
        assert.isAbove(after.weekly?.projectPercent ?? 0, 4)
        assert.isAbove(after.week.tokens ?? 0, sheet.week.tokens ?? 0)

        yield* backend.scenario("usage-near-limit")
        yield* TestClock.adjust("10 millis")
        yield* backend.scenario("usage-none")
        yield* TestClock.adjust("10 millis")
        yield* Fiber.interrupt(fiber)
        assert.deepStrictEqual(seen.slice(-2), ["8% of your ChatGPT week left", "Usage and limits"])
        const none = yield* usages.sheet(lift)
        assert.isUndefined(none.weekly)
        assert.isUndefined(none.week.tokens)
      })
    )
  )

  it.effect("Settings' plan card follows the same usage world, and the profile hint shows only near the limit", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const accounts = yield* AccountUsages
        const backend = yield* FakeBackend
        const plan = yield* accounts.plan("chatgpt")
        assert.strictEqual(plan?.plan, "ChatGPT Pro")
        assert.strictEqual(plan?.weekly?.usedPercent, 38)
        assert.strictEqual(plan?.weekly?.dreamPercent, 28)
        assert.strictEqual(plan?.outsideDreamPercent, 10)
        assert.deepStrictEqual(
          plan?.projects.map((p) => p.title),
          ["Recipe Scaler", "Lift Log", "Cabin", "Morning Brief"]
        )
        // No Claude subscription in the sample world.
        assert.isUndefined(yield* accounts.plan("claude"))
        assert.isFalse(profileHint(yield* app.ListModelConnections()))

        yield* backend.scenario("usage-near-limit")
        const near = yield* accounts.plan("chatgpt")
        assert.strictEqual(near?.weekly?.usedPercent, 92)
        const connections = yield* app.ListModelConnections()
        assert.strictEqual(connections[0]?.usage?.weekly?.usedPercent, 92)
        assert.isTrue(profileHint(connections))

        yield* backend.scenario("usage-none")
        const none = yield* accounts.plan("chatgpt")
        assert.isUndefined(none?.weekly)
        assert.deepStrictEqual(none?.projects, [])
      })
    )
  )

  it.effect("every stage of the mock's scenario is a scenario", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const backend = yield* FakeBackend
        const liftRow = Effect.map(app.ListProjects(), (rows) => rows.find((s) => s.project.slug === "lift-log"))
        for (const [scenario, state] of [
          ["activity-sent", "idle"],
          ["activity-starting", "starting"],
          ["activity-working", "working"],
          ["activity-done", "idle"]
        ] as const) {
          yield* backend.scenario(scenario)
          assert.strictEqual((yield* liftRow)?.activity?.state, state, scenario)
        }
        yield* backend.scenario("activity-home")
        const rows = yield* app.ListProjects()
        assert.isDefined(rows.find((s) => s.project.slug === "recipe-scaler")?.pausedUntil)
        assert.isDefined(rows.find((s) => s.project.slug === "morning-brief")?.activity?.nextWakeAt)
        yield* backend.scenario("activity-new-idea")
        const fresh = (yield* app.ListProjects()).find((s) => s.project.id === "prj_newidea")
        assert.strictEqual(fresh?.activity?.state, "starting")
      })
    )
  )
})

describe("renaming projects", () => {
  it("tidies what they typed to one line of 40 characters, and skips a name that's empty or unchanged", () => {
    assert.strictEqual(projectTitleInput("  Arabic   podcast\nfrom Anki ", "Cabin"), "Arabic podcast from Anki")
    assert.strictEqual(projectTitleInput("x".repeat(45), "Cabin"), "x".repeat(40))
    assert.strictEqual(projectTitleInput(`${"y".repeat(39)} z`, "Cabin"), "y".repeat(39))
    assert.strictEqual(projectTitleInput(" \n ", "Cabin"), undefined)
    assert.strictEqual(projectTitleInput(" Cabin ", "Cabin"), undefined)
  })

  it.effect("the open project shows the new name, Home's row follows, and the name is theirs", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const states = yield* ProjectStates
        const titles: Array<string> = []
        const fiber = yield* states.state(cabin).pipe(
          Stream.filter(Option.isSome),
          Stream.tap((state) => Effect.sync(() => titles.push(state.value.project.title))),
          Stream.runDrain,
          Effect.forkChild
        )
        yield* TestClock.adjust("10 millis")
        const renamed = yield* renameProject({ projectId: cabin, title: "  Lake house  " })
        assert.strictEqual(renamed.title, "Lake house")
        assert.strictEqual(renamed.titleBy, "person")
        assert.isDefined(renamed.titledAt)
        yield* TestClock.adjust("10 millis")
        yield* Fiber.interrupt(fiber)
        assert.strictEqual(titles[0], "Cabin")
        assert.strictEqual(titles[titles.length - 1], "Lake house")
        const row = (yield* app.ListProjects()).find((r) => r.project.id === cabin)
        assert.strictEqual(row?.project.title, "Lake house")
        assert.strictEqual(row?.project.titleBy, "person")
      })
    )
  )

  it.effect("a name the API can't take fails with what to change, and an unknown project with NotFound", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const empty = yield* Effect.flip(renameProject({ projectId: cabin, title: "   " }))
        assert.strictEqual(empty._tag, "InvalidRequest")
        if (empty._tag === "InvalidRequest") assert.strictEqual(empty.message, "The name is empty.")
        const long = yield* Effect.flip(renameProject({ projectId: cabin, title: "z".repeat(41) }))
        assert.strictEqual(long._tag, "InvalidRequest")
        if (long._tag === "InvalidRequest") assert.include(long.message, "40 at most")
        const twoLines = yield* Effect.flip(renameProject({ projectId: cabin, title: "Lake\nhouse" }))
        assert.strictEqual(twoLines._tag, "InvalidRequest")
        const missing = yield* Effect.flip(renameProject({ projectId: "prj_nope" as ProjectId, title: "Anything" }))
        assert.strictEqual(missing._tag, "NotFound")
        const row = (yield* app.ListProjects()).find((r) => r.project.id === cabin)
        assert.strictEqual(row?.project.title, "Cabin")
      })
    )
  )

  it.effect("placeholder-title: a project still under Dream's words of the idea, first on Home", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        yield* (yield* FakeBackend).scenario("placeholder-title")
        const [first] = yield* (yield* AppClient).ListProjects()
        assert.strictEqual(first?.project.title, "Something to show up in Apple podcasts")
        assert.strictEqual(first?.project.titleBy, "dream")
        const renamed = yield* renameProject({ projectId: first!.project.id, title: "Arabic dialogues" })
        assert.strictEqual(renamed.titleBy, "person")
      })
    )
  )
})

describe("archiving and deleting projects", () => {
  const recipe = "prj_recipescaler" as ProjectId

  it.effect("archiving hides a project at once, lists it as archived, and Undo brings it back as it was", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const archive = yield* ProjectArchive
        const titles = Effect.map(app.ListProjects(), (rows) => rows.map((row) => row.project.title))
        const archived = yield* archive.archive(recipe)
        assert.strictEqual(archived.project.title, "Recipe Scaler")
        assert.isTrue((yield* SubscriptionRef.get(archive.hidden)).has(recipe))
        assert.deepStrictEqual(yield* titles, ["Lift Log", "Morning Brief", "Cabin"])
        assert.notInclude(
          (yield* app.ListOpenAsks()).map((ask) => ask.message.id),
          "msg_recipewho" as MessageId
        )
        assert.deepStrictEqual(
          (yield* app.ListArchivedProjects()).map((row) => row.project.id),
          [recipe]
        )
        const restored = yield* archive.restore(recipe)
        assert.strictEqual(restored.openAsks, 1)
        assert.isFalse((yield* SubscriptionRef.get(archive.hidden)).has(recipe))
        assert.deepStrictEqual(yield* titles, ["Lift Log", "Morning Brief", "Cabin", "Recipe Scaler"])
        assert.deepStrictEqual(yield* app.ListArchivedProjects(), [])
      })
    )
  )

  it.effect("a failed archive puts the project back on Home", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const archive = yield* ProjectArchive
        const error = yield* Effect.flip(archive.archive("prj_nope" as ProjectId))
        assert.strictEqual(error._tag, "NotFound")
        assert.isFalse((yield* SubscriptionRef.get(archive.hidden)).has("prj_nope" as ProjectId))
      })
    )
  )

  it.effect("deleting removes it everywhere, its file keys too, and deleting it again is fine", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const archive = yield* ProjectArchive
        const brief = "prj_morningbrief" as ProjectId
        yield* app.SubmitKeyAccess({
          projectId: brief,
          messageId: "msg_brieftelegram" as MessageId,
          key: Redacted.make("123:abc")
        })
        yield* archive.remove(brief)
        yield* archive.remove(brief)
        assert.notInclude(
          (yield* app.ListProjects()).map((row) => row.project.id),
          brief
        )
        assert.isTrue(
          (yield* app.ListIntegrations()).every(
            (integration) => !(integration.access._tag === "File" && integration.access.projectId === brief)
          )
        )
        assert.strictEqual((yield* Effect.flip(app.GetLiveUrl({ projectId: brief })))._tag, "NotFound")
      })
    )
  )
  it.effect(
    "Settings' scenarios: every kind of service, a week Dream hasn't seen, and plans signing in or paused",
    () =>
      run(
        Effect.gen(function* () {
          yield* signIn
          const app = yield* AppClient
          const accounts = yield* AccountUsages
          const backend = yield* FakeBackend
          const now = yield* DateTime.now
          const rowsOf = Effect.gen(function* () {
            const connections = yield* app.ListModelConnections()
            return connections.map((c) => planRow(c, undefined, now).value)
          })

          yield* backend.scenario("services")
          const services = yield* app.ListIntegrations()
          assert.deepStrictEqual(
            services.map((i) => [i.label, serviceRow(i).value]),
            [
              ["Gmail", "All projects"],
              ["OpenAI", "All projects"],
              ["Telegram", "One project"],
              ["Apple Developer", "All projects"]
            ]
          )

          yield* backend.scenario("week-unknown")
          const chatgpt = (yield* app.ListModelConnections()).find((c) => c.provider === "chatgpt")
          assert.isUndefined(chatgpt?.usage)
          const plan = yield* accounts.plan("chatgpt")
          assert.isUndefined(plan?.weekly)
          assert.strictEqual(chatgpt && planRow(chatgpt, plan, now).value, "Connected")

          yield* backend.scenario("reset")
          yield* backend.scenario("plan-limited")
          assert.match((yield* rowsOf)[0] ?? "", /^Paused until /)
          yield* backend.scenario("plan-expired")
          assert.deepStrictEqual((yield* rowsOf).slice(-1), ["Sign-in expired"])
          yield* backend.scenario("plan-pending")
          assert.deepStrictEqual((yield* rowsOf).slice(-1), ["Finishing sign-in"])
        })
      )
  )
})
