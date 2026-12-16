/**
 * `dream note`'s file: the whole note as JSON, as the agent writes it. It is the domain's `NoteInput` with two
 * conveniences for a shell: a picture or recording can be a file to upload (`"file"`) rather than an id, and a time
 * can be a span from now ("2h") as `dream wake --at` takes. What `dream note --json` prints reads back in too (a
 * media item's `media` as the upload it was).
 */
import { MediaId, MessageId, type NoteBlockInput, type NoteInput, PlanStep } from "@dream/domain"
import { DateTime, Option, Result, Schema } from "effect"
import { parseAt } from "./Parse.ts"

const MediaItem = Schema.Struct({
  file: Schema.optionalKey(Schema.String),
  media: Schema.optionalKey(Schema.Union([MediaId, Schema.Struct({ id: MediaId })])),
  title: Schema.optionalKey(Schema.String),
  caption: Schema.optionalKey(Schema.String)
})

const FileBlock = Schema.TaggedUnion({
  Prose: { text: Schema.String },
  Plan: { steps: Schema.Array(PlanStep) },
  Media: { items: Schema.Array(MediaItem) },
  Ask: { messageId: MessageId, text: Schema.optionalKey(Schema.String) },
  When: { text: Schema.String, at: Schema.optionalKey(Schema.String) },
  Link: { url: Schema.String, title: Schema.optionalKey(Schema.String), reason: Schema.String },
  Workstreams: {}
})

export const NoteFile = Schema.Struct({
  line: Schema.optionalKey(Schema.String),
  quiet: Schema.optionalKey(Schema.Boolean),
  blocks: Schema.optionalKey(Schema.Array(FileBlock)),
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
export const noteFileShape =
  '{"line":"…","quiet"?:true,"blocks":[…]}, each block one of: {"_tag":"Prose","text"} · {"_tag":"Plan","steps":[{"title","state":"done|current|upcoming","detail"?}]} · {"_tag":"Media","items":[{"file":"shot.png" or "media":"med_…","title"?,"caption"?}]} · {"_tag":"Ask","messageId":"msg_…","text"?} · {"_tag":"When","text","at"?:"ISO time or 2h"} · {"_tag":"Link","url":"https://…","title"?,"reason"} · {"_tag":"Workstreams"}'

/** A media item's upload: a file to upload first, or one already uploaded. */
export type MediaSource =
  | { readonly _tag: "File"; readonly file: string }
  | { readonly _tag: "Uploaded"; readonly id: MediaId }

/**
 * The note in the file, with its media items' sources for the caller to upload or take as they are (`resolve`), or
 * what's wrong with it.
 */
export const noteFromFile = (
  file: NoteFile,
  now: DateTime.Utc
): Result.Result<
  { readonly note: (resolve: (source: MediaSource) => MediaId) => NoteInput; readonly files: ReadonlyArray<string> },
  string
> => {
  const problems: Array<string> = []
  const files: Array<string> = []
  const sources = new Map<string, MediaSource>()
  const times = new Map<number, DateTime.Utc>()
  const blocks = file.blocks ?? []
  blocks.forEach((block, index) => {
    const at = `Block ${index + 1} (${block._tag})`
    if (block._tag === "Media") {
      block.items.forEach((item, i) => {
        const key = `${index}.${i}`
        if (item.file !== undefined && item.media !== undefined)
          problems.push(`${at}, item ${i + 1} has both "file" and "media"; give one.`)
        else if (item.file !== undefined) {
          files.push(item.file)
          sources.set(key, { _tag: "File", file: item.file })
        } else if (item.media !== undefined)
          sources.set(key, { _tag: "Uploaded", id: typeof item.media === "string" ? item.media : item.media.id })
        else
          problems.push(
            `${at}, item ${i + 1} needs "file" (a picture or recording here) or "media" (an upload's med_… id).`
          )
      })
    }
    if (block._tag === "When" && block.at !== undefined) {
      const parsed = parseAt(block.at, now)
      if (Result.isFailure(parsed)) problems.push(`${at}: ${parsed.failure.replace("--at", '"at"')}`)
      else times.set(index, parsed.success)
    }
  })
  if (problems.length > 0) return Result.fail(problems.join("\n"))
  return Result.succeed({
    files,
    note: (resolve) => {
      const converted = blocks.map((block, index): NoteBlockInput => {
        if (block._tag === "Media")
          return {
            _tag: "Media",
            items: block.items.map((item, i) => ({
              media: resolve(sources.get(`${index}.${i}`)!),
              ...(item.title === undefined ? {} : { title: item.title }),
              ...(item.caption === undefined ? {} : { caption: item.caption })
            }))
          }
        if (block._tag === "When") {
          const { at: _, ...rest } = block
          const at = times.get(index)
          return at === undefined ? rest : { ...rest, at }
        }
        return block
      })
      return {
        ...(file.line === undefined ? {} : { line: file.line }),
        ...(file.quiet === undefined ? {} : { quiet: file.quiet }),
        ...(blocks.length === 0 ? {} : { blocks: converted })
      }
    }
  })
}
