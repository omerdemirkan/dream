/**
 * Sandbox → API: everything the `dream` CLI does, plus what dreamd reports.
 *
 * The CLI sends these to dreamd over its Unix socket; dreamd forwards them to
 * `Routes.sandbox` with the project token (`SandboxAuth`). The project is
 * implied by the token, so payloads carry no project id.
 *
 * Each RPC notes the command it backs. Commands print their result as text by
 * default and as JSON with `--json`.
 *
 * The calls that put text in front of them (messages, questions, access
 * requests, the Status card, Live Activities) and scheduled wakes fail with
 * `InvalidRequest` when the text contains one of the project's file keys.
 */
import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"
import {
  AppName,
  AppNotification,
  AppNotificationKey,
  AppNotifications,
  AppNotificationText,
  AppNotificationTitle,
  AppSender
} from "../AppNotifications.ts"
import { SandboxAuth } from "../Auth.ts"
import { Integration, PlanRefusal } from "../Connections.ts"
import { EmailLimitReached, InvalidRequest, NotFound, UpstreamFailure } from "../Errors.ts"
import { MachineInfo, SandboxSize } from "../Sandbox.ts"
import { ProjectCosts } from "../Costs.ts"
import {
  AppId,
  BrowserSessionId,
  EventId,
  LinkId,
  MediaId,
  MessageId,
  NotificationId,
  RelayId,
  WakeId,
  WorkstreamId
} from "../Ids.ts"
import { AppLink, LinkColor, LinkIcon, LinkTitle, LinkUrl } from "../Links.ts"
import { LiveActivityContent } from "../LiveActivity.ts"
import { LogEntry, LogQuery, MachineUse } from "../Logs.ts"
import { BrowserSession, MacSshAccess, MacStatus } from "../Machines.ts"
import { MediaContentType, MediaRef, MediaUploadTarget } from "../Media.ts"
import { AccessMessage, AccessRequest, Message, QuestionMessage, TextMessage } from "../Message.ts"
import { ProgressText, ProjectPhase } from "../Project.ts"
import { Relay, RelaySource, RelayTarget } from "../Relay.ts"
import { NoteInput } from "../Note.ts"
import { AgentStatusCard, Milestone } from "../Status.ts"
import { TurnUsage, UsageLimitStanding, UsageSnapshot } from "../Usage.ts"
import { TaskReport, Wake, WakeTask, WakeWhen } from "../Wake.ts"
import { Workstreams, WorkstreamTitle } from "../Workstream.ts"

/** Absent leaves a field as it is; `null` clears it. */
const Patch = <S extends Schema.Top>(schema: S) => Schema.optionalKey(Schema.NullOr(schema))

/**
 * A link as `dream link` shows it, with the project name its long-press menu shows ("Made by …") and the project's
 * public URL (only links there get Dream's name and icon when added to their iPhone's Home Screen).
 */
export const ProjectLink = Schema.Struct({ link: AppLink, projectTitle: Schema.String, publicUrl: Schema.String })
export type ProjectLink = typeof ProjectLink.Type

export const ProjectLinks = Schema.Struct({
  links: Schema.Array(AppLink),
  projectTitle: Schema.String,
  publicUrl: Schema.String
})
export type ProjectLinks = typeof ProjectLinks.Type

/**
 * `--work <workstream-id>`: the message belongs to one of the agent's workstreams, and carries its label. Added in
 * November 2026; an older API ignores it (the message is sent without a label, which `dream` says).
 */
const work = Schema.optionalKey(WorkstreamId)

/**
 * `--reply-to <message-id>`: it goes in that message's thread (`Thread.ts`), theirs or the agent's, and in that
 * message's workstream; a reply to a reply goes into the same thread. `NotFound` for a message the project doesn't
 * have, and `InvalidRequest` with a `--work` other than the thread's. Added in November 2026; an older API ignores it
 * (the message goes to Chat on its own, which `dream` says).
 */
