import { ProjectLog } from "../src/Log.ts"
import { Machine } from "../src/Machine.ts"
import { existsSync, readFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { assert, describe, it } from "@effect/vitest"
import {
  AgentEvent,
  type Attachment,
  DaemonEnv,
  EventId,
  type MediaId,
  NotePresence,
  type TurnUsage,
  type WakeId
} from "@dream/domain"
import { Clock, Context, DateTime, Deferred, Duration, Effect, Layer, Option, Queue, Ref } from "effect"
import { FetchHttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { Agent, agentOnly, backoff, staleFor } from "../src/Agent.ts"
import { Progress } from "../src/progress/Progress.ts"
import { Summarizer } from "../src/progress/Summarizer.ts"
import { Api, type Report } from "../src/Api.ts"
import { Attachments } from "../src/Attachments.ts"
import type * as Background from "../src/harness/Background.ts"
import { Harness, type HarnessError, type TurnResult, TurnOutcome } from "../src/harness/Harness.ts"
import type { TurnHandlers } from "../src/harness/Turn.ts"
import { Hold } from "../src/Hold.ts"
import { Inbox } from "../src/Inbox.ts"
import { Outreach } from "../src/Outreach.ts"
import { noSelfCheck, Published } from "../src/Published.ts"
import { baseLayer, tempDir, usageReset, userMessage } from "./support.ts"

type Script = (prompt: string, handlers: TurnHandlers) => Effect.Effect<TurnResult, HarnessError>

const completed = (progressed = true): TurnResult => ({ outcome: TurnOutcome.Completed(), usage: {}, progressed })
const saying = (finalText: string): TurnResult => ({ ...completed(), finalText })

/** The agent with a scripted harness and every other service a fake, with its state in `dir`. */
const agentLayer = (
  dir: string,
  turns: Queue.Queue<Script>,
  log: Ref.Ref<ReadonlyArray<string>>,
  reports: Ref.Ref<ReadonlyArray<Report>>
) =>
  Agent.layer.pipe(
    Layer.provideMerge(Progress.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        Summarizer.modelFree,
        Harness.layerTest({ turns, log }),
        Api.layerTest(reports),
        Outreach.layer,
        Published.layerNone,
        Attachments.layerNone
      )
    ),
    Layer.provideMerge(Layer.mergeAll(Inbox.layer, Hold.layer, Machine.layerNone)),
    Layer.provideMerge(ProjectLog.layer),
    Layer.provideMerge(baseLayer(dir))
  )

const setup = (
  options: {
    readonly steerable?: boolean
    readonly published?: Layer.Layer<Published>
    /** The real attachment copier against this API, rooted at `dir`; none by default. */
    readonly attachments?: { readonly apiUrl: string; readonly dir: string }
    /** Background work the harness found stopped when dreamd started. */
    readonly stopped?: Background.Stopped
  } = {}
) =>
  Effect.gen(function* () {
    const turns = yield* Queue.unbounded<Script>()
    const log = yield* Ref.make<ReadonlyArray<string>>([])
    const reports = yield* Ref.make<ReadonlyArray<Report>>([])
    const layer = Agent.layer.pipe(
      Layer.provideMerge(Progress.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          Summarizer.modelFree,
          Harness.layerTest({
            turns,
            log,
            ...(options.steerable === undefined ? {} : { steerable: options.steerable }),
            ...(options.stopped === undefined ? {} : { stopped: options.stopped })
          }),
          Api.layerTest(reports),
          Outreach.layer,
          options.published ?? Published.layerNone,
          options.attachments === undefined
            ? Attachments.layerNone
            : Attachments.layer.pipe(Layer.provide(FetchHttpClient.layer))
        )
      ),
      Layer.provideMerge(Layer.mergeAll(Inbox.layer, Hold.layer, Machine.layerNone)),
      Layer.provideMerge(ProjectLog.layer),
      Layer.provideMerge(
        options.attachments === undefined
          ? baseLayer(tempDir())
          : baseLayer(options.attachments.dir, { [DaemonEnv.apiUrl]: options.attachments.apiUrl })
      )
    )
    const context = yield* Layer.build(layer)
    const inbox = Context.get(context, Inbox)
    const agent = Context.get(context, Agent)
    const outreach = Context.get(context, Outreach)
    const hold = Context.get(context, Hold)
    yield* Effect.forkScoped(agent.run)
    /** Wait until the scripted harness has recorded `n` entries. */
    const logged = (n: number) =>
      Effect.gen(function* () {
        while ((yield* Ref.get(log)).length < n) yield* Effect.yieldNow
        return yield* Ref.get(log)
      })
    const idle = Effect.gen(function* () {
      while (true) {
        const status = yield* agent.status
        if (status.turn === "idle") return
        yield* Effect.yieldNow
      }
    })
    /** Wait for the turn to be reported finished, then return what the person got. */
    const sent = Effect.gen(function* () {
      while (!(yield* Ref.get(reports)).some((report) => report._tag === "Turn" && report.state === "finished")) {
        yield* Effect.yieldNow
      }
      return (yield* Ref.get(reports)).filter((report) => report._tag === "Question" || report._tag === "Message")
    })
    return { turns, log, reports, inbox, agent, outreach, hold, logged, idle, sent }
  })

