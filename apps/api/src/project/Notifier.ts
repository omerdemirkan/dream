/**
 * Everything this project puts on their phone outside the app: alert
 * notifications for messages, questions and access requests; silent pushes
 * that withdraw stale ones; and the Live Activity.
 */
import {
  type AppNotification,
  type AppSender,
  askHeadline,
  InvalidRequest,
  type LiveActivityContent,
  type Message,
  type NotificationCategory,
  type NotificationId,
  type ProjectId,
  PushData,
  UpstreamFailure
} from "@dream/domain"
import { Context, DateTime, Effect, Layer, Option } from "effect"
import { Projects } from "../db/Projects.ts"
import { toHex, utf8 } from "../lib/Bytes.ts"
import { Users } from "../db/Users.ts"
import { Apns, type PushResult } from "../push/Apns.ts"
import { Core } from "./Core.ts"
import { type LiveActivityRecord, Singletons, Store } from "./Store.ts"

/** Plain text for a notification body: no markdown punctuation, at most ~180 characters. */
export const notificationText = (markdown: string): string => {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  return plain.length > 180 ? `${plain.slice(0, 177).trimEnd()}…` : plain
}

const DismissAfterEndSeconds = 60 * 60

const sha256Hex = (text: string): Effect.Effect<string> =>
  Effect.promise(async () => toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(text)))))

export class Notifier extends Context.Service<
  Notifier,
  {
    /** Sends an alert about `message` to every device, as notification `id`. */
    readonly notify: (message: Message, id: NotificationId, category: NotificationCategory) => Effect.Effect<void>
    /** Sends one of the project's apps' notifications to every device, titled with the app's name. */
    /** Sends one of the project's apps' notifications to their devices; how many took it, and what failed. */
    readonly alertApp: (
      sender: AppSender,
      notification: AppNotification
    ) => Effect.Effect<{ readonly devices: number; readonly failures: ReadonlyArray<string> }>
    /** Says a usage limit they set paused the project; tapping it opens the project's usage sheet. */
    readonly alertUsage: (id: NotificationId, body: string) => Effect.Effect<void>
    /** Says something about the project as a whole (its plan stopped working); tapping it opens the project. */
    readonly alertProject: (id: NotificationId, body: string) => Effect.Effect<void>
    readonly withdraw: (ids: ReadonlyArray<NotificationId>) => Effect.Effect<void>
    /** Withdraws every notification sent for a message (answered, withdrawn, connected, declined). */
    readonly withdrawFor: (message: Message) => Effect.Effect<void>

    readonly startLive: (content: LiveActivityContent) => Effect.Effect<void, UpstreamFailure>
    readonly updateLive: (content: LiveActivityContent) => Effect.Effect<void, InvalidRequest | UpstreamFailure>
    readonly endLive: (content: LiveActivityContent | undefined) => Effect.Effect<void, UpstreamFailure>
    readonly registerLive: (device: {
      readonly deviceId: string
      readonly activityId: string
      readonly pushToken: string
    }) => Effect.Effect<void>
    /** Open asks changed: switch the running activity in or out of "Needs you". */
    readonly asksChanged: Effect.Effect<void>
  }
