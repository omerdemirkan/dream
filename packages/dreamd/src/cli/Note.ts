/**
 * `dream note`'s file: the note as JSON, in the shape `dream note --json` prints. Only its line is shown; `quiet` and
 * `blocks`, which an older script may still write, are read without being checked and left out (`leftOut`).
 */
import { Option, Schema } from "effect"

export const NoteFile = Schema.Struct({
  line: Schema.optionalKey(Schema.String),
  // No longer shown (December 2026): read so an older script's file still works, and left out.
  quiet: Schema.optionalKey(Schema.Unknown),
  blocks: Schema.optionalKey(Schema.Unknown),
  // What `dream note --json` prints alongside; ignored here.
  writtenAt: Schema.optionalKey(Schema.Unknown)
})
export type NoteFile = typeof NoteFile.Type

/** The file's text as JSON, decoded. */
export const NoteFileJson = Schema.fromJsonString(Schema.toCodecJson(NoteFile))

const TopLevel = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const noteKeys = new Set(["line", "quiet", "blocks", "writtenAt"])

/** Keys at the file's top level that a note doesn't have (a whole card pasted in, say); empty if it isn't an object. */
export const strayKeys = (text: string): ReadonlyArray<string> =>
  Option.match(Schema.decodeUnknownOption(TopLevel)(text), {
    onNone: () => [],
    onSome: (record) => Object.keys(record).filter((key) => !noteKeys.has(key))
  })

/** What `--help` shows of the file. */
export const noteFileShape = '{"line":"…"}'

/** What of the file isn't shown any more: its `quiet`, and its blocks unless there are none. */
export const leftOut = (file: NoteFile): ReadonlyArray<string> => [
  ...(file.quiet === undefined ? [] : ['"quiet"']),
  ...(file.blocks === undefined || (Array.isArray(file.blocks) && file.blocks.length === 0) ? [] : ['"blocks"'])
]
