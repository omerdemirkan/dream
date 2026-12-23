/**
 * How a project's use of the subscription reads on screen: the settings sheet the settings button in its header opens
 * (amber when it needs a look), and a plan's page from Settings. Pure, so it's tested in Node. Shares are estimates.
 */
import type {
  AccountUsage,
  ModelConnection,
  ModelProvider,
  Project,
  ProjectShare,
  ProjectUsage,
  ProjectUsageGlance,
  UsageLimitReached,
  UsageLimits,
  UsageSnapshot,
  WindowShare
} from "@dream/domain"
import { providerOf } from "@dream/domain"
import { DateTime } from "effect"
import { providerName, resetLabel, timeLabel } from "./format.ts"
import { connectedPlans } from "./plans.ts"
import { planNotice } from "./planSwitch.ts"

/** From this much of the week used, the usage row turns amber and says what's left. */
export const nearLimitPercent = 85

/** The newer of the glance held and one that just arrived, by when each was observed; a tie goes to the arrival. */
export const latestGlance = (
  held: ProjectUsageGlance | undefined,
  arrived: ProjectUsageGlance | undefined
): ProjectUsageGlance | undefined => {
  if (!held) return arrived
  if (!arrived) return held
  return DateTime.isLessThan(arrived.observedAt, held.observedAt) ? held : arrived
}

/** A share as a label: "4%", and "<1%" for a share too small to round to one. */
export const percentLabel = (percent: number) => (percent < 0.5 ? "<1%" : `${Math.round(percent)}%`)

/**
 * The rest of a week, or all their projects' part of it: "0%" when it's none, else as `percentLabel`. The plan page's
 * legend and its Outside Dream row both say it this way, so the two never disagree.
 */
export const partLabel = (percent: number) => (percent <= 0 ? "0%" : percentLabel(percent))

/** Dream reads a plan's windows when a project's turn calls the model; a reading older than this says how old it is. */
export const staleReadingMs = 15 * 60 * 1000

/**
 * "Claude’s figure from 4:37 AM, when a project last ran. Use since then isn’t in it yet.": what a reading this old
 * leaves out, or nothing while it's fresh.
 */
export const readingAge = (
  provider: ModelProvider,
  observedAt: DateTime.Utc,
  now: DateTime.Utc,
  timeZone?: string
): string | undefined =>
  DateTime.toEpochMillis(now) - DateTime.toEpochMillis(observedAt) < staleReadingMs
    ? undefined
    : `${providerName(provider)}’s figure from ${resetLabel(observedAt, now, timeZone)}, when a project last ran. Use since then isn’t in it yet.`

/** One ring's arcs, as fractions of the circle: this project's, then everything else's; the rest is the track. */
export interface RingArcs {
  readonly project: number
  readonly others: number
}

/**
 * Whether the project's usage needs a look, which turns the settings button in its header amber: near the end of the
 * plan's week, or a limit they set holds the project.
 */
export const usageAttention = (
  glance: ProjectUsageGlance | undefined,
  pausedBy: UsageLimitReached | undefined
): boolean => pausedBy !== undefined || (glance?.weekly?.usedPercent ?? 0) >= nearLimitPercent

// ---------------------------------------------------------------------------
// Pieces the project sheet and Settings' plan page share
// ---------------------------------------------------------------------------

/**
 * One window as a bar: what they're looking at (this project in its sheet, all their projects in Settings) in
 * white, everything else in grey, the rest the track.
 */
export interface WindowBarView {
  /** "5 hours", "Week" */
  readonly label: string
  /** "41% used" */
  readonly used: string
  /** "resets 11:40 PM" */
  readonly resets?: string
  /** Bar widths, 0–1: the part in focus, then everything else's. */
  readonly focus: number
  readonly others: number
  readonly nearLimit: boolean
}

/** One project's share of the week, or use outside Dream's. */
export interface ShareRowView {
  readonly key: string
  readonly title: string
  readonly icon?: string
  readonly share: string
  /** Bar width, 0–1, against the largest share listed. */
  readonly bar: number
  /** The project whose sheet this is: drawn in white. */
  readonly current: boolean
  readonly outside: boolean
}

