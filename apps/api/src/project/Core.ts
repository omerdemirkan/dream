/**
 * A project's own state, as the ProjectDO keeps it: the project record, the
 * Status card, chat, and the agent's inbox. Every change is stored, published
 * to subscribed phones, and (when it affects Home) projected into D1.
 */
import {
  type AgentActivity,
  type AgentEvent,
  AskMessage,
  type EventId,
  isOpenAsk,
  type Message,
  type MessageId,
  NotFound,
  noteAsks,
  type Project,
  ProjectEvent,
  type StatusCard,
  type UsageLimits,
  withoutClosedAsks
} from "@dream/domain"
import { Clock, Context, DateTime, Effect, Layer, Option, Semaphore } from "effect"
import { Projects } from "../db/Projects.ts"
import { Alarm } from "./Alarm.ts"
import { LiveFeed } from "./Live.ts"
import { emptySandbox, type SandboxRecord, Singletons, Store, type UsagePause } from "./Store.ts"

/** Messages in a snapshot; earlier ones come from ListMessages. */
export const SnapshotMessages = 50

export const initialStatus = (now: DateTime.Utc): StatusCard => ({
  phase: "new",
  phaseSince: now,
  media: [],
  milestones: [],
  updatedAt: now
})

/** What the phone shows of the agent: starting, working or idle (with when it sleeps), and its next wake. */
export const activityOf = (record: SandboxRecord, nextWakeMs: Option.Option<number>): AgentActivity => {
  const wake = Option.match(nextWakeMs, {
    onNone: () => ({}),
    onSome: (ms) => ({ nextWakeAt: DateTime.makeUnsafe(ms) })
  })
  if (record.working) {
    return {
      state: "working",
      ...(record.turnStartedAt ? { since: record.turnStartedAt } : {}),
      ...wake,
      ...(record.progress ? { progress: record.progress } : {})
    }
  }
  if (record.startingSince) return { state: "starting", since: record.startingSince, ...wake }
  return {
    state: "idle",
    ...(record.turnEndedAt ? { since: record.turnEndedAt } : {}),
    ...(record.awakeUntil ? { awakeUntil: record.awakeUntil } : {}),
    ...wake
  }
}

const activityKey = (record: SandboxRecord) =>
  [record.working, record.turnStartedAt, record.startingSince, record.turnEndedAt, record.awakeUntil]
    .map((value) => (value === undefined ? "" : typeof value === "boolean" ? String(value) : DateTime.formatIso(value)))
    .join("|") +
  (record.progress === undefined
    ? ""
    : `|${record.progress.line ?? ""}|${DateTime.formatIso(record.progress.activeAt)}|${record.progress.waitingSince === undefined ? "" : DateTime.formatIso(record.progress.waitingSince)}`)

export class Core extends Context.Service<
  Core,
  {
    readonly project: Effect.Effect<Project, NotFound>
    readonly projectOption: Effect.Effect<Option.Option<Project>>
    readonly status: Effect.Effect<StatusCard>
    /**
     * The card as phones and the agent see it: the stored card, with the note's ask gone once its message is no
     * longer open. The stored note keeps it, as the agent wrote it.
     */
    readonly shownStatus: Effect.Effect<StatusCard>
    /** `card` as phones and the agent see it (see `shownStatus`). */
    readonly shown: (card: StatusCard) => Effect.Effect<StatusCard>
    readonly sandbox: Effect.Effect<SandboxRecord>
    readonly usagePause: Effect.Effect<Option.Option<UsagePause>>
    /** The usage limits they set; empty when neither is set. */
    readonly usageLimits: Effect.Effect<UsageLimits>
    readonly activity: Effect.Effect<AgentActivity>

    readonly saveProject: (project: Project) => Effect.Effect<void>
    readonly saveStatus: (status: StatusCard) => Effect.Effect<void>
    readonly saveSandbox: (record: SandboxRecord) => Effect.Effect<void>
    readonly saveUsagePause: (pause: Option.Option<UsagePause>) => Effect.Effect<void>
    readonly saveUsageLimits: (limits: UsageLimits) => Effect.Effect<void>
    /** The scheduled wakes changed: tells phones and Home about the next one. */
    readonly wakesChanged: Effect.Effect<void>
    /** Delivery of these events to the sandbox began: their messages among them read "Seen" from now on. */
    readonly markSeen: (eventIds: ReadonlyArray<EventId>) => Effect.Effect<void>

    readonly message: (id: Message["id"]) => Effect.Effect<Option.Option<Message>>
    readonly addMessage: (message: Message) => Effect.Effect<void>
    readonly changeMessage: (message: Message) => Effect.Effect<void>
    readonly openAsks: Effect.Effect<ReadonlyArray<AskMessage>>

    /** Adds an event to the inbox and arranges delivery. */
    readonly enqueue: (event: AgentEvent) => Effect.Effect<void>
    readonly snapshot: Effect.Effect<ProjectEvent>
    /** Rewrites this project's rows in D1 (projects, open_asks). */
    readonly project_: Effect.Effect<void>
  }