const replyTo = Schema.optionalKey(MessageId)

export class SandboxRpcs extends RpcGroup.make(
  // Talking to them ------------------------------------------------------------
  /**
   * `dream message [--notify] [--media file…] [--work id] [--reply-to message-id] "text"`. The CLI uploads each file
   * first (`CreateMediaUpload`). `InvalidRequest` for a workstream the project doesn't have.
   */
  Rpc.make("SendMessage", {
    payload: {
      text: Schema.NonEmptyString,
      media: Schema.Array(MediaId),
      notify: Schema.Boolean,
      workstream: work,
      replyTo
    },
    success: TextMessage,
    error: Schema.Union([NotFound, InvalidRequest])
  }),
  /**
   * `dream email --subject "…" [--work id] [--reply-to message-id] "markdown"`: emails them the markdown, rendered
   * into Dream's email, at the address on file from their sign-in (nobody else), for steps they'd rather follow on
   * a computer. Chat gets a record of it (a `Text` with `email`), which is what it returns. `InvalidRequest` for a
   * subject or body `agentEmailProblem` refuses, or an account with no address; `EmailLimitReached` past
   * `AgentEmailLimits.perProjectPerDay`; `UpstreamFailure` when this deployment can't send email or the send failed
   * (nothing was sent). Added in November 2026: an older API answers with "Unknown request tag".
   */
  Rpc.make("SendEmail", {
    payload: {
      subject: Schema.NonEmptyString,
      markdown: Schema.NonEmptyString,
      workstream: work,
      replyTo
    },
    success: TextMessage,
    error: Schema.Union([NotFound, InvalidRequest, EmailLimitReached, UpstreamFailure])
  }),
  /**
   * `dream ask "question" --option "…" … [--show "<option>=<files>"] [--why "…"] [--context "…"] [--meanwhile "…"]
   * [--work id] [--reply-to message-id]`. Always notifies. While it's open, its workstream waits on them.
   * `InvalidRequest` when a preview names no option or breaks `QuestionPreviewLimits` (`questionPreviewsProblem`),
   * or its media isn't uploaded.
   */
  Rpc.make("AskQuestion", {
    payload: {
      question: Schema.NonEmptyString,
      options: Schema.Array(Schema.NonEmptyString),
      why: Schema.optionalKey(Schema.String),
      /** Added after the first release; an older API ignores it. */
      context: Schema.optionalKey(Schema.String),
      meanwhile: Schema.optionalKey(Schema.String),
      /** What options look or sound like, uploaded first (`CreateMediaUpload`). Added in November 2026. */
      previews: Schema.optionalKey(
        Schema.Array(Schema.Struct({ option: Schema.NonEmptyString, media: Schema.NonEmptyArray(MediaId) }))
      ),
      workstream: work,
      replyTo
    },
    success: QuestionMessage,
    error: Schema.Union([NotFound, InvalidRequest])
  }),
  /**
   * `dream ask revise <message-id> [--question "…"] [--option "…" …] [--show "<option>=<files>"] [--why "…"]
   * [--context "…"] [--meanwhile "…"]`: changes an open question in place, usually because they asked for a change
   * in its thread. The card shows "Changed" (`revisedAt`), keeps its place, thread and notification, and doesn't
   * notify again. `options` replaces the list; previews of options that stay are kept unless `previews` replaces
   * them all. `why`, `context` and `meanwhile` take `null` (or `""`) to clear. `InvalidRequest` once it's answered
   * or withdrawn (ask a new one), when nothing would change, or for previews as `AskQuestion`. Added in November
   * 2026: an older API answers with "Unknown request tag".
   */
  Rpc.make("ReviseQuestion", {
    payload: {
      messageId: MessageId,
      question: Schema.optionalKey(Schema.NonEmptyString),
      options: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
      why: Patch(Schema.String),
      context: Patch(Schema.String),
      meanwhile: Patch(Schema.String),
      previews: Schema.optionalKey(
        Schema.Array(Schema.Struct({ option: Schema.NonEmptyString, media: Schema.NonEmptyArray(MediaId) }))
      )
    },
    success: QuestionMessage,
    error: Schema.Union([NotFound, InvalidRequest])
  }),
  /** `dream ask withdraw <message-id>`: the answer is no longer needed. Also withdraws its notification. */
  Rpc.make("WithdrawQuestion", {
    payload: { messageId: MessageId },
    success: QuestionMessage,
    error: Schema.Union([NotFound, InvalidRequest])
  }),
  /**
   * `dream access google|key|file|apple|oauth … --why "…" [--context "…"] [--when "…"]`. Notifies unless `when` is set.
   * `InvalidRequest` when a key's host can't be an egress target (`accessHostProblem`), a file key's name isn't
   * a plain file name (`keyFileNameProblem`), or for `oauth` when Dream doesn't know the provider or it isn't set
   * up on this deployment.
   */
  Rpc.make("RequestAccess", {
    payload: {
      request: AccessRequest,
      why: Schema.NonEmptyString,
      /** Added after the first release; an older API ignores it. */
      context: Schema.optionalKey(Schema.String),
      when: Schema.optionalKey(Schema.String),
      workstream: work,
      replyTo
    },
    success: AccessMessage,
    error: Schema.Union([NotFound, InvalidRequest])
  }),
  /** `dream access list`: what works here, meaning their shared integrations and this project's file keys. */
  Rpc.make("ListAccess", { success: Schema.Array(Integration) }),
  /** `dream notify withdraw <notification-id>`: one the agent sent, or one of its apps'. */
  Rpc.make("WithdrawNotification", {
    payload: { notificationId: NotificationId },
    error: NotFound
  }),

  // Status ---------------------------------------------------------------------
  /** `dream status` with no flags prints the card, and the project's name with who gave it (`name`). */
  Rpc.make("GetStatus", { success: AgentStatusCard }),
  /**
   * `dream status [--phase …] [--title …] [--kind …] [--icon …] [--now …]
   * [--just-did …] [--next …] [--media file…]`. `--now ""` clears a line. `milestones` is accepted from older
   * dreamds and ignored: Dream no longer keeps them (December 2026).
   * Title, kind and icon describe the project on Home. `title` is checked as `ProjectTitle` (`InvalidRequest`), and
   * doesn't replace a name the person gave the project (`RenameProject`): the reply's `name` says what it's called.
   * `icon` is checked as `ProjectIcon`, and doesn't replace an icon they chose (`SetProjectIcon`; the reply's `icon`).
   *
   * `note` backs `dream note`: the whole note at once (Note.ts), checked against `NoteLimits`; `null` removes it, and
   * a note with no line pins nothing. Unless `now` is given too, `now` becomes the note's line (or goes, when it pins
   * nothing). Fails with `InvalidRequest` saying what to change. Added December 2026.
   */
  Rpc.make("UpdateStatus", {
    payload: {
      phase: Schema.optionalKey(ProjectPhase),
      title: Schema.optionalKey(Schema.NonEmptyString),
      kind: Patch(Schema.String),
      icon: Patch(Schema.String),
      now: Patch(Schema.String),
      justDid: Patch(Schema.String),
      next: Patch(Schema.String),
      media: Schema.optionalKey(Schema.Array(MediaId)),
      milestones: Schema.optionalKey(Schema.Array(Milestone)),
      note: Patch(NoteInput)
    },
    success: AgentStatusCard,
    error: Schema.Union([NotFound, InvalidRequest])
  }),

  // Workstreams (added in November 2026: an older API answers these with "Unknown request tag") ------------------
  /** `dream work list`, and `dream work` with no subcommand. */
  Rpc.make("ListWorkstreams", { success: Workstreams }),
  /**
   * `dream work start "title" [--now "…"] [--from <message-id>]`: a new active workstream. `from` files the message
   * that started it under it, as `RouteMessage` does.
   */
  Rpc.make("StartWorkstream", {
    payload: {
      title: WorkstreamTitle,
      now: Schema.optionalKey(Schema.String),
      from: Schema.optionalKey(MessageId)
    },
    success: Workstreams,
    error: Schema.Union([NotFound, InvalidRequest])
  }),
  /** `dream work update <id> [--title "…"] [--now "…"]`: changes only its row, with no message. `--now ""` clears it. */
  Rpc.make("UpdateWorkstream", {
    payload: { workstreamId: WorkstreamId, title: Schema.optionalKey(WorkstreamTitle), now: Patch(Schema.String) },
    success: Workstreams,
    error: Schema.Union([NotFound, InvalidRequest])
  }),
  /** `dream work done <id> [--result "…"]` and `dream work drop <id> [--why "…"]`. Ending one again changes nothing. */
  Rpc.make("EndWorkstream", {
    payload: {
      workstreamId: WorkstreamId,
      state: Schema.Literals(["done", "dropped"]),
      result: Schema.optionalKey(Schema.String)
    },
    success: Workstreams,
    error: Schema.Union([NotFound, InvalidRequest])
  }),
  /** `dream work route <message-id> <id>`: files a message (usually theirs) under a workstream, with its label. */
  Rpc.make("RouteMessage", {
    payload: { messageId: MessageId, workstreamId: WorkstreamId },
    success: Message,
    error: Schema.Union([NotFound, InvalidRequest])
  }),

  /** `dream live start` (replaces any running activity), on their devices that support it. */
  Rpc.make("StartLiveActivity", {
    payload: { content: LiveActivityContent },
    error: Schema.Union([InvalidRequest, UpstreamFailure])
  }),
  /** `dream live update`. */
  Rpc.make("UpdateLiveActivity", {
    payload: { content: LiveActivityContent },
    error: Schema.Union([InvalidRequest, UpstreamFailure])
  }),
  /** `dream live end`, optionally showing final content until iOS dismisses it. */
  Rpc.make("EndLiveActivity", {
    payload: { content: Schema.optionalKey(LiveActivityContent) },
    error: Schema.Union([InvalidRequest, UpstreamFailure])
  }),

  // Waking -----------------------------------------------------------------------
  /**
   * `dream wake --at <time>|--cron "<expr>" [--run "<command>" | --task "<brief>" --model <m> --effort <e>] "why"`.
   * A wake has a `run` command or a `task`, not both.
   */
  Rpc.make("ScheduleWake", {
    payload: {
      when: WakeWhen,
      why: Schema.NonEmptyString,
      run: Schema.optionalKey(Schema.NonEmptyString),
      task: Schema.optionalKey(WakeTask)
    },
    success: Wake,
    error: InvalidRequest
  }),
  /** `dream wake list`. */
  Rpc.make("ListWakes", { success: Schema.Array(Wake) }),
  /** `dream wake cancel <wake-id>`. */
  Rpc.make("CancelWake", { payload: { wakeId: WakeId }, error: NotFound }),
  /** `dream wake "why"` with no schedule: wake the agent now (from an app's error handler, say). */
  Rpc.make("WakeNow", { payload: { why: Schema.NonEmptyString } }),

  // Hosting ------------------------------------------------------------------------
  /** `dream publish --port <port>`: points the project's public URL at the port. */
  Rpc.make("Publish", {
    payload: { port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })) },
    success: Schema.Struct({ url: Schema.String }),
    error: InvalidRequest
  }),

  // The project's log (added November 2026: an older API answers this with "Unknown request tag") ------------
  /**
   * `dream logs [--source …] [--since …] [--errors] [--name …] [--limit n]`: the half of the project's log Dream
   * keeps outside the sandbox (`Logs.ts`): requests to the published app, notifications its apps sent, relay
   * connections, refreshes and visits that never reached the app. The CLI merges it with the sandbox's half, by time,
   * and shows the sandbox's half alone, saying so, when the API is older or out of reach.
   */
  Rpc.make("ReadLog", {
    payload: LogQuery.fields,
    success: Schema.Struct({ entries: Schema.Array(LogEntry) })
  }),

  // Relays ---------------------------------------------------------------------------------
  /**
   * `dream relay discord|websocket … --to <path> [--port <port>]`: Dream holds a line open from its Worker and POSTs
   * each event to the app. `InvalidRequest` when the project has `RelaysPerProject` already, when the key named
   * isn't one of theirs (or isn't for that host), or when a Discord relay has no key to use. Added after the first
   * release.
   */
  Rpc.make("AddRelay", {
    payload: { source: RelaySource, target: RelayTarget, label: Schema.optionalKey(Schema.NonEmptyString) },
    success: Relay,
    error: InvalidRequest
  }),
  /** `dream relay list`: each relay with its state, what's waiting, and recent problems. */
  Rpc.make("ListRelays", { success: Schema.Array(Relay) }),
  /** `dream relay remove <relay-id>`: closes the line and drops what's waiting. */
  Rpc.make("RemoveRelay", { payload: { relayId: RelayId }, error: NotFound }),
  /** `dream relay restart <relay-id>`: opens the line afresh, e.g. once a failed one's cause is fixed. */
  Rpc.make("RestartRelay", { payload: { relayId: RelayId }, success: Relay, error: NotFound }),

  // Notifications from the project's apps ------------------------------------------------
  /**
   * `dream notify setup <app> --name … --why … --often … [--icon …] [--color …] [--url …] [--work …]`: readies an app
   * to notify them under its own name, and puts a `Notifications` card in Chat asking them to allow it. Again for
   * the same app: an open card is updated in place, a declined one asks again, and an allowed app keeps its
   * permission with the new name, tile and page. `InvalidRequest` for a URL off the project's published one.
   * Added in November 2026.
   */
  Rpc.make("SetUpAppNotifications", {
    payload: {
      app: AppId,
      name: AppName,
      why: Schema.NonEmptyString,
      often: Schema.NonEmptyString,
      icon: Schema.optionalKey(LinkIcon),
      color: Schema.optionalKey(LinkColor),
      url: Schema.optionalKey(Schema.NonEmptyString),
      workstream: work
    },
    success: Schema.Struct({ app: AppSender, card: AccessMessage }),
    error: InvalidRequest
  }),
  /**
   * `dream notify --app <app> [--title …] [--url …] [--key …] [--quiet] [--dry-run] "text"`, from any process. The
   * result's `outcome` says what happened; none of them is an error. `InvalidRequest` only when the call is wrong:
   * an app that isn't set up, a URL off the project's published one, or text with one of the project's file keys.
   * `dryRun` decides the outcome without sending or keeping anything. Added in November 2026.
   */
  Rpc.make("SendAppNotification", {
    payload: {
      app: AppId,
      text: AppNotificationText,
      title: Schema.optionalKey(AppNotificationTitle),
      url: Schema.optionalKey(Schema.NonEmptyString),
      key: Schema.optionalKey(AppNotificationKey),
      quiet: Schema.Boolean,
      dryRun: Schema.Boolean
    },
    success: AppNotification,
    error: InvalidRequest
  }),
  /** `dream notify list [--app <app>]`: the apps, and what they sent (newest first). Added in November 2026. */
  Rpc.make("ListAppNotifications", {
    payload: { app: Schema.optionalKey(AppId) },
    success: AppNotifications
  }),

  // App links on their Home ------------------------------------------------------------
  /**
   * `dream link add <url> --title … [--icon <symbol|emoji|file>] [--color …]`. `InvalidRequest` when the project
   * already has `AgentLinksPerProject` links on Home, when they removed a link to this URL, or for an image that
   * isn't this project's upload. Added after the first release.
   */
  Rpc.make("AddLink", {
    payload: { url: LinkUrl, title: LinkTitle, icon: Schema.optionalKey(LinkIcon), color: LinkColor },
    success: ProjectLink,
    error: InvalidRequest
  }),
  /**
   * `dream link update <link-id> [--url …] [--title …] [--icon …] [--color …]`; `--icon ""` makes it a monogram.
   * `InvalidRequest` for a link they added, and for a title or icon they've since made their own.
   */
  Rpc.make("UpdateLink", {
    payload: {
      linkId: LinkId,
      url: Schema.optionalKey(LinkUrl),
      title: Schema.optionalKey(LinkTitle),
      icon: Patch(LinkIcon),
      color: Schema.optionalKey(LinkColor)
    },
    success: ProjectLink,
    error: Schema.Union([NotFound, InvalidRequest])
  }),
  /** `dream link remove <link-id>`. `InvalidRequest` for a link they added. */
  Rpc.make("RemoveLink", { payload: { linkId: LinkId }, error: Schema.Union([NotFound, InvalidRequest]) }),
  /** `dream link list`: this project's links, theirs too, and the agent's ones they removed (with `removedAt`). */
  Rpc.make("ListLinks", { success: ProjectLinks }),

  // Media ----------------------------------------------------------------------------
  /**
   * `dream media upload <file>`: reserve a media id, then PUT the bytes to `upload`. Audio is for `AskQuestion`'s
   * previews only; `SendMessage` and `UpdateStatus` refuse it.
   */
  Rpc.make("CreateMediaUpload", {
    payload: {
      filename: Schema.NonEmptyString,
      contentType: MediaContentType,
      sizeBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      caption: Schema.optionalKey(Schema.String),
      /** What `dream` measured of the file, so the phone can lay it out before it loads. Added in November 2026. */
      width: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
      height: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
      durationSeconds: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)))
    },
    success: Schema.Struct({ media: MediaRef, upload: MediaUploadTarget }),
    error: InvalidRequest
  }),

  // Beyond the sandbox ------------------------------------------------------------------
  /** `dream browser`: a recorded Browserbase session. */
  Rpc.make("StartBrowser", { success: BrowserSession, error: UpstreamFailure }),
  /** `dream browser stop <id>`. Closing the CDP connection also ends it. */
  Rpc.make("StopBrowser", {
    payload: { sessionId: BrowserSessionId },
    error: Schema.Union([NotFound, UpstreamFailure])
  }),
  /** `dream browser recording <id>`: a short-lived download URL for the session recording. */
  Rpc.make("GetBrowserRecording", {
    payload: { sessionId: BrowserSessionId },
    success: Schema.Struct({ url: Schema.String, contentType: Schema.String }),
    error: Schema.Union([NotFound, InvalidRequest, UpstreamFailure])
  }),
  /** `dream mac start`. Returns once the Mac is running. */
  Rpc.make("StartMac", { success: MacStatus, error: UpstreamFailure }),
  /** `dream mac` with no subcommand. */
  Rpc.make("GetMac", { success: MacStatus }),
  /** `dream mac ssh -- <cmd>`: fresh short-lived credentials for each session. */
  Rpc.make("GetMacSsh", { success: MacSshAccess, error: Schema.Union([InvalidRequest, UpstreamFailure]) }),
  /** `dream mac stop`. */
  Rpc.make("StopMac", { error: UpstreamFailure }),

  // Usage ------------------------------------------------------------------------------
  /** `dream usage`. */
  Rpc.make("GetUsage", { success: UsageSnapshot, error: NotFound }),
  /** `dream usage`: the limits they set on this project and where it stands against them. Added November 2026. */
  Rpc.make("GetUsageLimits", { success: UsageLimitStanding }),
  /**
   * `dream usage`: what Dream paid to run this project, this month and last, by cost center, including the OpenAI
   * calls its apps made through Dream's gateway. Added November 2026.
   */
  Rpc.make("GetProjectCosts", { success: ProjectCosts }),
  /** `dream machine`: the sandbox's size, and a move that's waiting. Added November 2026. */
  Rpc.make("GetMachine", { success: MachineInfo }),
  /**
   * `dream machine move <size> "<why>"`: move the project to a sandbox of that size once the current turn ends (E2B
   * can't resize one). Asking for the size it already has cancels a waiting move. `InvalidRequest` for an archived
   * project. Added November 2026.
   */
  Rpc.make("MoveMachine", {
    payload: { to: SandboxSize, why: Schema.String },
    success: MachineInfo,
    error: InvalidRequest
  }),

  // Reported by dreamd, not the CLI ----------------------------------------------------
  /** After each turn and whenever the harness reports rate limits. With `limitedUntil`, Dream pauses the project and wakes the agent at reset. */
  Rpc.make("ReportUsage", { payload: { usage: UsageSnapshot } }),
  /**
   * A turn started or finished, with the events it consumed. Drives the "working" state on the phone. A finished
   * turn carries the tokens it used; dreamd builds before that send none.
   */
  Rpc.make("ReportTurn", {
    payload: {
      state: Schema.Literals(["started", "finished"]),
      eventIds: Schema.Array(EventId),
      usage: Schema.optionalKey(TurnUsage),
      /** What the turn asked of the machine. Added November 2026; older builds send none. */
      machine: Schema.optionalKey(MachineUse),
      /**
       * A finished turn the provider turned away: the plan no longer includes the harness, or the sign-in no longer
       * works. dreamd keeps `eventIds` and starts no turn until something new arrives; Dream marks the plan as not
       * working, tells them, and sends `PlanReconnected` once they connect it again. Added December 2026; an older
       * Worker ignores it.
       */
      refused: Schema.optionalKey(PlanRefusal)
    }
  }),
  /**
   * A scheduled task's session (`dream wake --task`) finished: its outcome, its last words and what it used of the
   * model, which the ledger counts for the project like a turn.
   */
  Rpc.make("ReportTask", { payload: TaskReport.fields }),
  /**
   * What the running turn is doing (see `TurnProgress`), shown under "Working" in Chat and on Home until the turn
   * ends or the next report replaces it. Ignored when no turn is running. dreamd only, at most about once a minute.
   * Added after the first release: an older Worker fails it as an unknown request, and dreamd carries on.
   */
  Rpc.make("ReportProgress", {
    payload: {
      line: Schema.optionalKey(ProgressText),
      activeAt: Schema.DateTimeUtc,
      waitingSince: Schema.optionalKey(Schema.DateTimeUtc)
    }
  }),
  /**
   * Keep the sandbox up: a scheduled `--run` command is running, the published app is in use, or the app is taking
   * a relay's delivery ("relay", added after the first release). dreamd sends it about once a minute while any
   * holds, and Dream keeps the sandbox awake for a couple of minutes from then (longer timeouts, like a turn's,
   * stay). Nothing for an archived project.
   */
  Rpc.make("StayAwake", { payload: { reason: Schema.Literals(["command", "app", "relay"]) } }),
  /**
   * dreamd has nothing left to do: the scheduled command, relay delivery or app visit it was awake for is done, no
   * turn is running or waiting, and nobody is using the app. Dream pauses the sandbox now rather than when its
   * timeout runs out, unless something on its side still needs it (a turn, events on their way, a delivery or
   * refresh under way, the minute or so after a turn). Added after the first release; an older API refuses it, and
   * one from before "app" (an app visit that ended) refuses that reason.
   */
  Rpc.make("Sleep", {
    payload: {
      reason: Schema.Literals(["command", "relay", "app"]),
      /** When dreamd last looked and saw nothing to do; anything handed to it after that may not have been seen. */
      checkedAt: Schema.DateTimeUtc
    }
  })
).middleware(SandboxAuth) {}