const windowBar = (
  label: string,
  usedPercent: number,
  focusPercent: number,
  resetsAt: DateTime.Utc | undefined,
  now: DateTime.Utc,
  timeZone: string | undefined
): WindowBarView => {
  const used = clamp(usedPercent / 100)
  const focus = clamp(Math.min(focusPercent, usedPercent) / 100)
  return {
    label,
    used: `${Math.round(usedPercent)}% used`,
    ...(resetsAt ? { resets: `resets ${resetLabel(resetsAt, now, timeZone)}` } : {}),
    focus,
    others: used - focus,
    nearLimit: usedPercent >= nearLimitPercent
  }
}

/** What the API calls a project that's gone (`apps/api/src/usage/ProjectUsage.ts`); it has no icon. */
const deletedTitle = "Deleted project"

/**
 * Every project's share, largest first as given, then the deleted ones together as one row, then Outside Dream's;
 * bars against the largest.
 */
const shareRows = (
  projects: ReadonlyArray<ProjectShare>,
  outsideDreamPercent: number | undefined,
  currentId: string | undefined
): ReadonlyArray<ShareRowView> => {
  const isDeleted = (p: ProjectShare) => p.title === deletedTitle && p.icon === undefined && p.projectId !== currentId
  const named = projects.filter((p) => !isDeleted(p))
  const deleted = projects.filter(isDeleted)
  const deletedPercent = deleted.reduce((n, p) => n + p.sharePercent, 0)
  const largest = Math.max(0, ...named.map((p) => p.sharePercent), deletedPercent, outsideDreamPercent ?? 0)
  const bar = (percent: number) => (largest > 0 ? percent / largest : 0)
  return [
    ...named.map((p) => ({
      key: p.projectId,
      title: p.title,
      ...(p.icon ? { icon: p.icon } : {}),
      share: percentLabel(p.sharePercent),
      bar: bar(p.sharePercent),
      current: p.projectId === currentId,
      outside: false
    })),
    ...(deleted.length > 0
      ? [
          {
            key: "deleted",
            title: deleted.length > 1 ? "Deleted projects" : deletedTitle,
            icon: "trash",
            share: percentLabel(deletedPercent),
            bar: bar(deletedPercent),
            current: false,
            outside: false
          }
        ]
      : []),
    ...(outsideDreamPercent !== undefined
      ? [
          {
            key: "outside",
            title: "Outside Dream",
            share: partLabel(outsideDreamPercent),
            bar: bar(outsideDreamPercent),
            current: false,
            outside: true
          }
        ]
      : [])
  ]
}

/** Near the limit: what's left and until when, the same words in the sheet and in Settings. */
const limitCallout = (
  usedPercent: number,
  resetsAt: DateTime.Utc | undefined,
  now: DateTime.Utc,
  timeZone?: string
) => ({
  left: `${100 - Math.round(usedPercent)}% of your week is left`,
  rest: `${resetsAt ? `, until ${resetLabel(resetsAt, now, timeZone)}` : ""}. If it runs out, your projects pause and pick up on their own when it resets.`
})

// ---------------------------------------------------------------------------
// A project's settings sheet
// ---------------------------------------------------------------------------

/** A project's settings sheet, opened from the settings button in its header: what it used, and its settings' rows. */
export interface ProjectSettingsView {
  /** "This project has used 4% of your ChatGPT week and 12% of this five-hour session." */
  readonly used: string
  /** In amber, when something holds the project or its plan runs low: what, and the way out. */
  readonly alert?: string
  /** The Limits row's answer: "None", "Up to 25%", or "Paused at 4%" in amber. */
  readonly limits: { readonly value: string; readonly need: boolean }
  /** The Plan row, with more than one plan connected or a move to speak of. */
  readonly plan?: PlanRowView
}

export interface PlanRowView {
  /** "ChatGPT", "Moving to Claude", or "Didn’t move" in amber. */
  readonly value: string
  readonly need: boolean
  /** A move waits: a spinner beside the value. */
  readonly busy: boolean
  /** Under the row's title when the plan runs low and the other has room: "Your Claude plan has 62% of its week left." */
  readonly note?: string
}