>()("@dream/api/project/Notifier") {
  static readonly layer = Layer.effect(
    Notifier,
    Effect.gen(function* () {
      const core = yield* Core
      const store = yield* Store
      const users = yield* Users
      const projects = yield* Projects
      const apns = yield* Apns

      const devices = Effect.flatMap(core.project.pipe(Effect.orDie), (project) => users.devices(project.ownerId))

      const forget = (token: string, kind: "apns" | "start") => (result: PushResult) =>
        result === "unregistered"
          ? kind === "apns"
            ? users.forgetApnsToken(token)
            : users.forgetPushToStartToken(token)
          : Effect.void

      const notify = Effect.fn("Notifier.notify")(function* (
        message: Message,
        id: NotificationId,
        category: NotificationCategory
      ) {
        const project = yield* core.project.pipe(Effect.orDie)
        const now = yield* DateTime.now
        yield* store.putNotification({ id, messageId: message.id, sentAt: now })
        yield* projects.recordNotification({
          id,
          userId: project.ownerId,
          projectId: project.id,
          messageId: message.id,
          sentAt: now
        })
        const body = notificationText(message._tag === "Text" ? message.text : askHeadline(message))
        for (const device of yield* devices) {
          if (device.apnsToken === undefined) continue
          const token = device.apnsToken
          yield* apns
            .alert(token, {
              id,
              title: project.title,
              body,
              category,
              threadId: project.id,
              data: PushData.cases.OpenMessage.make({
                projectId: project.id,
                messageId: message.id,
                notificationId: id
              })
            })
            .pipe(
              Effect.flatMap(forget(token, "apns")),
              Effect.catch((error) => Effect.logWarning("APNs alert failed", error.message))
            )
        }
      })

      const alertApp = Effect.fn("Notifier.alertApp")(function* (sender: AppSender, notification: AppNotification) {
        const project = yield* core.project.pipe(Effect.orDie)
        const { id, sentAt } = notification
        yield* store.putNotification({ id, sentAt })
        yield* projects.recordNotification({ id, userId: project.ownerId, projectId: project.id, sentAt })
        // A newer one about the same thing replaces it on the lock screen; the id stays within APNs's 64 bytes.
        const collapseId =
          notification.key === undefined
            ? undefined
            : (yield* sha256Hex(`${project.id}/${sender.id}/${notification.key}`)).slice(0, 40)
        let sent = 0
        const failures: Array<string> = []
        for (const device of yield* devices) {
          if (device.apnsToken === undefined) continue
          const token = device.apnsToken
          yield* apns
            .alert(token, {
              id,
              title: sender.name,
              subtitle: notification.title,
              body: notification.text,
              category: "app",
              threadId: `${project.id}/${sender.id}`,
              collapseId,
              passive: notification.outcome === "quiet",
              data: PushData.cases.OpenApp.make({
                projectId: project.id,
                app: sender.id,
                notificationId: id,
                ...(notification.url === undefined ? {} : { url: notification.url })
              })
            })
            .pipe(
              Effect.tap((result) =>
                Effect.sync(() => {
                  if (result === "sent") sent++
                  else failures.push("a device that no longer takes notifications")
                })
              ),
              Effect.flatMap(forget(token, "apns")),
              Effect.catch((error) =>
                Effect.logWarning("APNs alert failed", error.message).pipe(
                  Effect.andThen(Effect.sync(() => failures.push(error.message)))
                )
              )
            )
        }
        return { devices: sent, failures }
      })

      const alertUsage = (id: NotificationId, body: string) =>
        alertWith(id, body, (projectId) => PushData.cases.OpenUsage.make({ projectId, notificationId: id }))
      const alertProject = (id: NotificationId, body: string) =>
        alertWith(id, body, (projectId) => PushData.cases.OpenProject.make({ projectId, notificationId: id }))

      const alertWith = Effect.fn("Notifier.alert")(function* (
        id: NotificationId,
        body: string,
        data: (projectId: ProjectId) => PushData
      ) {
        const project = yield* core.project.pipe(Effect.orDie)
        const sentAt = yield* DateTime.now
        yield* store.putNotification({ id, sentAt })
        yield* projects.recordNotification({ id, userId: project.ownerId, projectId: project.id, sentAt })
        for (const device of yield* devices) {
          if (device.apnsToken === undefined) continue
          const token = device.apnsToken
          yield* apns
            .alert(token, {
              id,
              title: project.title,
              body,
              category: "message",
              threadId: project.id,
              data: data(project.id)
            })
            .pipe(
              Effect.flatMap(forget(token, "apns")),
              Effect.catch((error) => Effect.logWarning("APNs alert failed", error.message))
            )
        }
      })

      const withdraw = Effect.fn("Notifier.withdraw")(function* (ids: ReadonlyArray<NotificationId>) {
        if (ids.length === 0) return
        const now = yield* DateTime.now
        const withdrawn: Array<NotificationId> = []
        for (const id of ids) {
          const record = yield* store.notification(id)
          if (Option.isNone(record) || record.value.withdrawnAt !== undefined) continue
          yield* store.putNotification({ ...record.value, withdrawnAt: now })
          withdrawn.push(id)
        }
        if (withdrawn.length === 0) return
        yield* projects.withdrawNotifications(withdrawn, now)
        const data = PushData.cases.Withdraw.make({
          notificationIds: withdrawn as [NotificationId, ...Array<NotificationId>]
        })
        for (const device of yield* devices) {
          if (device.apnsToken === undefined) continue
          const token = device.apnsToken
          yield* apns.silent(token, data).pipe(
            Effect.flatMap(forget(token, "apns")),
            Effect.catch((error) => Effect.logWarning("APNs withdraw failed", error.message))
          )
        }
      })

      const withdrawFor = (message: Message) =>
        Effect.flatMap(store.notificationsFor(message.id), (records) =>
          withdraw(records.filter((r) => r.withdrawnAt === undefined).map((r) => r.id))
        )

      // Live Activity -----------------------------------------------------------

      const liveRecord = store.getSingleton(...Singletons.liveActivity)
      const saveLive = (record: LiveActivityRecord) => store.putSingleton(...Singletons.liveActivity, record)

      /**
       * The content as shown: the agent's, plus "Needs you" while an ask is open. Never a `step`: the widget drew it as
       * milestone segments, which are gone, and an agent whose prompt predates that, or a saved activity, may have one.
       */
      const shown = (content: LiveActivityContent) =>
        Effect.map(core.openAsks, (asks): LiveActivityContent => {
          const { needsYou: _, step: _s, ...rest } = content
          const first = asks[0]
          if (first === undefined) return rest
          const prompt = notificationText(askHeadline(first))
          return { ...rest, needsYou: { prompt: prompt.length > 120 ? `${prompt.slice(0, 117)}…` : prompt } }
        })

      const pushToActivities = (record: LiveActivityRecord, content: LiveActivityContent, urgent: boolean) =>
        Effect.forEach(
          record.activities,
          (activity) =>
            apns
              .liveActivity(activity.pushToken, { event: "update", content, urgent })
              .pipe(Effect.catch((error) => Effect.logWarning("Live Activity update failed", error.message))),
          { discard: true }
        )

      const endActivities = (record: LiveActivityRecord, content: LiveActivityContent | undefined) =>
        Effect.forEach(
          record.activities,
          (activity) =>
            apns
              .liveActivity(activity.pushToken, { event: "end", content, dismissAfterSeconds: DismissAfterEndSeconds })
              .pipe(Effect.catch((error) => Effect.logWarning("Live Activity end failed", error.message))),
          { discard: true }
        )

      const startLive = Effect.fn("Notifier.startLive")(function* (content: LiveActivityContent) {
        const project = yield* core.project.pipe(Effect.orDie)
        const existing = yield* liveRecord
        if (Option.isSome(existing) && !existing.value.ended) yield* endActivities(existing.value, undefined)
        const attributes = {
          projectId: project.id,
          projectName: project.title,
          ...(project.icon === undefined ? {} : { icon: project.icon })
        }
        yield* saveLive({ attributes, content, startedAt: yield* DateTime.now, ended: false, activities: [] })
        const visible = yield* shown(content)
        let attempted = 0
        let lastError: UpstreamFailure | undefined
        for (const device of yield* devices) {
          if (device.pushToStartToken === undefined) continue
          attempted++
          const token = device.pushToStartToken
          yield* apns
            .liveActivity(token, {
              event: "start",
              attributes,
              content: visible,
              alert: { title: project.title, body: visible.title }
            })
            .pipe(
              Effect.flatMap(forget(token, "start")),
              Effect.catch((error) => Effect.sync(() => void (lastError = error)))
            )
        }
        if (attempted > 0 && lastError !== undefined) return yield* lastError
      })

      const updateLive = Effect.fn("Notifier.updateLive")(function* (content: LiveActivityContent) {
        const record = yield* liveRecord
        if (Option.isNone(record) || record.value.ended) {
          return yield* new InvalidRequest({
            message: "No Live Activity is running. Start one with `dream live start`."
          })
        }
        yield* saveLive({ ...record.value, content })
        yield* pushToActivities(record.value, yield* shown(content), false)
      })

      const endLive = Effect.fn("Notifier.endLive")(function* (content: LiveActivityContent | undefined) {
        const record = yield* liveRecord
        if (Option.isNone(record) || record.value.ended) return
        yield* saveLive({ ...record.value, ...(content === undefined ? {} : { content }), ended: true })
        yield* endActivities(record.value, content === undefined ? undefined : yield* shown(content))
      })

      const registerLive = Effect.fn("Notifier.registerLive")(function* (device: {
        readonly deviceId: string
        readonly activityId: string
        readonly pushToken: string
      }) {
        const record = yield* liveRecord
        if (Option.isNone(record)) return
        const activities = [
          ...record.value.activities.filter(
            (a) => a.deviceId !== device.deviceId && a.activityId !== device.activityId
          ),
          device
        ]
        const next = { ...record.value, activities }
        yield* saveLive(next)
        if (record.value.ended) {
          yield* endActivities({ ...next, activities: [device] }, undefined)
        } else {
          yield* pushToActivities({ ...next, activities: [device] }, yield* shown(next.content), false)
        }
      })

      const asksChanged = Effect.gen(function* () {
        const record = yield* liveRecord
        if (Option.isNone(record) || record.value.ended) return
        const visible = yield* shown(record.value.content)
        yield* pushToActivities(record.value, visible, visible.needsYou !== undefined)
      })

      return Notifier.of({
        alertUsage,
        alertProject,
        notify,
        alertApp,
        withdraw,
        withdrawFor,
        startLive,
        updateLive,
        endLive,
        registerLive,
        asksChanged
      })
    })
  )
}
