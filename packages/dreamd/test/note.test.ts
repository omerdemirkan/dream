/**
 * `dream note`: its file, its flags and what `--help` says of them, and what it prints of the note.
 */
import { assert, describe, it } from "@effect/vitest"
import { type MediaId, type StatusCard, StatusNote } from "@dream/domain"
import * as Fx from "@dream/domain/fixtures"
import { NodeServices } from "@effect/platform-node"
import { Cause, ConfigProvider, DateTime, Effect, Layer, Result, Schema } from "effect"
import { CliOutput, Command } from "effect/cli"
import { FetchHttpClient } from "effect/http"
import { dream } from "../src/Cli.ts"
import { Dream } from "../src/cli/Client.ts"
import { note, status } from "../src/cli/Format.ts"
import { NoteFileJson, noteFromFile, strayKeys } from "../src/cli/Note.ts"
import { PageCheck } from "../src/cli/PageCheck.ts"
import { invalidInvocation } from "../src/cli/Usage.ts"

const now = DateTime.makeUnsafe("2026-11-04T22:12:00Z")

/** Run `dream` with `args` against a dreamd socket that isn't there: what it printed, or the message it failed with. */
const run = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const printed: Array<string> = []
    const presenter = CliOutput.layerPresenter({
      present: (event) =>
        Effect.sync(() => {
          if (event._tag === "InvalidInvocation") printed.push(invalidInvocation(event))
          if (event._tag === "Help") printed.push(CliOutput.defaultFormatter().formatHelpDoc(event.helpDoc))
        })
    })
    const exit = yield* Command.runWith(dream, { version: "test" })(args).pipe(Effect.provide(presenter), Effect.exit)
    if (printed[0] !== undefined) return printed[0]
    if (exit._tag === "Success") return "(succeeded)"
    const failure = Cause.squash(exit.cause)
    return failure instanceof Error ? failure.message : String(failure)
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Dream.layer,
        FetchHttpClient.layer,
        NodeServices.layer,
        PageCheck.layerTest(Effect.die("no page checks here"))
      ).pipe(
        Layer.provide(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { DREAM_SOCKET: "/nonexistent/dreamd.sock" } }))
        )
      )
    )
  )

const decodeFile = (json: unknown) => Schema.decodeUnknownSync(NoteFileJson)(JSON.stringify(json))

describe("dream note's file", () => {
  it("takes the whole note, uploading files and keeping ids, with spans for times", () => {
    const file = decodeFile({
      line: "Building the charts.",
      blocks: [
        { _tag: "Prose", text: "Health import works." },
        {
          _tag: "Media",
          items: [
            { file: "shots/squat.png", caption: "Squat" },
            { media: "med_bench", title: "Bench" },
            { media: { id: "med_dead", kind: "image", contentType: "image/png", sizeBytes: 3 } }
          ]
        },
        { _tag: "When", text: "Next run in two hours.", at: "2h" },
        { _tag: "Link", url: "https://lift.example.com", reason: "To try it." },
        { _tag: "Workstreams" }
      ],
      writtenAt: "2026-11-04T22:00:00.000Z"
    })
    const read = Result.getOrThrow(noteFromFile(file, now))
    assert.deepStrictEqual(read.files, ["shots/squat.png"])
    const input = read.note((source) => (source._tag === "File" ? ("med_uploaded" as MediaId) : source.id))
    assert.deepStrictEqual(input.blocks?.[1], {
      _tag: "Media",
      items: [
        { media: "med_uploaded" as MediaId, caption: "Squat" },
        { media: "med_bench" as MediaId, title: "Bench" },
        { media: "med_dead" as MediaId }
      ]
    })
    const when = input.blocks?.[2]
    assert.strictEqual(
      when?._tag === "When" && when.at !== undefined ? DateTime.formatIso(when.at) : undefined,
      "2026-11-05T00:12:00.000Z"
    )
    assert.deepStrictEqual(input.blocks?.[4], { _tag: "Workstreams" })
  })

  it("says what's wrong with a media item or a time", () => {
    const file = decodeFile({
      line: "x",
      blocks: [
        { _tag: "Media", items: [{ caption: "Which?" }, { file: "a.png", media: "med_a" }] },
        { _tag: "When", text: "Soon", at: "tomorrow" }
      ]
    })
    const problems = Result.match(noteFromFile(file, now), { onFailure: (text) => text, onSuccess: () => "" })
    assert.include(problems, 'Block 1 (Media), item 1 needs "file"')
    assert.include(problems, 'Block 1 (Media), item 2 has both "file" and "media"; give one.')
    assert.include(problems, 'Block 2 (When): Can\'t read "at" "tomorrow"')
  })

  it("reads back what dream note --json prints, and notices a whole card", () => {
    const printed = Schema.encodeSync(Schema.toCodecJson(StatusNote))(Fx.notes.building.note)
    const text = JSON.stringify(printed)
    assert.deepStrictEqual(strayKeys(text), [])
    const read = Result.getOrThrow(noteFromFile(decodeFile(printed), now))
    assert.deepStrictEqual(read.files, [])
    const media = read.note((source) => (source._tag === "Uploaded" ? source.id : ("med_x" as MediaId))).blocks?.[1]
    assert.deepStrictEqual(media?._tag === "Media" ? media.items.map((i) => i.media) : [], ["med_healthimport"])
    assert.deepStrictEqual(strayKeys(JSON.stringify({ phase: "building", note: printed, now: "x" })), [
      "phase",
      "note",
      "now"
    ])
  })

  it("refuses a link without its reason, and a block kind it doesn't know", () => {
    assert.throws(() => decodeFile({ line: "x", blocks: [{ _tag: "Link", url: "https://a.example.com" }] }))
    assert.throws(() => decodeFile({ line: "x", blocks: [{ _tag: "Poll" }] }))
  })
})