/** Where the project stands against its limits, for their fields on the Limits page. */
export interface LimitsView {
  readonly project: LimitRow
  readonly planLeft: LimitRow
}

export interface LimitRow {
  /** The limit, or undefined when it isn't set. */
  readonly value: number | undefined
  /** "About 21% used so far", "38% left now"; absent when the week isn't known. */
  readonly note?: string
  /** This is the limit holding the project. */
  readonly reached: boolean
}

/** A connection's pause that still holds. */
const pauseOf = (connection: ModelConnection | undefined, now: DateTime.Utc) => {
  const limited = connection?.usage?.limitedUntil
  return limited && DateTime.isGreaterThan(limited.until, now) ? limited : undefined
}

/**
 * Their other connected plan, when it could take the project now: not paused, and not near the end of its week.
 * `left` only when Dream knows how much of its week is used.
 */
export const roomyOtherPlan = (
  connections: ReadonlyArray<ModelConnection>,
  provider: ModelProvider,
  now: DateTime.Utc
): { readonly provider: ModelProvider; readonly left?: number } | undefined => {
  const other = connections.find((c) => c.provider !== provider && c.status === "connected")
  if (other === undefined || pauseOf(other, now)) return undefined
  const week = other.usage?.weekly
  if (week !== undefined && week.usedPercent >= nearLimitPercent) return undefined
  return { provider: other.provider, ...(week === undefined ? {} : { left: leftOf(week.usedPercent) }) }
}

const leftOf = (usedPercent: number) => 100 - Math.round(usedPercent)

/** The Limits row's answer. */
const limitsValue = (limits: UsageLimits, reached: UsageLimitReached | undefined) => {
  if (reached)
    return {
      value: reached.limit === "project" ? `Paused at ${reached.percent}%` : `Paused at ${reached.percent}% left`,
      need: true
    }
  const { projectWeekPercent: cap, planLeftPercent: floor } = limits
  if (cap !== undefined && floor !== undefined) return { value: "Two set", need: false }
  if (cap !== undefined) return { value: `Up to ${cap}%`, need: false }
  if (floor !== undefined) return { value: `Stops at ${floor}% left`, need: false }
  return { value: "None", need: false }
}

/** A window this project worked in, known as of Dream's last reading (not one that reset since). */
const readWindow = (window: WindowShare | undefined) => (window?.resetSinceReading === undefined ? window : undefined)

/**
 * The project's settings sheet. `connections` are their plans (`ListModelConnections`): the project's says when the
 * plan itself paused it (its five hours or its week ran out), and the other's whether a move would help.
 */
export const projectSettings = (
  usage: ProjectUsage,
  project: Pick<Project, "harness" | "planSwitch">,
  connections: ReadonlyArray<ModelConnection>,
  now: DateTime.Utc,
  timeZone?: string
): ProjectSettingsView => {
  const name = providerName(usage.provider)
  // `weekWindow` is there whether or not this project worked this week; APIs from before it send `weekly` alone.
  const week = readWindow(usage.weekWindow ?? usage.weekly)
  const session = readWindow(usage.fiveHourWindow)
  const reached = usage.limitReached
  const paused = pauseOf(
    connections.find((c) => c.provider === usage.provider && c.status === "connected"),
    now
  )
  const nearLimit = week !== undefined && week.usedPercent >= nearLimitPercent
  const resets = week?.resetsAt ? resetLabel(week.resetsAt, now, timeZone) : undefined

  const used =
    usage.billing === "apiKey"
      ? "It runs on an API key, so there’s no weekly limit to share."
      : week === undefined
        ? `Dream doesn’t know yet how much of your ${name} week this project has used.`
        : `This project has used ${percentLabel(week.projectPercent)} of your ${name} week${
            session === undefined ? "" : ` and ${percentLabel(session.projectPercent)} of this five-hour session`
          }.`
  const alert = reached
    ? `${
        reached.limit === "project"
          ? `Paused at its ${reached.percent}% limit.`
          : `Paused to keep ${reached.percent}% of your week free.`
      } It picks up when you ${reached.limit === "project" ? "raise" : "lower"} or clear the limit${
        resets ? `, or when your week resets ${resets}` : ""
      }.`
    : paused
      ? `Paused until ${resetLabel(paused.until, now, timeZone)}: ${
          paused.window === "fiveHour" ? "your five hours ran out" : `your ${name} week ran out`
        }. It picks up on its own then.`
      : nearLimit
        ? `Your ${name} week is nearly used up. If it runs out, this project pauses until ${resets ?? "it resets"}, then picks up on its own.`
        : undefined

  // A move would help when the plan runs low or its week ran out, and the other has room.
  const trouble = nearLimit || paused?.window === "weekly"
  const other =
    trouble && project.planSwitch?.state !== "waiting" ? roomyOtherPlan(connections, usage.provider, now) : undefined
  const plan = planRow(project, connections, now, other)
  return {
    used,
    ...(alert === undefined ? {} : { alert }),
    limits: limitsValue(usage.limits ?? {}, reached),
    ...(plan === undefined ? {} : { plan })
  }
}

