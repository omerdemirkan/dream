/**
 * The agent's note: what the agent pins above Chat in its own words, in place of the fixed Status card
 * (mocks/screens/status-directions/a-note.html, direction A). Added December 2026.
 *
 * Collapsed, it is one plain line (two at most). Opened, it is a short note made of the blocks that fit the moment,
 * and only those: prose, a plan when there really is an order of steps, pictures or recordings with captions, an ask
 * that stands for the open question or access request in Chat, a "next at …" line, and links that each carry the
 * agent's reason for being there. A calm project's note is a quiet line; a note with no line pins nothing.
 *
 * It lives on the Status card (`StatusCard.note`). Absent there means the agent hasn't written one: apps from December
 * 2026 then pin the card's `now` sentence in its place (nothing without one), and older ones show the card. The agent writes the whole note at once (`dream note`, `UpdateStatus.note`); Dream checks it against
 * `NoteLimits` (`noteProblems` in Status.ts) and stamps `writtenAt`.
 *
 * Forward compatibility: a phone can be a build behind, so a block it can't decode (a kind added later, or a shape
 * it doesn't know) decodes as `Unsupported` in its place rather than failing the card. The note itself is a struct,
 * so later fields are additive.
 */
import { Option, Schema, SchemaGetter } from "effect"
import { MediaId, MessageId } from "./Ids.ts"
import { isOpenAsk, type Message } from "./Message.ts"
import { MediaRef } from "./Media.ts"

/** A plan step's state, as a milestone's: done, the one being worked on, or still to come. */
export const PlanStepState = Schema.Literals(["done", "current", "upcoming"])
export type PlanStepState = typeof PlanStepState.Type

export const PlanStep = Schema.Struct({
  title: Schema.String,
  state: PlanStepState,
  /** One small line under the title, e.g. "Needs your Apple Developer account". */
  detail: Schema.optionalKey(Schema.String)
})
export type PlanStep = typeof PlanStep.Type

/** A picture or recording in the note: tapping it opens it full screen. */
export const NoteMedia = Schema.Struct({
  media: MediaRef,
  /** A few words in bold under it, e.g. "Calendar first". */
  title: Schema.optionalKey(Schema.String),
  /** What it shows; else the upload's own caption, if any. */
  caption: Schema.optionalKey(Schema.String)
})
export type NoteMedia = typeof NoteMedia.Type

const textBlocks = {
  /** A short paragraph in the agent's words. */
  Prose: { text: Schema.String },
  /** Ordered steps, each done, current or upcoming: only when there really is an order of steps. */
  Plan: { steps: Schema.Array(PlanStep) },
  /**
   * The open question or access request in Chat this stands for. Apps show it only while that message is open
   * (`noteBlocksShown`), so the note and Chat never disagree; its heading comes from the message.
   */
  Ask: { messageId: MessageId, text: Schema.optionalKey(Schema.String) },
  /** When something happens next, as a sentence ("Next run tomorrow at 7:00."), and the time if there is one. */
  When: { text: Schema.String, at: Schema.optionalKey(Schema.DateTimeUtc) },
  /** A link, with the agent's reason for putting it here, shown under its title. Only https. */
  Link: { url: Schema.String, title: Schema.optionalKey(Schema.String), reason: Schema.String },
  /** The project's active workstreams, from the card's `workstreams`: a row each, as the card shows them. */
  Workstreams: {}
}

/** A block of the note, as stored and sent to phones. */
export const NoteBlock = Schema.TaggedUnion({
  ...textBlocks,
  Media: { items: Schema.Array(NoteMedia) },
  /** Stands in for a block this build can't read (a later kind). Never written by the agent. */
  Unsupported: {}
})
export type NoteBlock = typeof NoteBlock.Type

const blockJson = Schema.toCodecJson(NoteBlock)
const decodeBlockJson = Schema.decodeUnknownOption(blockJson)
const encodeBlockJson = Schema.encodeSync(blockJson)
const isNoteBlock = Schema.is(NoteBlock)
const unsupportedBlock: NoteBlock = NoteBlock.cases.Unsupported.make({})

/**
 * One block on the wire: any JSON in, and a block this build can't decode comes out as `Unsupported` rather than
 * failing the note (and with it the card, the Snapshot and Chat).
 */
export const TolerantNoteBlock = Schema.Unknown.pipe(
  Schema.decodeTo(Schema.toType(NoteBlock), {
    decode: SchemaGetter.transform((raw: unknown) =>
      Option.getOrElse(decodeBlockJson(raw), () => (isNoteBlock(raw) ? raw : unsupportedBlock))
    ),
    encode: SchemaGetter.transform((block: NoteBlock) => encodeBlockJson(block))
  })
)

