import type {
  AccountUsage,
  ModelConnection,
  ModelConnectionId,
  ProjectId,
  ProjectUsage,
  ProjectUsageGlance
} from "@dream/domain"
import * as Fx from "@dream/domain/fixtures"
import { assert, describe, it } from "@effect/vitest"
import { DateTime, Effect, Layer, Redacted } from "effect"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import { AccountUsages } from "../src/data/AccountUsages.ts"
import { AppClient, type AppRpcClient } from "../src/data/AppClient.ts"
import { makeAppLayer } from "../src/data/AppLayer.ts"
import { ProjectUsages } from "../src/data/ProjectUsages.ts"
import { SecureStorage } from "../src/data/SecureStorage.ts"
import { Session } from "../src/data/Session.ts"
import { FakeBackend, type Scenario } from "../src/fake/FakeBackend.ts"
import {
  latestGlance,
  limitsView,
  parseLimit,
  percentLabel,
  planCard,
  profileHint,
  usageAttention,
  projectSettings,
  withLimit
} from "../src/data/usage.ts"

const la = "America/Los_Angeles"
const now = Fx.liftLogUsage.observedAt

const glance = (weekly: ProjectUsageGlance["weekly"], iso = "2026-11-04T22:10:00Z"): ProjectUsageGlance => ({
  provider: "chatgpt",
  billing: "subscription",
  ...(weekly ? { weekly } : {}),
  observedAt: DateTime.makeUnsafe(iso)
})

describe("usageAttention", () => {
  it("is calm without the week, and with room left in it", () => {
    assert.isFalse(usageAttention(undefined, undefined))
    assert.isFalse(usageAttention(glance(undefined), undefined))
    assert.isFalse(usageAttention(glance({ usedPercent: 84, projectPercent: 31 }), undefined))
  })

  it("needs a look near the end of the week, or while a limit they set holds the project", () => {
    assert.isTrue(usageAttention(glance({ usedPercent: 92, projectPercent: 31 }), undefined))
    assert.isTrue(usageAttention(glance({ usedPercent: 40, projectPercent: 25 }), { limit: "project", percent: 25 }))
    assert.isTrue(usageAttention(undefined, { limit: "planLeft", percent: 10 }))
  })
})

describe("percentLabel", () => {
  it("a share too small to round reads <1%, never 0%", () => {
    assert.strictEqual(percentLabel(0), "<1%")
    assert.strictEqual(percentLabel(3.6), "4%")
  })
})

describe("latestGlance", () => {
  it("keeps the newer, and a tie goes to what just arrived", () => {
    const older = glance({ usedPercent: 38, projectPercent: 4 }, "2026-11-04T22:00:00Z")
    const newer = glance(undefined, "2026-11-04T22:10:00Z")
    assert.strictEqual(latestGlance(older, newer), newer)
    assert.strictEqual(latestGlance(newer, older), newer)
    assert.strictEqual(latestGlance(undefined, older), older)
    assert.strictEqual(latestGlance(older, undefined), older)
    const same = glance({ usedPercent: 40, projectPercent: 5 }, "2026-11-04T22:00:00Z")
    assert.strictEqual(latestGlance(older, same), same)
  })
})

