/**
 * When the provider turns a project's turns away on its plan (a subscription that ended, a sign-in it no longer
 * takes; dreamd's `harness/Refusal.ts` tells them apart from failures that pass, and says so with `ReportTurn`'s
 * `refused`), no turn will run however often it's tried. So:
 *
 *   - the plan's connection stops counting as connected (`Connections.refuseModel`): every project of theirs on it
 *     waits for it like a removed plan (`deliverOnce`), their phone shows it as not working in Settings, the plan's
 *     page and Home, and a new idea goes to their other plan;
 *   - the project that found out tells them, once, with what to do (`Notifier.alertProject`), and keeps the refusal
 *     (`Singletons.planRefused`) while dreamd holds what it has;
 *   - once the plan is connected again (`CredentialsChanged`), the agent hears `PlanReconnected`, which starts the
 *     turn that waited, and the notification is withdrawn.
 *
 * A refusal from a turn that started before they connected the plan again changes nothing on the new connection,
 * and the agent hears at once that the plan is back.
 */
import { AgentEvent, type ModelProvider, type PlanProblem, type PlanRefusal, providerOf } from "@dream/domain"
import { Context, DateTime, Effect, Layer, Option } from "effect"
import { Connections } from "../db/Connections.ts"
import { newEventId, newNotificationId } from "../lib/Ids.ts"
import { Core } from "./Core.ts"
import { Notifier } from "./Notifier.ts"
import { ProjectLog } from "./ProjectLog.ts"
import { Singletons, Store } from "./Store.ts"

const planName = (provider: ModelProvider) => (provider === "chatgpt" ? "ChatGPT" : "Claude")
const harnessName = (provider: ModelProvider) => (provider === "chatgpt" ? "Codex" : "Claude Code")
const otherPlan = (provider: ModelProvider): ModelProvider => (provider === "chatgpt" ? "claude" : "chatgpt")

/** What their phone says when a plan stops working: what happened, in the provider's terms, and what to do. */
export const refusalNotice = (provider: ModelProvider, problem: PlanProblem, otherConnected: boolean): string => {
  const name = planName(provider)
  const what =
    problem === "plan"
      ? `${name} says your plan no longer includes ${harnessName(provider)}, which this project runs on, so it’s paused.`
      : `${name} stopped accepting your sign-in, so this project is paused.`
  const next = problem === "plan" ? ` Once your plan is renewed, connect ${name} again` : ` Connect ${name} again`
  const or = otherConnected ? `, or move the project to ${planName(otherPlan(provider))}.` : "."
  return `${what}${next}${or} Nothing is lost.`
}

export class PlanRefusals extends Context.Service<
  PlanRefusals,
  {
    /** A turn on the project's plan was turned away; `turnStartedAt` is when that turn started. */
    readonly refused: (refusal: PlanRefusal, turnStartedAt: DateTime.Utc | undefined) => Effect.Effect<void>
    /** Their credentials changed: if the plan that turned the project away is connected again, the agent hears so. */
    readonly reconnected: Effect.Effect<void>
  }
>()("@dream/api/project/PlanRefusals") {
  static readonly layer = Layer.effect(
    PlanRefusals,
    Effect.gen(function* () {
      const core = yield* Core
      const store = yield* Store
      const connections = yield* Connections
      const notifier = yield* Notifier
      const projectLog = yield* ProjectLog

      const reconnected = Effect.gen(function* () {
        const record = yield* store.getSingleton(...Singletons.planRefused)
        if (Option.isNone(record)) return
        const project = yield* core.project.pipe(Effect.orDie)
        const provider = providerOf(project.harness)
        const done = Effect.gen(function* () {
          yield* store.clearSingleton(Singletons.planRefused[0])
          if (record.value.notificationId !== undefined) yield* notifier.withdraw([record.value.notificationId])
        })
        // It moved to the other plan since, which told the agent all it needs (`PlanSwitched`).
        if (record.value.provider !== provider) return yield* done
        if (Option.isNone(yield* connections.connectedModel(project.ownerId, provider))) return
        yield* done
        yield* core.enqueue(
          AgentEvent.cases.PlanReconnected.make({
            id: yield* newEventId(),
            at: yield* DateTime.now,
            provider,
            problem: record.value.problem,
            since: record.value.since
          })
        )
        yield* projectLog.note(
          "dream",
          "info",
          `Their ${planName(provider)} plan is connected again; the agent goes on`
        )
      })

      const refused = Effect.fn("PlanRefusals.refused")(function* (
        refusal: PlanRefusal,
        turnStartedAt: DateTime.Utc | undefined
      ) {
        const project = yield* core.project.pipe(Effect.orDie)
        const provider = providerOf(project.harness)
        const now = yield* DateTime.now
        const changed = yield* connections.refuseModel(project.ownerId, provider, refusal, turnStartedAt ?? now)
        const before = Option.getOrUndefined(yield* store.getSingleton(...Singletons.planRefused))
        const kept = before?.provider === provider ? before : undefined
        let notificationId = kept?.notificationId
        if (changed) {
          // The first of their projects to find out tells them; the others on the plan wait, as Home says.
          const otherConnected = Option.isSome(yield* connections.connectedModel(project.ownerId, otherPlan(provider)))
          notificationId = yield* newNotificationId()
          yield* notifier.alertProject(notificationId, refusalNotice(provider, refusal.problem, otherConnected))
        }
        yield* store.putSingleton(...Singletons.planRefused, {
          provider,
          problem: refusal.problem,
          message: refusal.message,
          since: kept?.since ?? now,
          ...(notificationId === undefined ? {} : { notificationId })
        })
        yield* projectLog.note(
          "dream",
          "error",
          `${planName(provider)} turned the agent's turn away (${refusal.problem === "plan" ? "the plan" : "the sign-in"}): ` +
            `${refusal.message}. The project waits until the plan is connected again.`
        )
        yield* Effect.logWarning("the provider turned the plan away", { provider, problem: refusal.problem, changed })
        // Connected again while that turn ran: it can go on now.
        yield* reconnected
      })

      return PlanRefusals.of({ refused, reconnected })
    })
  )
}