export const StatusNote = Schema.Struct({
  /**
   * The line shown collapsed above Chat, and under the project's name on Home (as `now`). Absent: the agent chose to
   * pin nothing, and nothing is shown above Chat.
   */
  line: Schema.optionalKey(Schema.String),
  /**
   * All is well and nothing is asked of them: apps show the line small and plain, on one line, with no surface
   * around it (`noteLineOnCard`). Opened, the note is as any other.
   */
  quiet: Schema.optionalKey(Schema.Boolean),
  /** Shown, in order, when they open the note. Empty for a one-liner. */
  blocks: Schema.Array(TolerantNoteBlock),
  /** When the agent wrote it ("I wrote this 6 minutes ago"); set by Dream. */
  writtenAt: Schema.DateTimeUtc
})
export type StatusNote = typeof StatusNote.Type

/**
 * Whether the agent has written a note, as each delivery to dreamd carries it (`DaemonRpcs.Deliver`), so a turn's
 * prompt can say what's above Chat while it hasn't: `Unwritten` with the card's `now` sentence, which apps pin in the
 * note's place, or without one when nothing is pinned (`notePresenceOf` in Status.ts). Added December 2026.
 */
export const NotePresence = Schema.TaggedUnion({
  Written: {},
  Unwritten: { now: Schema.optionalKey(Schema.String) }
})
export type NotePresence = typeof NotePresence.Type

// ---------------------------------------------------------------------------
// What the agent sends (`UpdateStatus.note`)
// ---------------------------------------------------------------------------

/** A picture or recording as the agent sends it: an upload's id (`dream media upload`). */
export const NoteMediaInput = Schema.Struct({
  media: MediaId,
  title: Schema.optionalKey(Schema.String),
  caption: Schema.optionalKey(Schema.String)
})
export type NoteMediaInput = typeof NoteMediaInput.Type

export const NoteBlockInput = Schema.TaggedUnion({
  ...textBlocks,
  Media: { items: Schema.Array(NoteMediaInput) }
})
export type NoteBlockInput = typeof NoteBlockInput.Type

/** A whole note. No line and no blocks pins nothing; blocks need a line. */
export const NoteInput = Schema.Struct({
  line: Schema.optionalKey(Schema.String),
  quiet: Schema.optionalKey(Schema.Boolean),
  blocks: Schema.optionalKey(Schema.Array(NoteBlockInput))
})
export type NoteInput = typeof NoteInput.Type

/** What Dream holds a note to; `noteProblems` (Status.ts) says which are broken. */
export const NoteLimits = {
  /** Characters in the collapsed line; it must also fit two lines above Chat, or one when quiet (`noteLineOnCard`). */
  lineChars: 120,
  blocks: 5,
  proseChars: 400,
  planSteps: 8,
  stepChars: 80,
  mediaItems: 3,
  mediaTitleChars: 40,
  captionChars: 120,
  /** One ask per note: the one thing that needs them. */
  asks: 1,
  askChars: 240,
  whenChars: 120,
  links: 2,
  linkTitleChars: 60,
  reasonChars: 160
} as const

// ---------------------------------------------------------------------------
// Reading a note
// ---------------------------------------------------------------------------

/** Whether the note pins anything: false when the agent chose to pin nothing. */
export const notePinned = (note: StatusNote): note is StatusNote & { readonly line: string } => note.line !== undefined

/** The note's ask blocks' messages. */
export const noteAsks = (note: StatusNote): ReadonlyArray<MessageId> =>
  note.blocks.flatMap((block) => (block._tag === "Ask" ? [block.messageId] : []))

/** The note without the asks `stillOpen` says are no longer open. */
export const withoutClosedAsks = (note: StatusNote, stillOpen: (id: MessageId) => boolean): StatusNote =>
  noteAsks(note).every(stillOpen)
    ? note
    : { ...note, blocks: note.blocks.filter((block) => block._tag !== "Ask" || stillOpen(block.messageId)) }

/**
 * The blocks to show, given the messages the app has: an ask goes once its message is answered, connected,
 * declined or withdrawn. Dream already leaves those out of the card it sends; this keeps a phone's note right the
 * moment a message changes. An ask whose message the app hasn't loaded stays (Dream checked it was open).
 */
export const noteBlocksShown = (note: StatusNote, messages: ReadonlyArray<Message>): ReadonlyArray<NoteBlock> =>
  withoutClosedAsks(note, (id) => {
    const message = messages.find((m) => m.id === id)
    return message === undefined || isOpenAsk(message)
  }).blocks