describe("Agent", () => {
  it.effect("runs a turn with what was queued and reports it", () =>
    Effect.gen(function* () {
      const { turns, inbox, logged, reports, idle } = yield* setup()
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(1, "Make the charts bigger")], "America/Los_Angeles")
      const [entry] = yield* logged(1)
      assert.include(entry, "What woke you:")
      assert.include(entry, "> Make the charts bigger")
      assert.include(entry, "(America/Los_Angeles)")
      yield* idle
      while ((yield* Ref.get(reports)).length < 2) yield* Effect.yieldNow
      assert.deepStrictEqual(
        (yield* Ref.get(reports)).map((report) =>
          report._tag === "Turn" ? `${report.state} ${report.eventIds}` : "usage"
        ),
        ["started evt_1", "finished evt_1"]
      )
      assert.strictEqual((yield* inbox.state).entries.length, 0)
    }).pipe(Effect.scoped)
  )

  it.effect("tells the agent while the project still has Dream's placeholder name, and once they renamed it", () =>
    Effect.gen(function* () {
      const { turns, inbox, logged, idle } = yield* setup()
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(1, "Make it daily")], undefined, {
        title: "Something to show up in Apple podcasts",
        by: "dream"
      })
      const [first] = yield* logged(1)
      assert.include(first, 'The project is still called "Something to show up in Apple podcasts"')
      assert.include(first, "`dream status --title`")
      assert.isTrue(first!.indexOf("still called") < first!.indexOf("What woke you:"))
      yield* idle
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(2, "Thanks")], undefined, {
        title: "Anki podcast",
        by: "person",
        at: DateTime.nowUnsafe()
      })
      const [, second] = yield* logged(2)
      assert.include(second, 'They renamed the project "Anki podcast" since your last turn.')
      assert.notInclude(second, "still called")
    }).pipe(Effect.scoped)
  )

  it.effect("tells the agent what's above Chat while it hasn't written a note, until it writes one", () =>
    Effect.gen(function* () {
      const { turns, inbox, logged, idle, hold } = yield* setup()
      const unwritten = NotePresence.cases.Unwritten.make({ now: "Daily at 4:30 AM; today's is out" })
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(1, "Is it working?")], undefined, undefined, unwritten)
      const [first] = yield* logged(1)
      assert.include(first, `your \`dream status --now\` sentence, "Daily at 4:30 AM; today's is out".`)
      assert.isTrue(first!.indexOf("haven't written a note") < first!.indexOf("What woke you:"))
      yield* idle
      // A delivery made before the agent wrote its note doesn't bring the sentence back on the next turn.
      yield* hold.set(true)
      yield* inbox.deliver([userMessage(2, "Thanks")], undefined, undefined, unwritten)
      yield* inbox.noteWritten
      yield* hold.set(false)
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      const [, second] = yield* logged(2)
      assert.notInclude(second, "haven't written a note")
      assert.deepStrictEqual((yield* inbox.state).note, { _tag: "Written" })
    }).pipe(Effect.scoped)
  )

  it.effect("starts nothing while a usage limit holds the project, and picks up what waited once it's over", () =>
    Effect.gen(function* () {
      const { turns, inbox, logged, hold, agent } = yield* setup()
      yield* hold.set(true)
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(1, "Make the charts bigger")])
      for (let i = 0; i < 50; i++) yield* Effect.yieldNow
      assert.deepStrictEqual(yield* agent.status, { turn: "idle", queued: 1 })
      yield* hold.set(false)
      const [entry] = yield* logged(1)
      assert.include(entry, "> Make the charts bigger")
    }).pipe(Effect.scoped)
  )

  it.effect("reports what a turn used when it finishes, failed or not", () =>
    Effect.gen(function* () {
      const { turns, inbox, reports, idle } = yield* setup()
      const used: TurnUsage = {
        tokens: { input: 203, cacheRead: 320_000, cacheWrite: 32_000, output: 3_020 },
        costUsd: 0.5,
        subagents: "included"
      }
      yield* Queue.offer(turns, () =>
        Effect.succeed({ ...completed(), outcome: TurnOutcome.Failed({ message: "crashed" }), turnUsage: used })
      )
      yield* inbox.deliver([userMessage(1)])
      yield* idle
      while ((yield* Ref.get(reports)).filter((report) => report._tag === "Turn").length < 2) yield* Effect.yieldNow
      const [started, finished] = (yield* Ref.get(reports)).filter((report) => report._tag === "Turn")
      assert.isUndefined(started?._tag === "Turn" ? started.usage : "missing")
      assert.deepStrictEqual(finished?._tag === "Turn" ? finished.usage : undefined, used)
    }).pipe(Effect.scoped)
  )

  it.effect("looks at the published URL after a completed turn", () =>
    Effect.gen(function* () {
      const checks = yield* Ref.make(0)
      const { turns, inbox, idle, reports } = yield* setup({
        published: Layer.succeed(Published, {
          port: Effect.succeed(Option.none()),
          noted: () => Effect.void,
          checkAfterTurn: Ref.update(checks, (n) => n + 1),
          selfCheck: Effect.succeed(noSelfCheck)
        })
      })
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(1)])
      while ((yield* Ref.get(checks)) === 0) yield* Effect.yieldNow
      yield* idle
      assert.isTrue((yield* Ref.get(reports)).some((report) => report._tag === "Turn" && report.state === "finished"))
      assert.strictEqual(yield* Ref.get(checks), 1)
    })
  )

  it.effect("hands events that arrive mid-turn to the running turn", () =>
    Effect.gen(function* () {
      const { turns, inbox, logged, reports, idle } = yield* setup()
      const release = yield* Deferred.make<void>()
      yield* Queue.offer(turns, () => Deferred.await(release).pipe(Effect.as(completed())))
      yield* inbox.deliver([userMessage(1)])
      yield* logged(1)
      yield* inbox.deliver([userMessage(2, "Also dark mode")])
      const log = yield* logged(2)
      assert.include(log[1], "steer: ")
      assert.include(log[1], "This arrived while you were working:")
      assert.include(log[1], "> Also dark mode")
      yield* Deferred.succeed(release, undefined)
      yield* idle
      while (!(yield* Ref.get(reports)).some((report) => report._tag === "Turn" && report.state === "finished")) {
        yield* Effect.yieldNow
      }
      const finished = (yield* Ref.get(reports)).find((report) => report._tag === "Turn" && report.state === "finished")
      assert.deepStrictEqual<ReadonlyArray<string>>(finished?._tag === "Turn" ? finished.eventIds : [], [
        "evt_1",
        "evt_2"
      ])
      assert.strictEqual((yield* inbox.state).entries.length, 0)
    }).pipe(Effect.scoped)
  )

  it.effect("starts another turn when the running one can't take new events", () =>
    Effect.gen(function* () {
      const { turns, inbox, logged } = yield* setup({ steerable: false })
      const release = yield* Deferred.make<void>()
      yield* Queue.offer(turns, () => Deferred.await(release).pipe(Effect.as(completed())))
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(1)])
      yield* logged(1)
      yield* inbox.deliver([userMessage(2, "Also dark mode")])
      yield* Deferred.succeed(release, undefined)
      const log = yield* logged(2)
      assert.include(log[1], "turn: ")
      assert.include(log[1], "> Also dark mode")
    }).pipe(Effect.scoped)
  )

  it.effect("retries a turn that failed before doing anything, after a backoff", () =>
    Effect.gen(function* () {
      const { turns, inbox, log, logged } = yield* setup()
      yield* Queue.offer(turns, () =>
        Effect.succeed({ outcome: TurnOutcome.Failed({ message: "401" }), usage: {}, progressed: false })
      )
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(1, "hello")])
      yield* logged(1)
      // The loop sleeps for the backoff after recording the failure; move the clock until it has.
      while ((yield* Ref.get(log)).length < 2) {
        yield* TestClock.adjust("1 second")
        yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 2)))
      }
      assert.isAtLeast(yield* Clock.currentTimeMillis, Duration.toMillis(backoff(1)))
      assert.include((yield* Ref.get(log))[1], "> hello")
    }).pipe(Effect.scoped)
  )

  it.effect("reports the turn's first usage reading as soon as the harness has it", () =>
    Effect.gen(function* () {
      const { turns, inbox, reports, sent } = yield* setup()
      const midTurn = yield* Deferred.make<void>()
      const resetsAt = DateTime.add(yield* DateTime.now, { days: 4 })
      yield* Queue.offer(turns, (_prompt, handlers) =>
        Effect.gen(function* () {
          yield* handlers.firstUsage?.({ weekly: { usedPercent: 32, resetsAt } }) ?? Effect.void
          yield* Deferred.await(midTurn)
          return { ...completed(), usage: { weekly: { usedPercent: 33, resetsAt } } }
        })
      )
      yield* inbox.deliver([userMessage(1, "make it weekly")])
      while (!(yield* Ref.get(reports)).some((report) => report._tag === "Usage")) yield* Effect.yieldNow
      const early = (yield* Ref.get(reports)).filter((report) => report._tag === "Usage" || report._tag === "Turn")
      // Started, then the reading, while the turn still runs.
      assert.deepStrictEqual(
        early.map((report) => (report._tag === "Turn" ? report.state : report.usage.weekly?.usedPercent)),
        ["started", 32]
      )
      yield* Deferred.succeed(midTurn, undefined)
      yield* sent
      const usages = (yield* Ref.get(reports)).flatMap((report) =>
        report._tag === "Usage" ? [report.usage.weekly?.usedPercent] : []
      )
      assert.deepStrictEqual(usages, [32, 33])
    }).pipe(Effect.scoped)
  )

  it.effect(
    "opens the next turn's prompt with what the last one used, and drops it after a turn that used nothing",
    () =>
      Effect.gen(function* () {
        const { turns, inbox, logged, idle } = yield* setup()
        const resetsAt = DateTime.add(yield* DateTime.now, { days: 4 })
        yield* Queue.offer(turns, (_prompt, handlers) =>
          Effect.gen(function* () {
            yield* handlers.firstUsage?.({ weekly: { usedPercent: 49, resetsAt } }) ?? Effect.void
            return {
              ...completed(),
              usage: { weekly: { usedPercent: 52, resetsAt } },
              spend: {
                priced: true,
                sessions: [
                  { own: true, steps: 40, peakContext: 180_000, cost: 3, recached: 0 },
                  {
                    own: false,
                    description: "Build the app",
                    model: "sonnet",
                    effort: "high",
                    steps: 120,
                    peakContext: 240_000,
                    cost: 9,
                    recached: 0
                  }
                ]
              }
            }
          })
        )
        yield* Queue.offer(turns, () => Effect.succeed(completed()))
        yield* Queue.offer(turns, () => Effect.succeed(completed()))
        yield* inbox.deliver([userMessage(1)])
        yield* logged(1)
        yield* idle
        yield* inbox.deliver([userMessage(2)])
        const [first, second] = yield* logged(2)
        assert.notInclude(first, "Your last turn")
        assert.include(second, "and came to about $12 at API prices.")
        assert.include(second, "Their weekly window went from 49% to 52% while it ran")
        assert.include(second, 'Subagents: "Build the app" (sonnet, high) 75%, 120 steps, up to 240k.')
        yield* idle
        yield* inbox.deliver([userMessage(3)])
        const [, , third] = yield* logged(3)
        assert.notInclude(third, "Your last turn")
      }).pipe(Effect.scoped)
  )

  it.effect("stops at a usage limit and waits for the reset", () =>
    Effect.gen(function* () {
      const { turns, inbox, log, logged, reports } = yield* setup()
      const until = DateTime.add(yield* DateTime.now, { hours: 2 })
      yield* Queue.offer(turns, () =>
        Effect.succeed({
          outcome: TurnOutcome.Failed({ message: "limit" }),
          usage: { fiveHour: { usedPercent: 100 }, limit: { window: "fiveHour" as const, until } },
          progressed: false
        })
      )
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(1, "first, never handled")])
      yield* logged(1)
      while (!(yield* Ref.get(reports)).some((report) => report._tag === "Usage")) yield* Effect.yieldNow
      const usage = (yield* Ref.get(reports)).find((report) => report._tag === "Usage")
      assert.strictEqual(
        usage?._tag === "Usage" && usage.usage.limitedUntil && DateTime.formatIso(usage.usage.limitedUntil.until),
        DateTime.formatIso(until)
      )

      // A message during the limit waits…
      yield* inbox.deliver([userMessage(2, "still there?")])
      yield* TestClock.adjust("1 hour")
      assert.strictEqual((yield* Ref.get(log)).length, 1)
      // …until the reset arrives.
      yield* inbox.deliver([usageReset(3)])
      const after = yield* logged(2)
      assert.include(after[1], "> first, never handled")
      assert.include(after[1], "> still there?")
      assert.include(after[1], "Their five-hour usage window has reset.")
    }).pipe(Effect.scoped)
  )

  it.effect("stops trying when the provider turns the plan away, and goes on once the plan is back", () =>
    Effect.gen(function* () {
      const { turns, inbox, log, logged, reports, idle } = yield* setup()
      const refusal = {
        problem: "plan" as const,
        message: "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus."
      }
      yield* Queue.offer(turns, () =>
        Effect.succeed({
          outcome: TurnOutcome.Failed({ message: refusal.message }),
          usage: {},
          progressed: false,
          refused: refusal
        })
      )
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(1, "the idea")])
      yield* logged(1)
      while (!(yield* Ref.get(reports)).some((r) => r._tag === "Turn" && r.state === "finished")) {
        yield* Effect.yieldNow
      }
      const finished = (yield* Ref.get(reports)).find((r) => r._tag === "Turn" && r.state === "finished")
      assert.deepStrictEqual(finished?._tag === "Turn" ? finished.refused : undefined, refusal)
      assert.isFalse(
        (yield* Ref.get(reports)).some((r) => r._tag === "Usage"),
        "a refusal is no usage limit"
      )

      // No backoff and no retry: the idea waits, uncounted, however long.
      yield* idle
      yield* TestClock.adjust("2 hours")
      assert.strictEqual((yield* Ref.get(log)).length, 1)
      const waiting = (yield* inbox.state).entries
      assert.deepStrictEqual(
        waiting.map((entry) => [entry.event.id, entry.state, entry.attempts]),
        [["evt_1", "queued", 0]]
      )

      // Dream says the plan works again: the next turn has both.
      yield* inbox.deliver([
        AgentEvent.cases.PlanReconnected.make({
          id: EventId.make("evt_2"),
          at: yield* DateTime.now,
          provider: "chatgpt",
          problem: "plan",
          since: yield* DateTime.now
        })
      ])
      const after = yield* logged(2)
      assert.include(after[1], "> the idea")
      assert.include(after[1], "They've connected ChatGPT again")
    }).pipe(Effect.scoped)
  )

  it.effect("keeps holding after a restart, and lets a message from them through", () =>
    Effect.gen(function* () {
      const dir = tempDir()
      const refused = (): TurnResult => ({
        outcome: TurnOutcome.Failed({ message: "unexpected status 401 Unauthorized" }),
        usage: {},
        progressed: false,
        refused: { problem: "signIn", message: "unexpected status 401 Unauthorized" }
      })
      const first = yield* Effect.scoped(
        Effect.gen(function* () {
          const turns = yield* Queue.unbounded<Script>()
          const log = yield* Ref.make<ReadonlyArray<string>>([])
          const reports = yield* Ref.make<ReadonlyArray<Report>>([])
          const context = yield* Layer.build(agentLayer(dir, turns, log, reports))
          yield* Queue.offer(turns, () => Effect.succeed(refused()))
          yield* Context.get(context, Inbox).deliver([userMessage(1, "the idea")])
          yield* Effect.forkScoped(Context.get(context, Agent).run)
          while (!existsSync(join(dir, "state", "plan-refused.json"))) {
            yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 2)))
          }
          return yield* Ref.get(log)
        })
      )
      assert.strictEqual(first.length, 1)

      // dreamd starts again (a refresh): the idea is still held.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const turns = yield* Queue.unbounded<Script>()
          const log = yield* Ref.make<ReadonlyArray<string>>([])
          const reports = yield* Ref.make<ReadonlyArray<Report>>([])
          const context = yield* Layer.build(agentLayer(dir, turns, log, reports))
          yield* Queue.offer(turns, () => Effect.succeed(completed()))
          yield* Effect.forkScoped(Context.get(context, Agent).run)
          yield* TestClock.adjust("1 hour")
          for (let i = 0; i < 20; i++) yield* Effect.yieldNow
          assert.strictEqual((yield* Ref.get(log)).length, 0)
          // An older Worker never sends `PlanReconnected`; a new message from them is worth trying again for.
          yield* Context.get(context, Inbox).deliver([userMessage(2, "any news?")])
          while ((yield* Ref.get(log)).length < 1) yield* Effect.yieldNow
          const prompt = (yield* Ref.get(log))[0]
          assert.include(prompt, "> the idea")
          assert.include(prompt, "> any news?")
          assert.isFalse(existsSync(join(dir, "state", "plan-refused.json")))
        })
      )
    })
  )

  describe("when the agent talks where the person can't see", () => {
    it.effect("posts the final text of a turn that sent nothing, once", () =>
      Effect.gen(function* () {
        const { turns, inbox, sent } = yield* setup()
        yield* Queue.offer(turns, () => Effect.succeed(saying("  What's the priority — fast or polished?\n")))
        yield* inbox.deliver([userMessage(1, "Build me a band site")])
        assert.deepStrictEqual(yield* sent, [{ _tag: "Message", text: "What's the priority — fast or polished?" }])
      }).pipe(Effect.scoped)
    )

    it.effect("leaves the final text alone when the turn sent them something", () =>
      Effect.gen(function* () {
        const { turns, inbox, outreach, sent } = yield* setup()
        yield* Queue.offer(turns, () =>
          // `dream message` went through the CLI socket during the turn.
          outreach.record(["SendMessage"]).pipe(Effect.as(saying("I've sent them the plan.")))
        )
        yield* inbox.deliver([userMessage(1)])
        assert.deepStrictEqual(yield* sent, [])
      }).pipe(Effect.scoped)
    )

    it.effect("doesn't count calls that don't reach the person", () =>
      Effect.gen(function* () {
        const { turns, inbox, outreach, sent } = yield* setup()
        yield* Queue.offer(turns, () =>
          outreach.record(["ListWakes", "GetStatus"]).pipe(Effect.as(saying("Here's what's scheduled.")))
        )
        yield* inbox.deliver([userMessage(1)])
        assert.deepStrictEqual(yield* sent, [{ _tag: "Message", text: "Here's what's scheduled." }])
      }).pipe(Effect.scoped)
    )

    it.effect("doesn't post for turns only the agent's own doings started", () =>
      Effect.gen(function* () {
        const { turns, inbox, reports, sent } = yield* setup()
        const at = DateTime.makeUnsafe("2026-11-05T10:00:00Z")
        const agentOnly: ReadonlyArray<AgentEvent> = [
          AgentEvent.cases.Alert.make({ id: "evt_a" as EventId, at, reason: "scraper threw" }),
          AgentEvent.cases.PublishedUrlBroken.make({
            id: "evt_b" as EventId,
            at,
            url: "https://lift-log-x7k2.omer.build",
            port: 5173,
            facts: "Loaded it from this sandbox in Chromium: 403 text/plain"
          }),
          AgentEvent.cases.WakeDue.make({
            id: "evt_c" as EventId,
            at,
            wakeId: "wak_1" as WakeId,
            why: "check the scraper",
            run: { command: "node scrape.js", result: { exitCode: 1, outputTail: "Error" } }
          })
        ]
        yield* Queue.offer(turns, () => Effect.succeed(saying("Fixed the host check; it answers 200 now.")))
        yield* inbox.deliver(agentOnly)
        assert.deepStrictEqual(yield* sent, [])
        // One thing they did among them is enough to keep the safety net.
        yield* Ref.set(reports, [])
        yield* Queue.offer(turns, () => Effect.succeed(saying("The charts are bigger now.")))
        yield* inbox.deliver([
          AgentEvent.cases.Alert.make({ id: "evt_d" as EventId, at, reason: "again" }),
          userMessage(1, "Bigger charts?")
        ])
        assert.deepStrictEqual(yield* sent, [{ _tag: "Message", text: "The charts are bigger now." }])
      }).pipe(Effect.scoped)
    )

    it.effect("skips empty and boilerplate final text", () =>
      Effect.gen(function* () {
        const { turns, inbox, reports, sent } = yield* setup()
        yield* Queue.offer(turns, () => Effect.succeed(saying("No response requested.")))
        yield* inbox.deliver([userMessage(1)])
        assert.deepStrictEqual(yield* sent, [])
        yield* Ref.set(reports, [])
        yield* Queue.offer(turns, () => Effect.succeed(saying("  \n")))
        yield* inbox.deliver([userMessage(2)])
        assert.deepStrictEqual(yield* sent, [])
      }).pipe(Effect.scoped)
    )

    it.effect("doesn't post the text of a turn that failed", () =>
      Effect.gen(function* () {
        const { turns, inbox, sent } = yield* setup()
        yield* Queue.offer(turns, () =>
          Effect.succeed({ ...saying("Halfway through the"), outcome: TurnOutcome.Failed({ message: "crashed" }) })
        )
        yield* inbox.deliver([userMessage(1)])
        assert.deepStrictEqual(yield* sent, [])
      }).pipe(Effect.scoped)
    )

    it.effect("sends questions asked through the harness, and they count as reaching the person", () =>
      Effect.gen(function* () {
        const { turns, inbox, sent } = yield* setup()
        const outcome = yield* Deferred.make<unknown>()
        yield* Queue.offer(turns, (_, handlers) =>
          handlers.ask({ question: "Fast or polished?", options: ["Fast", "Polished"], why: "Priority" }).pipe(
            Effect.flatMap((result) => Deferred.succeed(outcome, result)),
            Effect.as(saying("I asked them about the priority."))
          )
        )
        yield* inbox.deliver([userMessage(1)])
        assert.deepStrictEqual(yield* sent, [
          {
            _tag: "Question",
            question: { question: "Fast or polished?", options: ["Fast", "Polished"], why: "Priority" }
          }
        ])
        assert.deepStrictEqual(yield* Deferred.await(outcome), { _tag: "Sent", messageId: "msg_2" })
      }).pipe(Effect.scoped)
    )
  })
})

