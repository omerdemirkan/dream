/**
 * What the agent's note pinned above Chat shows (`StatusCard.note`, mocks/screens/status-directions/a-note.html), from
 * a project's state: its line folded, its blocks opened, and Dream's own word on a pause above both. A project whose
 * agent hasn't written a note gets one made from what its card already says (`standIn`).
 */
import {
  type AskMessage,
  askHeadline,
  type Harness,
  linkHost,
  type MessageId,
  type NoteMedia,
  noteBlocksShown,
  noteLineOnCard,
  notePinned,
  type PlanStep,
  type StatusCard,
  type UsageLimitReached
} from "@dream/domain"
import { DateTime } from "effect"
import { milestoneDate, sameDay, timeLabel } from "../data/format.ts"
import { aheadLabel } from "../data/presence.ts"
import type { ProjectState } from "../data/projectState.ts"
import { needsThem } from "./asks.ts"
import { type RowsView, rowsOf } from "./workstreamRows.ts"

/** One block of the opened note, ready to draw. */
export type NoteBlockView =
  | { readonly _tag: "Prose"; readonly text: string }
  | { readonly _tag: "Plan"; readonly steps: ReadonlyArray<PlanStep> }
  | { readonly _tag: "Media"; readonly items: ReadonlyArray<NoteMedia> }
  | {
      readonly _tag: "Ask"
      readonly messageId: MessageId
      /** The message, when the app has it loaded; tapping opens it either way. */
      readonly message: AskMessage | undefined
      /** From the message (`askHeadline`), so the note and Chat say the same. */
      readonly heading: string
      readonly text: string | undefined
      /** An access request for later ("around Thursday"): drawn dashed, and says when. */
      readonly later: string | undefined
    }
  | { readonly _tag: "When"; readonly text: string; readonly label: string | undefined }
  | {
      readonly _tag: "Link"
      readonly url: string
      readonly title: string
      readonly host: string
      readonly reason: string
    }
  | { readonly _tag: "Workstreams"; readonly rows: RowsView }

/** A pause Dream set (`pausedUntil`): the agent can't update its note while it lasts, so the app says it. */
export interface PauseView {
  readonly text: string
  readonly until: DateTime.Utc
}

export type NoteView =
  /** The agent pins nothing: nothing above Chat. */
  | { readonly _tag: "None" }
  | {
      readonly _tag: "Note"
      readonly line: string
      /** Small and plain on one line, with no surface (not while paused). */
      readonly quiet: boolean
      /** An ask in the note (or a workstream in it waiting on them) is still open: the note carries the amber accent. */
      readonly ask: boolean
      readonly pause: PauseView | undefined
      readonly blocks: ReadonlyArray<NoteBlockView>
      /** Blocks this build can't show were left out ("Update Dream to see the rest of this note."). */
      readonly skipped: boolean
      /**
       * Opening it shows more than it does above Chat: a block, a pause, the notice of blocks left out, or the rest
       * of a line that was cut there. Otherwise it's only its line, and doesn't open.
       */
      readonly opens: boolean
      /**
       * "I wrote this 6 minutes ago, and I keep it current." Absent when the agent didn't write it (`standIn`), so
       * the note doesn't claim to be its.
       */
      readonly written: string | undefined
    }

/** When the agent wrote its note, as the footer says it: "6 minutes ago", "at 7:01 this morning", "on Tuesday". */
export const writtenWhen = (at: DateTime.Utc, now: DateTime.Utc, timeZone?: string): string => {
  const minutes = Math.floor((DateTime.toEpochMillis(now) - DateTime.toEpochMillis(at)) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes === 1) return "a minute ago"
  if (minutes < 60) return `${minutes} minutes ago`
  if (minutes < 120) return "an hour ago"
  if (minutes < 180) return "2 hours ago"
  const date = DateTime.toDateUtc(at)
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", ...(timeZone ? { timeZone } : {}) }).format(
      date
    )
  )
  const clock = timeLabel(at, timeZone)
  if (sameDay(at, now, timeZone)) {
    const part = hour < 12 ? "this morning" : hour < 17 ? "this afternoon" : "this evening"
    return `at ${clock.replace(/ [AP]M$/, "")} ${part}`
  }
  if (sameDay(at, DateTime.subtract(now, { days: 1 }), timeZone)) return `yesterday at ${clock}`
  const fmt = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", timeZone ? { ...options, timeZone } : options).format(date)
  return minutes < 6 * 24 * 60 ? `on ${fmt({ weekday: "long" })}` : `on ${fmt({ month: "short", day: "numeric" })}`
}

/** How long until `at`, under a When block's sentence: "In 1 hr 10 min" soon, else "Tomorrow, 7:00". */
export const whenLabel = (at: DateTime.Utc, now: DateTime.Utc, timeZone?: string): string | undefined => {
  const minutes = Math.round((DateTime.toEpochMillis(at) - DateTime.toEpochMillis(now)) / 60_000)
  if (minutes < 0) return undefined
  if (minutes < 1) return "Any moment"
  if (minutes < 60) return `In ${minutes} min`
  if (minutes < 6 * 60) {
    const hours = Math.floor(minutes / 60)
    const rest = minutes % 60
    return rest === 0 ? `In ${hours} hr` : `In ${hours} hr ${rest} min`
  }
  return milestoneDate(at, now, timeZone)
}

const planName = (harness: Harness) => (harness === "codex" ? "ChatGPT" : "Claude")