describe("projectSettings", () => {
  const resets = DateTime.makeUnsafe("2026-11-09T16:00:00Z")
  const chatgpt = (usage?: ModelConnection["usage"]): ModelConnection => ({
    id: "mcn_chatgpt" as ModelConnectionId,
    provider: "chatgpt",
    status: "connected",
    ...(usage ? { usage } : {})
  })
  const claude = (weeklyUsed?: number, limited = false): ModelConnection => ({
    id: "mcn_claude" as ModelConnectionId,
    provider: "claude",
    status: "connected",
    usage: {
      provider: "claude",
      ...(weeklyUsed === undefined ? {} : { weekly: { usedPercent: weeklyUsed } }),
      ...(limited ? { limitedUntil: { window: "fiveHour" as const, until: DateTime.add(now, { hours: 1 }) } } : {}),
      observedAt: now
    }
  })
  const codex = { harness: "codex" } as const
  const settings = (
    usage: ProjectUsage,
    connections: ReadonlyArray<ModelConnection> = [chatgpt()],
    project: Parameters<typeof projectSettings>[1] = codex
  ) => projectSettings(usage, project, connections, now, la)
  const week = (usedPercent: number, projectPercent: number) => ({ usedPercent, projectPercent, resetsAt: resets })

  it("says what this project used of the week and the session, and nothing plan-wide", () => {
    const view = settings(Fx.liftLogUsage)
    assert.match(view.used, /^This project has used 4% of your ChatGPT week( and \S+ of this five-hour session)?\.$/)
    assert.isUndefined(view.alert)
    assert.deepStrictEqual(view.limits, { value: "None", need: false })
    // One plan, nothing to move: no Plan row.
    assert.isUndefined(view.plan)
    const both = settings({ ...Fx.liftLogUsage, fiveHourWindow: week(40, 12) })
    assert.strictEqual(both.used, "This project has used 4% of your ChatGPT week and 12% of this five-hour session.")
  })

  it("says Dream doesn't know when the week isn't known, or reset since it was read", () => {
    const { weekly: _, fiveHourWindow: __, ...rest } = Fx.liftLogUsage
    const unknown = "Dream doesn’t know yet how much of your ChatGPT week this project has used."
    assert.strictEqual(settings(rest).used, unknown)
    const reset = {
      ...rest,
      weekWindow: { usedPercent: 0, projectPercent: 0, resetSinceReading: DateTime.subtract(now, { hours: 1 }) }
    }
    assert.strictEqual(settings(reset).used, unknown)
    assert.strictEqual(
      settings({ ...rest, billing: "apiKey" }).used,
      "It runs on an API key, so there’s no weekly limit to share."
    )
  })

  it("answers the Limits row with what's set", () => {
    const limits = (l: ProjectUsage["limits"]) =>
      settings({ ...Fx.liftLogUsage, ...(l ? { limits: l } : {}) }).limits.value
    assert.strictEqual(limits({ projectWeekPercent: 25 }), "Up to 25%")
    assert.strictEqual(limits({ planLeftPercent: 10 }), "Stops at 10% left")
    assert.strictEqual(limits({ projectWeekPercent: 25, planLeftPercent: 10 }), "Two set")
  })

  it("has a Plan row with both plans connected, naming the one it runs on", () => {
    assert.deepStrictEqual(settings(Fx.liftLogUsage, [chatgpt(), claude(38)]).plan, {
      value: "ChatGPT",
      need: false,
      busy: false
    })
  })

  it("near the end of the week, says so in amber, and the Plan row says the other plan has room", () => {
    const view = settings({ ...Fx.liftLogUsage, weekly: week(92, 31) }, [chatgpt(), claude(38)])
    assert.strictEqual(
      view.alert,
      "Your ChatGPT week is nearly used up. If it runs out, this project pauses until Mon 8:00 AM, then picks up on its own."
    )
    assert.strictEqual(view.plan?.note, "Your Claude plan has 62% of its week left.")
  })

  it("says nothing of the other plan's room when Dream doesn't know it, or when there's none", () => {
    const near: ProjectUsage = { ...Fx.liftLogUsage, weekly: week(92, 31) }
    assert.isUndefined(settings(near, [chatgpt(), claude()]).plan?.note)
    assert.isUndefined(settings(near, [chatgpt(), claude(90)]).plan?.note)
    assert.isUndefined(settings(near, [chatgpt(), claude(10, true)]).plan?.note)
    assert.isUndefined(settings(Fx.liftLogUsage, [chatgpt(), claude(38)]).plan?.note)
  })

  it("paused at a limit they set, says so and the way out, and the Limits row is amber", () => {
    const paused: ProjectUsage = {
      ...Fx.liftLogUsage,
      weekly: week(70, 25),
      weekWindow: week(70, 25),
      limits: { projectWeekPercent: 25, planLeftPercent: 10 },
      limitReached: { limit: "project", percent: 25 }
    }
    assert.strictEqual(
      settings(paused).alert,
      "Paused at its 25% limit. It picks up when you raise or clear the limit, or when your week resets Mon 8:00 AM."
    )
    assert.deepStrictEqual(settings(paused).limits, { value: "Paused at 25%", need: true })
    const floor = settings({ ...paused, limitReached: { limit: "planLeft", percent: 10 } })
    assert.match(floor.alert ?? "", /^Paused to keep 10% of your week free\. It picks up when you lower or clear/)
    assert.deepStrictEqual(floor.limits, { value: "Paused at 10% left", need: true })
  })

  it("says the plan paused it, and when it picks up", () => {
    const until = DateTime.makeUnsafe("2026-11-05T00:10:00Z")
    const limited = chatgpt({
      provider: "chatgpt",
      fiveHour: { usedPercent: 100, resetsAt: until },
      limitedUntil: { window: "fiveHour", until },
      observedAt: now
    })
    const usage: ProjectUsage = { ...Fx.liftLogUsage, weekly: week(36, 0.3) }
    const view = settings(usage, [limited, claude(38)])
    assert.strictEqual(view.alert, "Paused until 4:10 PM: your five hours ran out. It picks up on its own then.")
    // It picks up on its own soon: no move offered.
    assert.isUndefined(view.plan?.note)
    assert.isUndefined(projectSettings(usage, codex, [limited], DateTime.add(until, { minutes: 1 }), la).alert)
    const weekOut = chatgpt({ provider: "chatgpt", limitedUntil: { window: "weekly", until: resets }, observedAt: now })
    const out = settings({ ...Fx.liftLogUsage, weekly: week(100, 31) }, [weekOut, claude(38)])
    assert.strictEqual(out.alert, "Paused until Mon 8:00 AM: your ChatGPT week ran out. It picks up on its own then.")
    assert.strictEqual(out.plan?.note, "Your Claude plan has 62% of its week left.")
  })

  it("while a move waits, the Plan row says so with a spinner; after one failed, in amber", () => {
    const at = DateTime.subtract(now, { minutes: 3 })
    const moving = settings(Fx.liftLogUsage, [chatgpt(), claude(38)], {
      harness: "codex",
      planSwitch: { from: "chatgpt", to: "claude", state: "waiting", requestedAt: at }
    })
    assert.deepStrictEqual(moving.plan, { value: "Moving to Claude", need: false, busy: true })
    const failed = settings(Fx.liftLogUsage, [chatgpt()], {
      harness: "codex",
      planSwitch: { from: "chatgpt", to: "claude", state: "failed", requestedAt: at, endedAt: at }
    })
    // Even with the other plan gone since, the row stays to say what happened.
    assert.deepStrictEqual(failed.plan, { value: "Didn’t move", need: true, busy: false })
  })
})

