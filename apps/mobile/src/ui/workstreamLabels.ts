/**
 * The labels Chat puts on the messages of each workstream, while two or more are active; with one active or none,
 * nothing is labeled, as before workstreams.
 */
import type { Message, MessageId, StatusCard, WorkstreamId } from "@dream/domain"

/** Each workstream's title, by id, while two or more are active. */
export const labelsOf = (status: StatusCard): ReadonlyMap<WorkstreamId, string> | undefined => {
  const all = status.workstreams ?? []
  if (all.filter((w) => w.state === "active").length < 2) return undefined
  return new Map(all.map((w) => [w.id, w.title]))
}

/** The label of a thread's first message, while messages are labeled. */
export const labelOf = (
  messages: ReadonlyArray<Message>,
  messageId: MessageId,
  labels: ReadonlyMap<WorkstreamId, string> | undefined
): string | undefined => {
  const workstream = messages.find((m) => m.id === messageId)?.workstream
  return workstream === undefined ? undefined : labels?.get(workstream)
}