describe("Agent with attachments", () => {
  const photoBytes = new Uint8Array([0xff, 0xd8, 0xff, 9, 9, 9])
  const photo: Attachment = {
    id: "med_photo" as MediaId,
    name: "IMG_0042.jpg",
    contentType: "image/jpeg",
    sizeBytes: photoBytes.length
  }
  const gone: Attachment = { id: "med_gone" as MediaId, name: "menu.pdf", contentType: "application/pdf", sizeBytes: 4 }

  /** A Worker serving one attachment to the project token; it counts what it was asked for. */
  const worker = Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ readonly url: string; readonly asked: Array<string>; readonly server: Server }>((resolve) => {
          const asked: Array<string> = []
          const server = createServer((request, response) => {
            asked.push(`${request.url} ${request.headers.authorization}`)
            if (
              request.url === "/sandbox/attachments/med_photo" &&
              request.headers.authorization === "Bearer project-token"
            ) {
              response.writeHead(200, { "content-type": "image/jpeg" }).end(photoBytes)
            } else response.writeHead(404).end("Not found.")
          }).listen(0, "127.0.0.1", () =>
            resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked, server })
          )
        })
    ),
    ({ server }) => Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve())))
  )

  it.live(
    "copies them into the sandbox before the turn, and names where they are",
    () =>
      Effect.gen(function* () {
        const api = yield* worker
        const dir = tempDir()
        const { turns, inbox, log } = yield* setup({ attachments: { apiUrl: api.url, dir } })
        // Waits with real sleeps, so the HTTP server gets to answer.
        const logged = (n: number) =>
          Effect.gen(function* () {
            while ((yield* Ref.get(log)).length < n) yield* Effect.sleep("20 millis")
            return yield* Ref.get(log)
          })
        yield* Queue.offer(turns, () => Effect.succeed(completed()))
        yield* inbox.deliver([{ ...userMessage(1, "The whiteboard and the menu"), attachments: [photo, gone] }])
        const [prompt] = yield* logged(1)
        const landed = join(dir, ".dream", "attachments", "msg_1", "IMG_0042.jpg")
        assert.deepStrictEqual(new Uint8Array(readFileSync(landed)), photoBytes)
        assert.include(prompt, "They attached 2 files:")
        assert.include(prompt, "- /home/user/.dream/attachments/msg_1/IMG_0042.jpg (photo, 6 bytes)")
        assert.include(prompt, "- menu.pdf (application/pdf, 4 bytes), which Dream couldn't copy into the sandbox")
        assert.isFalse(existsSync(join(dir, ".dream", "attachments", "msg_1", "menu.pdf")))

        // A later turn with the same message doesn't fetch what's already there.
        const before = api.asked.filter((line) => line.includes("med_photo")).length
        yield* Queue.offer(turns, () => Effect.succeed(completed()))
        yield* inbox.deliver([{ ...userMessage(2, "again"), messageId: "msg_1" as never, attachments: [photo] }])
        yield* logged(2)
        assert.strictEqual(api.asked.filter((line) => line.includes("med_photo")).length, before)
      }).pipe(Effect.scoped),
    20_000
  )
})