describe("limitsView", () => {
  it("shows each limit with where the project stands, and which one paused it", () => {
    const usage: ProjectUsage = {
      ...Fx.liftLogUsage,
      weekly: { usedPercent: 70, projectPercent: 25 },
      limits: { projectWeekPercent: 25, planLeftPercent: 10 },
      limitReached: { limit: "project", percent: 25 }
    }
    assert.deepStrictEqual(limitsView(usage), {
      project: { value: 25, note: "About 25% used so far", reached: true },
      planLeft: { value: 10, note: "30% left now", reached: false }
    })
    assert.deepStrictEqual(limitsView(Fx.liftLogUsage), {
      project: { value: undefined, reached: false },
      planLeft: { value: undefined, reached: false }
    })
  })

  it("without the week, still shows the limits, without notes", () => {
    const { weekly: _, ...rest } = Fx.liftLogUsage
    assert.deepStrictEqual(limitsView({ ...rest, limits: { planLeftPercent: 20 } }).planLeft, {
      value: 20,
      reached: false
    })
  })
})

describe("limit fields", () => {
  it("take whole percents from 1 to 99, and clear on anything else", () => {
    assert.deepStrictEqual(["25", " 7%", "", "0", "00", "99"].map(parseLimit), [
      25,
      7,
      undefined,
      undefined,
      undefined,
      99
    ])
  })

  it("change one limit and keep the other", () => {
    assert.deepStrictEqual(withLimit({ planLeftPercent: 10 }, "project", 30), {
      planLeftPercent: 10,
      projectWeekPercent: 30
    })
    assert.deepStrictEqual(withLimit({ planLeftPercent: 10, projectWeekPercent: 30 }, "planLeft", undefined), {
      projectWeekPercent: 30
    })
  })
})