describe("dream note's flags", () => {
  it.effect("explain themselves in --help, with the file's shape", () =>
    Effect.gen(function* () {
      const help = yield* run(["note", "--help"])
      for (const text of [
        "Show or replace the note pinned above their Chat",
        "--file",
        '{"_tag":"Link","url":"https://…","title"?,"reason"}',
        "Every link carries its reason",
        "--quiet",
        "--nothing",
        "Pin nothing above their Chat",
        "--clear",
        "dream note --file note.json"
      ])
        assert.include(help, text)
    })
  )

  it.effect("take one of a line, a file, --nothing or --clear", () =>
    Effect.gen(function* () {
      assert.strictEqual(
        yield* run(["note", "Building.", "--file", "note.json"]),
        'Give the line or --file, not both: put the line in the file as "line".'
      )
      assert.include(yield* run(["note", "--nothing", "--clear"]), "Give one of: a line, --file, --nothing or --clear.")
      assert.include(yield* run(["note", "--quiet"]), "--quiet goes with a line")
      assert.include(yield* run(["note", "--file", "/nonexistent/note.json"]), "Can't read /nonexistent/note.json.")
      // A valid one goes to Dream, which isn't there.
      assert.include(yield* run(["note", "--nothing"]), "Couldn't reach Dream through dreamd")
    })
  )
})

describe("what dream note prints", () => {
  const card = (state: Fx.NoteState): StatusCard => ({
    ...Fx.liftLogStatus,
    now: Fx.notes[state].note.line ?? "",
    note: Fx.notes[state].note
  })

  it("shows the line, each block, and what Home shows", () => {
    assert.strictEqual(
      note(card("building-needs"), now),
      [
        'Pinned above Chat: "Building the charts. Around Thursday I’ll need your Apple Developer account." (2 lines)',
        "Opened, it shows:",
        '  1. Prose: "Health import works: 214 workouts from a sample export. The charts come next, then the rest timer."',
        '  2. Ask: msg_apple, shown while it\'s open: "It’s how Lift Log gets onto your phone through TestFlight. Nothing waits on it before then; I’m building the charts and the rest timer in the meantime."',
        "  3. Plan: [x] Prototype, [x] Health import, [>] Progress charts, [ ] Rest timer, with its own Live Activity, [ ] On your phone, through TestFlight",
        'Written 6m ago. Home shows "Building the charts. Around Thursday I’ll need your Apple Developer account." under the project\'s name.'
      ].join("\n")
    )
    assert.include(note(card("live-quiet"), now), "Pinned above Chat, quiet (small, one line, no card around it)")
    assert.include(
      note(card("live-quiet"), now),
      "Link: Today’s digest, https://morning-brief-k3x9q2.dream.example/today"
    )
  })

  it("says when nothing is pinned, or there's no note yet, and dream status shows it first", () => {
    const { now: _, ...withoutNow } = Fx.liftLogStatus
    assert.strictEqual(
      note({ ...withoutNow, note: Fx.notes.interview.note }, now),
      "Nothing is pinned above Chat, as you chose 1m ago.\nHome shows the project's phase under the project's name."
    )
    assert.include(note(Fx.liftLogStatus, now), "No note yet: their app shows the Status card instead")
    const printed = status(card("building"), now).split("\n")
    assert.strictEqual(
      printed[1],
      'Pinned above Chat: "Building the progress charts for squat, bench and deadlift." (2 lines)'
    )
    assert.include(
      printed,
      "Their app shows your note in place of the card below, which Home and older versions of the app still read:"
    )
  })
})