describe("Agent, when background work stops before it reports back", () => {
  const research: Background.Task = { id: "a1", kind: "subagent", description: "Check CarPlay support" }

  it.effect("wakes the agent with what stopped, and the next turn's prompt says so", () =>
    Effect.gen(function* () {
      const { turns, inbox, logged, idle } = yield* setup()
      yield* Queue.offer(turns, () =>
        Effect.succeed({ ...completed(), backgroundStopped: { reason: "ended", tasks: [research] } })
      )
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(1, "Plan the app")])
      const [, second] = yield* logged(2)
      assert.include(second, "Your last turn ended another way while background work was still running")
      assert.include(second, "- subagent: Check CarPlay support")
      yield* idle
      assert.strictEqual((yield* inbox.state).entries.length, 0)
    }).pipe(Effect.scoped)
  )

  it.effect("tells the agent at startup about work that stopped before dreamd started", () =>
    Effect.gen(function* () {
      const { turns, logged } = yield* setup({ stopped: { reason: "earlier", tasks: [research] } })
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      const [first] = yield* logged(1)
      assert.include(first, "When your last turn ended, the background work you'd started was stopped with it")
      assert.include(first, "- subagent: Check CarPlay support")
    }).pipe(Effect.scoped)
  )

  it.effect("holds the news when a turn started by it is stopped past a limit again, for the next turn", () =>
    Effect.gen(function* () {
      const { turns, inbox, logged, idle, log } = yield* setup()
      const server: Background.Task = { id: "b1", kind: "command", description: "Start the dev server" }
      const limited = { ...completed(), backgroundStopped: { reason: "quiet", tasks: [server], minutes: 45 } } as const
      yield* Queue.offer(turns, () => Effect.succeed(limited))
      yield* Queue.offer(turns, () => Effect.succeed(limited))
      yield* Queue.offer(turns, () => Effect.succeed(completed()))
      yield* inbox.deliver([userMessage(1, "Show me the app")])
      yield* logged(2)
      yield* idle
      // The second stop isn't a wake of its own.
      yield* TestClock.adjust(Duration.minutes(5))
      assert.strictEqual((yield* Ref.get(log)).length, 2)
      assert.strictEqual((yield* inbox.state).entries.length, 0)
      yield* inbox.deliver([userMessage(2, "Any news?")])
      const [, , third] = yield* logged(3)
      assert.include(third, "> Any news?")
      assert.include(third, "showed no sign of progress, so Dream stopped it")
      assert.include(third, "- command: Start the dev server")
    }).pipe(Effect.scoped)
  )
})

describe("a handoff asked of another harness", () => {
  it("is stale once the project has moved, and only then", () => {
    const asked = AgentEvent.cases.PlanSwitching.make({
      id: EventId.make("evt_handoff"),
      at: DateTime.makeUnsafe("2026-11-10T15:00:00Z"),
      from: "claude-code",
      to: "codex",
      handoff: "/home/user/.dream/handoffs/x.md"
    })
    assert.isTrue(staleFor("codex")(asked))
    assert.isFalse(staleFor("claude-code")(asked))
    assert.isTrue(agentOnly(asked))
  })
})