describe("Settings' plan card", () => {
  const connection = (
    usage: ModelConnection["usage"],
    status: ModelConnection["status"] = "connected"
  ): ModelConnection => ({
    id: "mc_chatgpt" as ModelConnectionId,
    provider: "chatgpt",
    status,
    ...(usage ? { usage } : {})
  })
  const near: AccountUsage = {
    ...Fx.accountUsage,
    weekly: { usedPercent: 92, dreamPercent: 78, resetsAt: DateTime.makeUnsafe("2026-11-09T16:00:00Z") }
  }

  it("reads like the mock: what's left, both windows with all projects in white, every project and Outside Dream", () => {
    const card = planCard(connection(Fx.usage), Fx.accountUsage, now, la)
    assert.strictEqual(card.title, "ChatGPT Pro")
    assert.strictEqual(card.detail, "62% of this week left")
    assert.isFalse(card.nearLimit)
    assert.isUndefined(card.callout)
    assert.deepStrictEqual(
      card.windows.map((w) => [w.label, w.used, w.resets, w.focus, w.nearLimit]),
      [
        ["5 hours", "41% used", "resets 3:40 PM", 0.3, false],
        ["Week", "38% used", "resets Mon 12:00 AM", 0.28, false]
      ]
    )
    assert.closeTo(card.windows[1]?.others ?? 0, 0.1, 1e-9)
    assert.deepStrictEqual(
      card.projects.map((p) => [p.title, p.share, p.current, p.outside]),
      [
        ["Recipe Scaler", "19%", false, false],
        ["Lift Log", "4%", false, false],
        ["Cabin", "3%", false, false],
        ["Morning Brief", "2%", false, false],
        ["Outside Dream", "10%", false, true]
      ]
    )
    assert.strictEqual(card.projects[0]?.bar, 1)
    assert.strictEqual(card.footnote, "Shares are estimates.")
  })

  it("near the limit: amber, and says what's left until when", () => {
    const card = planCard(connection(Fx.usage), near, now, la)
    assert.isTrue(card.nearLimit)
    assert.strictEqual(card.detail, "8% of this week left")
    assert.strictEqual(card.callout?.left, "8% of your week is left")
    assert.match(card.callout?.rest ?? "", /^, until Mon 8:00 AM\./)
  })

  it("without GetAccountUsage, shows the connection's own windows all grey, and no shares", () => {
    const card = planCard(connection(Fx.usage), undefined, now, la)
    assert.strictEqual(card.detail, "62% of this week left")
    assert.deepStrictEqual(
      card.windows.map((w) => [w.label, w.focus, w.others]),
      [
        ["5 hours", 0, 0.41],
        ["Week", 0, 0.38]
      ]
    )
    assert.deepStrictEqual(card.projects, [])
    assert.isUndefined(card.footnote)
    // Nothing known at all: just connected.
    const bare = planCard(connection(undefined), undefined, now, la)
    assert.deepStrictEqual([bare.title, bare.detail, bare.windows], ["ChatGPT", "Connected", []])
  })

  it("puts the deleted projects together in one row, after the others and before Outside Dream", () => {
    const gone = (id: string, sharePercent: number) => ({
      projectId: id as ProjectId,
      title: "Deleted project",
      sharePercent
    })
    const account: AccountUsage = {
      ...Fx.accountUsage,
      projects: [Fx.accountUsage.projects[0]!, gone("prj_gone1", 14), gone("prj_gone2", 0.3)],
      outsideDreamPercent: 6
    }
    const card = planCard(connection(Fx.usage), account, now, la)
    assert.deepStrictEqual(
      card.projects.map((p) => [p.key, p.title, p.share, p.bar]),
      [
        [Fx.accountUsage.projects[0]!.projectId, Fx.accountUsage.projects[0]!.title, "19%", 1],
        ["deleted", "Deleted projects", "14%", 14.3 / 19],
        ["outside", "Outside Dream", "6%", 6 / 19]
      ]
    )
    const one = planCard(connection(Fx.usage), { ...account, projects: [gone("prj_gone1", 2)] }, now, la)
    assert.deepStrictEqual(
      one.projects.map((p) => p.title),
      ["Deleted project", "Outside Dream"]
    )
  })

  it("says when it's paused at a limit, in amber", () => {
    const limited = {
      ...Fx.usage,
      limitedUntil: { window: "fiveHour" as const, until: DateTime.makeUnsafe("2026-11-04T23:40:00Z") }
    }
    const card = planCard(connection(limited), Fx.accountUsage, now, la)
    assert.strictEqual(card.detail, "paused until 3:40 PM")
    assert.isTrue(card.nearLimit)
  })

  it("puts the amber dot on Home's profile button only near the limit", () => {
    assert.isFalse(profileHint([connection(Fx.usage)]))
    assert.isFalse(profileHint([connection(undefined)]))
    const heavy = { ...Fx.usage, weekly: { usedPercent: 92 } }
    assert.isTrue(profileHint([connection(heavy)]))
    assert.isFalse(profileHint([connection(heavy, "expired")]))
  })

  it.effect("an API from before GetAccountUsage leaves the card without shares instead of failing", () =>
    Effect.gen(function* () {
      const usages = yield* AccountUsages
      assert.isUndefined(yield* usages.plan("chatgpt"))
    }).pipe(
      Effect.provide(
        AccountUsages.layer.pipe(
          Layer.provide(
            // The RPC server answers a request it doesn't know with a defect.
            Layer.succeed(AppClient, {
              GetAccountUsage: () => Effect.die("Unknown request tag: GetAccountUsage")
            } as unknown as AppRpcClient)
          )
        )
      )
    )
  )
})