>()("@dream/api/project/Core") {
  static readonly layer = Layer.effect(
    Core,
    Effect.gen(function* () {
      const store = yield* Store
      const live = yield* LiveFeed
      const projects = yield* Projects
      const alarm = yield* Alarm
      const projectionLock = yield* Semaphore.make(1)

      const projectOption = store.getSingleton(...Singletons.project)
      const project = Effect.flatMap(projectOption, (found) =>
        Option.match(found, {
          onNone: () => Effect.fail(new NotFound({ entity: "project", id: "this" })),
          onSome: Effect.succeed
        })
      )
      // Milestones are no longer kept (December 2026): a card saved with some reads without them, so nothing shows
      // one, and the next update saves it so.
      const status = Effect.flatMap(store.getSingleton(...Singletons.status), (found) =>
        Option.match(found, {
          onNone: () => Effect.map(DateTime.now, initialStatus),
          onSome: (card) => Effect.succeed(card.milestones.length === 0 ? card : { ...card, milestones: [] })
        })
      )
      const shown = (card: StatusCard) =>
        Effect.gen(function* () {
          if (card.note === undefined) return card
          const asks = noteAsks(card.note)
          if (asks.length === 0) return card
          const open = new Set<MessageId>()
          for (const id of asks) {
            const message = yield* store.message(id)
            if (Option.isSome(message) && isOpenAsk(message.value)) open.add(id)
          }
          return { ...card, note: withoutClosedAsks(card.note, (id) => open.has(id)) }
        })
      const shownStatus = Effect.flatMap(status, shown)
      const sandbox = Effect.map(
        store.getSingleton(...Singletons.sandbox),
        Option.getOrElse(() => emptySandbox)
      )
      const usagePause = store.getSingleton(...Singletons.usagePause)
      const usageLimits = Effect.map(
        store.getSingleton(...Singletons.usageLimits),
        Option.getOrElse((): UsageLimits => ({}))
      )

      const openAsks = Effect.map(store.openAsks, (messages) => messages.filter(isOpenAsk))

      const activity = Effect.gen(function* () {
        return activityOf(yield* sandbox, yield* store.nextWakeMs)
      })

      const reproject = projectionLock.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* projectOption
          if (Option.isNone(current)) return
          const record = yield* sandbox
          const pause = yield* usagePause
          const limits = yield* usageLimits
          yield* projects.project({
            project: current.value,
            sandboxId: record.access?.sandboxId,
            pausedUntil: Option.isSome(pause) ? pause.value.until : undefined,
            pausedBy: Option.isSome(pause) ? pause.value.limit : undefined,
            usageLimits: Object.keys(limits).length === 0 ? undefined : limits,
            activity: activityOf(record, yield* store.nextWakeMs),
            openAsks: yield* openAsks
          })
        })
      )

      const saveProject = (next: Project) =>
        Effect.gen(function* () {
          yield* store.putSingleton(...Singletons.project, next)
          yield* live.publish(ProjectEvent.cases.ProjectChanged.make({ project: next }))
          yield* reproject
        })

      const saveStatus = (next: StatusCard) =>
        Effect.gen(function* () {
          yield* store.putSingleton(...Singletons.status, next)
          yield* live.publish(ProjectEvent.cases.StatusChanged.make({ status: yield* shown(next) }))
          yield* reproject
        })

      const saveSandbox = (next: SandboxRecord) =>
        Effect.gen(function* () {
          const previous = yield* sandbox
          yield* store.putSingleton(...Singletons.sandbox, next)
          if (previous.working !== next.working) {
            yield* live.publish(ProjectEvent.cases.WorkingChanged.make({ working: next.working }))
          }
          const activityMoved = activityKey(previous) !== activityKey(next)
          if (activityMoved) {
            yield* live.publish(ProjectEvent.cases.ActivityChanged.make({ activity: yield* activity }))
          }
          if (activityMoved || previous.access?.sandboxId !== next.access?.sandboxId) yield* reproject
        })

      const wakesChanged = Effect.gen(function* () {
        yield* live.publish(ProjectEvent.cases.ActivityChanged.make({ activity: yield* activity }))
        yield* reproject
      })

      const markSeen = (eventIds: ReadonlyArray<EventId>) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now
          for (const event of yield* store.events(eventIds)) {
            if (event._tag !== "UserMessage") continue
            const found = yield* store.message(event.messageId)
            if (Option.isNone(found)) continue
            const message = found.value
            if (message._tag !== "Text" || message.from !== "user" || message.seenAt !== undefined) continue
            yield* changeMessage({ ...message, seenAt: now })
          }
        })

      const saveUsagePause = (pause: Option.Option<UsagePause>) =>
        Effect.gen(function* () {
          if (Option.isSome(pause)) yield* store.putSingleton(...Singletons.usagePause, pause.value)
          else yield* store.clearSingleton(Singletons.usagePause[0])
          const card = yield* status
          const { pausedUntil: _, pausedBy: _by, ...rest } = card
          const next: StatusCard = Option.isSome(pause)
            ? {
                ...rest,
                pausedUntil: pause.value.until,
                ...(pause.value.limit === undefined ? {} : { pausedBy: pause.value.limit })
              }
            : rest
          yield* store.putSingleton(...Singletons.status, next)
          yield* live.publish(ProjectEvent.cases.StatusChanged.make({ status: yield* shown(next) }))
          yield* reproject
        })

      const saveUsageLimits = (limits: UsageLimits) =>
        Effect.gen(function* () {
          if (Object.keys(limits).length === 0) yield* store.clearSingleton(Singletons.usageLimits[0])
          else yield* store.putSingleton(...Singletons.usageLimits, limits)
          yield* reproject
        })

      const addMessage = (message: Message) =>
        Effect.gen(function* () {
          yield* store.insertMessage(message)
          yield* live.publish(ProjectEvent.cases.MessageAdded.make({ message }))
          if (message._tag !== "Text") yield* reproject
        })

      const changeMessage = (message: Message) =>
        Effect.gen(function* () {
          yield* store.updateMessage(message)
          yield* live.publish(ProjectEvent.cases.MessageChanged.make({ message }))
          if (message._tag !== "Text") yield* reproject
          // The note's ask for it stops showing once it's answered, connected, declined or withdrawn.
          if (message._tag !== "Text" && message.state._tag !== "Open") {
            const card = yield* status
            if (card.note !== undefined && noteAsks(card.note).includes(message.id))
              yield* live.publish(ProjectEvent.cases.StatusChanged.make({ status: yield* shown(card) }))
          }
        })

      const enqueue = (event: AgentEvent) =>
        Effect.gen(function* () {
          yield* store.enqueue(event)
          yield* store.setTimer("deliver", yield* Clock.currentTimeMillis)
          yield* alarm.reschedule
        })

      const snapshot = Effect.gen(function* () {
        const current = yield* project.pipe(Effect.orDie)
        const recent = yield* store.messagesBefore(undefined, SnapshotMessages)
        return ProjectEvent.cases.Snapshot.make({
          project: current,
          status: yield* shownStatus,
          messages: [...recent.messages].reverse(),
          hasEarlierMessages: recent.hasEarlier,
          working: (yield* sandbox).working,
          activity: yield* activity
        })
      })

      return Core.of({
        project,
        projectOption,
        status,
        shownStatus,
        shown,
        sandbox,
        usagePause,
        usageLimits,
        activity,
        saveProject,
        saveStatus,
        saveSandbox,
        saveUsagePause,
        saveUsageLimits,
        wakesChanged,
        markSeen,
        message: store.message,
        addMessage,
        changeMessage,
        openAsks,
        enqueue,
        snapshot,
        project_: reproject
      })
    })
  )
}
