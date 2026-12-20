/**
 * `dream note`: its file, its flags and what `--help` says of them, and what it prints of the note.
 */
import { assert, describe, it } from "@effect/vitest"
import { type StatusCard, StatusNote } from "@dream/domain"
import * as Fx from "@dream/domain/fixtures"
import { NodeServices } from "@effect/platform-node"
import { Cause, ConfigProvider, DateTime, Effect, Layer, Schema } from "effect"
import { CliOutput, Command } from "effect/cli"
import { FetchHttpClient } from "effect/http"
import { dream } from "../src/Cli.ts"
import { Dream } from "../src/cli/Client.ts"
import { note, status } from "../src/cli/Format.ts"
import { leftOut, NoteFileJson, strayKeys } from "../src/cli/Note.ts"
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
  it("takes the line, and reads an older script's quiet and blocks without checking them, to leave them out", () => {
    const file = decodeFile({
      line: "Building the charts.",
      quiet: true,
      blocks: [{ _tag: "Prose", text: "Health import works." }, { _tag: "Poll" }, "not even a block"],
      writtenAt: "2026-11-04T22:00:00.000Z"
    })
    assert.strictEqual(file.line, "Building the charts.")
    assert.deepStrictEqual(leftOut(file), ['"quiet"', '"blocks"'])
    assert.deepStrictEqual(leftOut(decodeFile({ line: "x", blocks: [] })), [])
  })

  it("reads back what dream note --json prints, and notices a whole card", () => {
    const printed = Schema.encodeSync(Schema.toCodecJson(StatusNote))(Fx.notes.building.note)
    const text = JSON.stringify(printed)
    assert.deepStrictEqual(strayKeys(text), [])
    assert.strictEqual(decodeFile(printed).line, Fx.notes.building.note.line)
    assert.deepStrictEqual(leftOut(decodeFile(printed)), [])
    assert.deepStrictEqual(strayKeys(JSON.stringify({ phase: "building", note: printed, now: "x" })), [
      "phase",
      "note",
      "now"
    ])
  })
})

describe("dream note's flags", () => {
  it.effect("explain themselves in --help, offering only the line", () =>
    Effect.gen(function* () {
      const help = yield* run(["note", "--help"])
      for (const text of [
        "the line under the project's name",
        "--file",
        '{"line":"…"}',
        "--nothing",
        "--clear",
        "dream note --nothing"
      ])
        assert.include(help, text)
      for (const gone of ["--quiet", "blocks", "Every link"]) assert.notInclude(help, gone)
    })
  )

  it.effect("take one of a line, a file, --nothing or --clear, and still take --quiet", () =>
    Effect.gen(function* () {
      assert.strictEqual(
        yield* run(["note", "Building.", "--file", "note.json"]),
        'Give the line or --file, not both: put the line in the file as "line".'
      )
      assert.include(yield* run(["note", "--nothing", "--clear"]), "Give one of: a line, --file, --nothing or --clear.")
      assert.include(yield* run(["note", "--file", "/nonexistent/note.json"]), "Can't read /nonexistent/note.json.")
      // Valid ones go to Dream, which isn't there.
      assert.include(yield* run(["note", "--nothing"]), "Couldn't reach Dream through dreamd")
      assert.include(yield* run(["note", "Building.", "--quiet"]), "Couldn't reach Dream through dreamd")
    })
  )
})

describe("what dream note prints", () => {
  const card = (state: Fx.NoteState): StatusCard => ({
    ...Fx.liftLogStatus,
    now: Fx.notes[state].note.line ?? "",
    note: Fx.notes[state].note
  })

  it("shows the line where they see it", () => {
    assert.strictEqual(
      note(card("building"), now),
      'Shows under the project\'s name, in the project and on Home (written 6m ago): "Building the progress charts for squat, bench and deadlift."'
    )
  })

  it("says when nothing is pinned, or there's no note yet, and dream status shows it first", () => {
    const { now: _, ...withoutNow } = Fx.liftLogStatus
    assert.strictEqual(
      note({ ...withoutNow, note: Fx.notes.interview.note }, now),
      "No line pinned, as you chose 1m ago: Dream's own state line shows under the project's name."
    )
    assert.include(note(Fx.liftLogStatus, now), "No note yet: your --now sentence")
    assert.include(note(withoutNow, now), "No note yet: Dream's own state line")
    const printed = status(card("building"), now).split("\n")
    assert.include(printed[1] ?? "", "Shows under the project's name")
    assert.include(printed, 'Now: "Building the progress charts for squat, bench and deadlift." (your note\'s line)')
  })
})