describe("the settings sheet in the fixtures world", () => {
  const appLayer = makeAppLayer(
    { apiUrl: "https://dream.test", backend: "fixtures" },
    { storage: SecureStorage.layerMemory(), webSocket: Socket.layerWebSocketConstructorGlobal, fetch: globalThis.fetch }
  ).pipe(Layer.provideMerge(Reactivity.layer))
  const signIn = Effect.gen(function* () {
    const app = yield* AppClient
    const session = yield* Session
    const result = yield* app.DevSignIn({ email: "ada@example.com", secret: Redacted.make("fixtures") })
    yield* session.signIn({ token: result.sessionToken, user: result.user })
  })
  // The fixtures backend is in the app's layer when it's built for fixtures, which its type can't say.
  const run = <A, E>(effect: Effect.Effect<A, E, any>) => effect.pipe(Effect.provide(appLayer)) as Effect.Effect<A, E>
  const sheetIn = (...scenarios: ReadonlyArray<Scenario>) =>
    Effect.gen(function* () {
      const backend = yield* FakeBackend
      for (const scenario of ["reset", ...scenarios] as const) yield* backend.scenario(scenario)
      const app = yield* AppClient
      const usage = yield* (yield* ProjectUsages).sheet(Fx.liftLog.id)
      const connections = yield* app.ListModelConnections()
      const project = (yield* app.ListProjects()).find((p) => p.project.id === Fx.liftLog.id)?.project
      return projectSettings(usage, project ?? { harness: "codex" }, connections, yield* DateTime.now)
    })

  it.effect("reaches every state the sheet has", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const normal = yield* sheetIn()
        assert.match(normal.used, /^This project has used \S+ of your ChatGPT week/)
        assert.isUndefined(normal.alert)
        assert.isUndefined(normal.plan)

        assert.strictEqual((yield* sheetIn("two-plans")).plan?.value, "ChatGPT")

        const near = yield* sheetIn("usage-near-limit", "two-plans")
        assert.match(near.alert ?? "", /^Your ChatGPT week is nearly used up\./)
        assert.strictEqual(near.plan?.note, "Your Claude plan has 62% of its week left.")

        const paused = yield* sheetIn("usage-limit")
        assert.match(paused.alert ?? "", /^Paused at its \d+% limit\./)
        assert.isTrue(paused.limits.need)

        const five = yield* sheetIn("plan-limited", "paused")
        assert.match(five.alert ?? "", /^Paused until .*: your five hours ran out\./)

        const weekOut = yield* sheetIn("usage-near-limit", "two-plans", "plan-week-out")
        assert.match(weekOut.alert ?? "", /your ChatGPT week ran out\. It picks up on its own then\.$/)

        assert.isTrue((yield* sheetIn("two-plans", "plan-moving")).plan?.busy)
        assert.isTrue((yield* sheetIn("two-plans", "plan-move-failed")).plan?.need)
        assert.match((yield* sheetIn("usage-none")).used, /^Dream doesn’t know yet/)
      })
    )
  )
})