/** Dream's sentence for a pause, as the header says it, in full. */
export const pauseText = (
  until: DateTime.Utc,
  by: UsageLimitReached | undefined,
  harness: Harness,
  now: DateTime.Utc,
  timeZone?: string
): string => {
  const when = aheadLabel(until, now, timeZone)
  if (by === undefined) return `Paused until ${when}, when your ${planName(harness)} usage resets.`
  return by.limit === "project"
    ? `Paused at the ${by.percent}% limit you set for this project, until you raise it or ${when}.`
    : `Paused to keep ${by.percent}% of your plan free, until you change that or ${when}.`
}

/** Whether a note has more to show opened than its line above Chat does (`opens`). */
const opensOf = (note: {
  readonly line: string
  readonly quiet: boolean
  readonly pause: PauseView | undefined
  readonly blocks: ReadonlyArray<NoteBlockView>
  readonly skipped: boolean
}) => note.blocks.length > 0 || note.pause !== undefined || note.skipped || !noteLineOnCard(note.line, note.quiet).whole

/** The note's view; while the agent hasn't written one, the one `standIn` makes. `timeZone` is for tests. */
export const noteOf = (state: ProjectState, now: DateTime.Utc, timeZone?: string): NoteView => {
  const { status, messages } = state
  const note = status.note
  if (note === undefined) return standIn(state, now, timeZone)
  if (!notePinned(note)) return { _tag: "None" }
  const blocks: Array<NoteBlockView> = []
  let skipped = false
  for (const block of noteBlocksShown(note, messages)) {
    switch (block._tag) {
      case "Prose":
        blocks.push(block)
        break
      case "Plan":
        if (block.steps.length > 0) blocks.push(block)
        break
      case "Media":
        if (block.items.length > 0) blocks.push({ _tag: "Media", items: block.items.slice(0, 3) })
        break
      case "Ask": {
        const message = messages.find((m): m is AskMessage => m.id === block.messageId && m._tag !== "Text")
        blocks.push({
          _tag: "Ask",
          messageId: block.messageId,
          message,
          heading: message ? askHeadline(message) : (block.text ?? "Something for you in Chat"),
          text: message ? block.text : undefined,
          later: message?._tag === "Access" ? message.when : undefined
        })
        break
      }
      case "When":
        blocks.push({
          _tag: "When",
          text: block.text,
          label: block.at === undefined ? undefined : whenLabel(block.at, now, timeZone)
        })
        break
      case "Link": {
        const host = linkHost(block.url)
        blocks.push({ _tag: "Link", url: block.url, title: block.title ?? host, host, reason: block.reason })
        break
      }
      case "Workstreams": {
        const rows = rowsOf(status, messages, now)
        if (rows !== undefined) blocks.push({ _tag: "Workstreams", rows })
        break
      }
      case "Unsupported":
        skipped = true
        break
    }
  }
  const pause = pauseOf(status, state.project.harness, now, timeZone)
  const shown = {
    line: note.line.replace(/\s+/g, " ").trim(),
    quiet: note.quiet === true && pause === undefined,
    pause,
    blocks,
    skipped
  }
  return {
    _tag: "Note",
    ...shown,
    ask: asksOf(blocks),
    opens: opensOf(shown),
    written: `I wrote this ${writtenWhen(note.writtenAt, now, timeZone)}, and I keep it current.`
  }
}

const asksOf = (blocks: ReadonlyArray<NoteBlockView>) =>
  blocks.some((b) => b._tag === "Ask" || (b._tag === "Workstreams" && b.rows.all.some((r) => r.waiting)))

const askBlock = (message: AskMessage): NoteBlockView => ({
  _tag: "Ask",
  messageId: message.id,
  message,
  heading: askHeadline(message),
  text: undefined,
  later: undefined
})

/**
 * The note for a project whose agent hasn't written one, from what its card already says, so nothing above Chat is
 * the old card's milestone track: the card's `now` as the line (nothing pinned without one), and opened, only what
 * maps honestly onto a note: a row per workstream while two or more are active, and the first question or access
 * request waiting on them (one no waiting row already stands for). Small and plain when that's all there is and
 * the line fits one line. It carries no "I wrote this", since the agent didn't.
 */
const standIn = (state: ProjectState, now: DateTime.Utc, timeZone: string | undefined): NoteView => {
  const { status, messages } = state
  const line = status.now?.replace(/\s+/g, " ").trim()
  if (line === undefined || line === "") return { _tag: "None" }
  const blocks: Array<NoteBlockView> = []
  const rows = rowsOf(status, messages, now)
  if (rows !== undefined) blocks.push({ _tag: "Workstreams", rows })
  const shown = new Set(rows?.all.flatMap((r) => (r.waiting ? [r.waiting.id] : [])) ?? [])
  const ask = messages.find((m): m is AskMessage => needsThem(m) && !shown.has(m.id))
  if (ask !== undefined) blocks.push(askBlock(ask))
  const pause = pauseOf(status, state.project.harness, now, timeZone)
  const made = {
    line,
    quiet: blocks.length === 0 && pause === undefined && noteLineOnCard(line, true).whole,
    pause,
    blocks,
    skipped: false
  }
  return { _tag: "Note", ...made, ask: asksOf(blocks), opens: opensOf(made), written: undefined }
}

const pauseOf = (
  status: StatusCard,
  harness: Harness,
  now: DateTime.Utc,
  timeZone: string | undefined
): PauseView | undefined => {
  const until = status.pausedUntil
  if (until === undefined || !DateTime.isGreaterThan(until, now)) return undefined
  return { until, text: pauseText(until, status.pausedBy, harness, now, timeZone) }
}