const planRow = (
  project: Pick<Project, "harness" | "planSwitch">,
  connections: ReadonlyArray<ModelConnection>,
  now: DateTime.Utc,
  other: { readonly provider: ModelProvider; readonly left?: number } | undefined
): PlanRowView | undefined => {
  const notice = planNotice(project, connectedPlans(connections), now)
  const move = project.planSwitch
  if (move?.state === "waiting") return { value: `Moving to ${providerName(move.to)}`, need: false, busy: true }
  if (notice) return { value: "Didn’t move", need: true, busy: false }
  if (connectedPlans(connections).length < 2) return undefined
  return {
    value: providerName(providerOf(project.harness)),
    need: false,
    busy: false,
    ...(other?.left === undefined
      ? {}
      : { note: `Your ${providerName(other.provider)} plan has ${other.left}% of its week left.` })
  }
}

/** Each limit as its field shows it, with a quiet line on where the project stands against it. */
export const limitsView = (usage: ProjectUsage): LimitsView => {
  const week = usage.weekWindow ?? usage.weekly
  const limits = usage.limits ?? {}
  const reached = usage.limitReached
  return {
    project: {
      value: limits.projectWeekPercent,
      ...(week && limits.projectWeekPercent !== undefined
        ? { note: `About ${percentLabel(week.projectPercent)} used so far` }
        : {}),
      reached: reached?.limit === "project"
    },
    planLeft: {
      value: limits.planLeftPercent,
      ...(week && limits.planLeftPercent !== undefined ? { note: `${leftOf(week.usedPercent)}% left now` } : {}),
      reached: reached?.limit === "planLeft"
    }
  }
}

/** A limit as typed: whole percents 1–99, and anything else (empty, 0) clears it. */
export const parseLimit = (text: string): number | undefined => {
  const digits = text.replace(/[^0-9]/g, "")
  if (digits === "") return undefined
  const value = Number.parseInt(digits, 10)
  return value < 1 ? undefined : Math.min(99, value)
}

/** The limits with one changed. */
export const withLimit = (
  limits: UsageLimits,
  which: "project" | "planLeft",
  value: number | undefined
): UsageLimits => {
  const key = which === "project" ? "projectWeekPercent" : "planLeftPercent"
  const { [key]: _, ...rest } = limits
  return value === undefined ? rest : { ...rest, [key]: value }
}

const clamp = (fraction: number) => Math.min(1, Math.max(0, fraction))

// ---------------------------------------------------------------------------
// Settings' plans (Deck v3, usage in Settings option B; the page from Settings direction B)
// ---------------------------------------------------------------------------

export interface PlanCard {
  /** "ChatGPT Pro" */
  readonly title: string
  /** "62% of this week left", "paused until 3:40 PM", or "Connected" while nothing is known. */
  readonly detail: string
  /** The week is nearly used up (or a limit is hit): amber border, callout and bars. */
  readonly nearLimit: boolean
  readonly callout?: { readonly left: string; readonly rest: string }
  /** The five hours and the week, all their projects together in white. */
  readonly windows: ReadonlyArray<WindowBarView>
  /** Every project's share of the week, on the plan's page; empty when the API can't say (it predates `GetAccountUsage`). */
  readonly projects: ReadonlyArray<ShareRowView>
  /** Shown with the shares, which it explains. */
  readonly footnote?: string
}

