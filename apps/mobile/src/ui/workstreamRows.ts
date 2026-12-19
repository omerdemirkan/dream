/**
 * The project's workstreams as the note above Chat shows them while two or more are active (`noteView.ts`): a row
 * each, waiting ones in amber with what they ask, and the labels Chat puts on their messages.
 */
import type { AskMessage, Message, StatusCard, Workstream, WorkstreamId } from "@dream/domain"
import { cardRows, doneLine, moreLine, needLine, workstreamWaits } from "@dream/domain"
import type { DateTime } from "effect"
import { needsThem } from "./asks.ts"
import { accessLabel } from "./describe.ts"
import { plainText } from "./markdownParse.ts"

/** A workstream's row: its title, and where it stands, or what it waits on them for. */
export interface RowView {
  readonly id: WorkstreamId
  readonly title: string
  /** The workstream's line, or while it waits on them, what it asks (in amber). */
  readonly line: string | undefined
  readonly waiting: AskMessage | undefined
}

/** The rows while two or more workstreams are active (`cardRows`). */
export interface RowsView {
  readonly rows: ReadonlyArray<RowView>
  /** The last row past the cap: "2 more: Android?, Onboarding". */
  readonly more: { readonly text: string; readonly waiting: boolean } | undefined
  /** The folded line for what finished lately. */
  readonly done: { readonly text: string; readonly others: number } | undefined
  /** Every active workstream, in the rows' order, as the opened note lists them. */
  readonly all: ReadonlyArray<RowView>
}

/**
 * What each workstream labels its messages with, while two or more are active; with one active or none, nothing is
 * labeled, as before workstreams.
 */
export const labelsOf = (status: StatusCard): ReadonlyMap<WorkstreamId, string> | undefined => {
  const all = status.workstreams ?? []
  if (all.filter((w) => w.state === "active").length < 2) return undefined
  return new Map(all.map((w) => [w.id, w.title]))
}

export const rowsOf = (
  status: StatusCard,
  messages: ReadonlyArray<Message>,
  now: DateTime.Utc
): RowsView | undefined => {
  const card = cardRows(status.workstreams, workstreamWaits(messages), now)
  if (card === undefined) return undefined
  const ask = (id: Message["id"] | undefined) =>
    id === undefined ? undefined : messages.find((m): m is AskMessage => m.id === id && needsThem(m))
  const row = (workstream: Workstream, waitingOn: Message["id"] | undefined): RowView => {
    const waiting = ask(waitingOn)
    return {
      id: workstream.id,
      title: workstream.title,
      line: waiting ? askLine(waiting, status) : workstream.now,
      waiting
    }
  }
  const rows = card.rows.map((r) => row(r.workstream, r.waitingOn))
  const more = card.more.map((r) => row(r.workstream, r.waitingOn))
  return {
    rows,
    more: card.more.length === 0 ? undefined : { text: moreLine(card.more), waiting: more.some((r) => r.waiting) },
    done: doneLine(card.done),
    all: [...rows, ...more]
  }
}

/** An ask as one amber line: the need it's pinned to, else what it asks for. */
export const askLine = (ask: AskMessage, status: StatusCard): string => {
  const pinned = status.milestones.flatMap((m) => m.needs).find((n) => n.messageId === ask.id)
  if (pinned) return needLine(pinned.what)
  if (ask._tag === "Question") return plainText(ask.question)
  const service = accessLabel(ask.request)
  if (ask.request._tag === "Notifications") return `${service} asks to notify you`
  return ask.request._tag === "Apple"
    ? "Needs your App Store Connect key"
    : ask.request._tag === "Key" || ask.request._tag === "File"
      ? `Needs your ${service} key`
      : `Needs ${service}`
}
