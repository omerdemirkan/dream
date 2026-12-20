/**
 * The agent's note: one line in its own words on where the project stands, shown under the project's name in the
 * project's header and on Home. Added December 2026; a note with no line pins nothing, and the app says Dream's own
 * state line there instead.
 *
 * It lives on the Status card (`StatusCard.note`). Absent there means the agent hasn't written one: the app then
 * shows the card's `now` sentence in its place (nothing without one). The agent writes it with `dream note`
 * (`UpdateStatus.note`); Dream checks it against `NoteLimits` (`noteProblems` in Status.ts) and stamps `writtenAt`.
 *
 * Until late December 2026 a note also had blocks, shown when the person opened it, and a `quiet` style. Apps no
 * longer show either and `dream note` no longer sends them, but they stay in these shapes so notes already stored, an
 * older `dream` CLI and an older app all still decode. A block a build can't decode reads as `Unsupported` rather
 * than failing the card.
 */
import { Option, Schema, SchemaGetter } from "effect"
import { MediaId, MessageId } from "./Ids.ts"
import { MediaRef } from "./Media.ts"

/** A plan step's state: done, the one being worked on, or still to come. */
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
   * The open question or access request in Chat this stands for. Dream leaves it out of the card once that message
   * isn't open (`withoutClosedAsks`).
   */
  Ask: { messageId: MessageId, text: Schema.optionalKey(Schema.String) },
  /** When something happens next, as a sentence ("Next run tomorrow at 7:00."), and the time if there is one. */
  When: { text: Schema.String, at: Schema.optionalKey(Schema.DateTimeUtc) },
  /** A link, with the agent's reason for putting it here, shown under its title. Only https. */
  Link: { url: Schema.String, title: Schema.optionalKey(Schema.String), reason: Schema.String },
  /** The project's active workstreams, from the card's `workstreams`: a row each, as the card shows them. */
  Workstreams: {}
}

/** A block of the note, as stored and sent to phones. No longer shown or written (see above). */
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
   * The line under the project's name, in the project and on Home (as `now`). Absent: the agent chose to pin nothing,
   * and the app shows Dream's own state line there.
   */
  line: Schema.optionalKey(Schema.String),
  /** No longer shown: the line's small, plain style in apps that opened the note. */
  quiet: Schema.optionalKey(Schema.Boolean),
  /** No longer shown or written: what apps that opened the note showed under its line. Empty from current CLIs. */
  blocks: Schema.Array(TolerantNoteBlock),
  /** When the agent wrote it ("I wrote this 6 minutes ago"); set by Dream. */
  writtenAt: Schema.DateTimeUtc
})
export type StatusNote = typeof StatusNote.Type

/**
 * Whether the agent has written a note, as each delivery to dreamd carries it (`DaemonRpcs.Deliver`), so a turn's
 * prompt can say what's under the project's name while it hasn't: `Unwritten` with the card's `now` sentence, which
 * apps show in the note's place, or without one (`notePresenceOf` in Status.ts). Added December 2026.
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

/** A whole note. No line pins nothing. `quiet` and `blocks` come only from an older `dream` CLI (see above). */
export const NoteInput = Schema.Struct({
  line: Schema.optionalKey(Schema.String),
  quiet: Schema.optionalKey(Schema.Boolean),
  blocks: Schema.optionalKey(Schema.Array(NoteBlockInput))
})
export type NoteInput = typeof NoteInput.Type

/** What Dream holds a note to; `noteProblems` (Status.ts) says which are broken. */
export const NoteLimits = {
  /** Characters in the line; it must also fit `noteLineOnCard`'s two lines, or one when quiet. */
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

/** The note's ask blocks' messages (an older CLI's; see above). */
export const noteAsks = (note: StatusNote): ReadonlyArray<MessageId> =>
  note.blocks.flatMap((block) => (block._tag === "Ask" ? [block.messageId] : []))

/**
 * The note without the asks `stillOpen` says are no longer open. Dream still leaves those out of the card it sends,
 * for an app from before notes lost their blocks.
 */
export const withoutClosedAsks = (note: StatusNote, stillOpen: (id: MessageId) => boolean): StatusNote =>
  noteAsks(note).every(stillOpen)
    ? note
    : { ...note, blocks: note.blocks.filter((block) => block._tag !== "Ask" || stillOpen(block.messageId)) }