/**
 * A plan's window as far as Dream knows it now: `GetAccountUsage`'s, split between their projects and the rest, or
 * else the connection's own reading, all of it unsplit. Absent when neither has it, or when it reset after Dream
 * last read it (nothing is known of the new one).
 */
export const knownWindow = (
  connection: ModelConnection,
  account: AccountUsage | undefined,
  name: "fiveHour" | "weekly",
  now: DateTime.Utc
):
  | {
      readonly usedPercent: number
      readonly dreamPercent: number
      readonly resetsAt?: DateTime.Utc | undefined
      readonly split: boolean
    }
  | undefined => {
  const split = account?.[name]
  if (split) return split.resetSinceReading === undefined ? { ...split, split: true } : undefined
  const whole = connection.usage?.[name]
  if (whole === undefined || (whole.resetsAt !== undefined && !DateTime.isGreaterThan(whole.resetsAt, now))) {
    return undefined
  }
  return { usedPercent: whole.usedPercent, dreamPercent: 0, resetsAt: whole.resetsAt, split: false }
}

/** When a plan's window reset after Dream last read it, if it has. */
export const resetSinceReading = (
  connection: ModelConnection,
  account: AccountUsage | undefined,
  name: "fiveHour" | "weekly",
  now: DateTime.Utc
): DateTime.Utc | undefined => {
  const split = account?.[name]
  if (split) return split.resetSinceReading
  const resetsAt = connection.usage?.[name]?.resetsAt
  return resetsAt !== undefined && !DateTime.isGreaterThan(resetsAt, now) ? resetsAt : undefined
}

/** Whether a subscription's week is nearly used up, or one of its limits is hit. */
export const snapshotNearLimit = (usage: UsageSnapshot | undefined) =>
  usage !== undefined &&
  (usage.limitedUntil !== undefined || (usage.weekly !== undefined && usage.weekly.usedPercent >= nearLimitPercent))

/** The amber dot on Home's profile button: shown only when a connected subscription is near its limit. */
export const profileHint = (connections: ReadonlyArray<ModelConnection>) =>
  connections.some((c) => c.status === "connected" && snapshotNearLimit(c.usage))

/**
 * A connected subscription in Settings. `account` (`GetAccountUsage`) is newer than the connection's own usage
 * and splits each window between their projects and the rest; without it, the windows come from the connection,
 * drawn all grey because nothing says how much of them was Dream's, and there are no project shares.
 */
export const planCard = (
  connection: ModelConnection,
  account: AccountUsage | undefined,
  now: DateTime.Utc,
  timeZone?: string
): PlanCard => {
  const usage = connection.usage
  const title = usage?.plan ?? account?.plan ?? providerName(connection.provider)
  const week = knownWindow(connection, account, "weekly", now)
  const nearLimit = usage?.limitedUntil !== undefined || (week !== undefined && week.usedPercent >= nearLimitPercent)
  const bar = (label: string, name: "fiveHour" | "weekly") => {
    const window = knownWindow(connection, account, name, now)
    return window ? [windowBar(label, window.usedPercent, window.dreamPercent, window.resetsAt, now, timeZone)] : []
  }
  const projects = account ? shareRows(account.projects, account.outsideDreamPercent, undefined) : []
  const five = knownWindow(connection, account, "fiveHour", now)
  const detail = usage?.limitedUntil
    ? `paused until ${timeLabel(usage.limitedUntil.until, timeZone)}`
    : week
      ? `${100 - Math.round(week.usedPercent)}% of this week left`
      : five
        ? `${100 - Math.round(five.usedPercent)}% left for now`
        : "Connected"
  return {
    title,
    detail,
    nearLimit,
    ...(nearLimit && week ? { callout: limitCallout(week.usedPercent, week.resetsAt, now, timeZone) } : {}),
    windows: [...bar("5 hours", "fiveHour"), ...bar("Week", "weekly")],
    projects,
    ...(projects.length > 0
      ? {
          footnote: "Shares are estimates."
        }
      : {})
  }
}
