/**
 * The agent's note: its shape on the wire, including the blocks older CLIs wrote and stored notes still carry, what a
 * build that doesn't know a later block makes of it, the limits Dream holds it to, and the patch the agent sends.
 */
import { assert, describe, it } from "@effect/vitest"
import { DateTime, Schema } from "effect"
import {
  type MessageId,
  NoteBlock,
  type NoteInput,
  NoteLimits,
  noteLineOnCard,
  noteProblems,
  nowFromNote,
  ProjectEvent,
  SandboxRpcs,
  StatusCard,
  StatusNote,
  withoutClosedAsks
} from "../src/index.ts"
import * as Fixtures from "../src/fixtures.ts"

const roundTrip = <S extends Schema.Codec<unknown, unknown, never, never>>(schema: S, value: S["Type"]) => {
  const codec = Schema.toCodecJson(schema)
  const wire = JSON.parse(JSON.stringify(Schema.encodeSync(codec)(value)))
  return { wire, decoded: Schema.decodeUnknownSync(codec)(wire) }
}

const card = (note: StatusNote | undefined): StatusCard => ({
  ...Fixtures.liftLogStatus,
  ...(note === undefined ? {} : { note })
})

/** A note as an older CLI wrote it, with blocks, as notes stored before then still are. */
const withBlocks: StatusNote = {
  line: "Building the progress charts for squat, bench and deadlift.",
  blocks: [
    { _tag: "Prose", text: "Health import works." },
    {
      _tag: "Plan",
      steps: [
        { title: "Prototype", state: "done" },
        { title: "Charts", state: "current" }
      ]
    },
    { _tag: "Ask", messageId: "msg_apple" as MessageId, text: "For TestFlight." },
    { _tag: "When", text: "Back in an hour.", at: DateTime.makeUnsafe("2026-11-04T23:22:00Z") }
  ],
  writtenAt: DateTime.makeUnsafe("2026-11-04T22:06:00Z")
}

describe("the note on the wire", () => {
  it("round-trips every sample state on the card, and a stored note's blocks", () => {
    for (const note of [...Fixtures.NoteStates.map((state) => Fixtures.notes[state].note), withBlocks]) {
      const value = card(note)
      const { wire, decoded } = roundTrip(StatusCard, value)
      assert.deepStrictEqual(decoded, value)
      assert.strictEqual(typeof wire.note.writtenAt, "string")
    }
    const when = roundTrip(StatusCard, card(withBlocks)).wire.note.blocks[3]
    assert.deepStrictEqual(Object.keys(when), ["_tag", "text", "at"])
    assert.strictEqual(typeof when.at, "string")
  })

  it("leaves a card without a note as it was, and tells 'nothing pinned' from no note", () => {
    const { wire, decoded } = roundTrip(StatusCard, card(undefined))
    assert.notProperty(wire, "note")
    assert.notProperty(decoded, "note")
    const nothing = Fixtures.notes.interview.note
    assert.deepStrictEqual(roundTrip(StatusCard, card(nothing)).wire.note, {
      blocks: [],
      writtenAt: "2026-11-04T22:11:00.000Z"
    })
  })

  it("reads a block it doesn't know as Unsupported, in its place, rather than failing the card", () => {
    const { wire } = roundTrip(StatusCard, card(withBlocks))
    wire.note.blocks.splice(1, 0, { _tag: "Poll", question: "Which?", options: ["A", "B"] })
    // A kind it knows in a shape it doesn't (a later MediaRef kind) is unsupported too.
    wire.note.blocks.push({ _tag: "Media", items: [{ media: { id: "med_x", kind: "hologram" } }] })
    wire.note.blocks.push("not even an object")
    wire.note.later = "a field added later"
    const decoded = Schema.decodeUnknownSync(Schema.toCodecJson(StatusCard))(wire)
    assert.deepStrictEqual(
      decoded.note?.blocks.map((b) => b._tag),
      ["Prose", "Unsupported", "Plan", "Ask", "When", "Unsupported", "Unsupported"]
    )
    // And through the live socket's event, as a phone decodes it.
    const event = Schema.decodeUnknownSync(Schema.toCodecJson(ProjectEvent))({ _tag: "StatusChanged", status: wire })
    assert.strictEqual(event._tag, "StatusChanged")
    assert.strictEqual(event._tag === "StatusChanged" ? event.status.note?.blocks.length : 0, 7)
  })

  it("accepts blocks already decoded, as when a card is built in code and decoded again", () => {
    const decoded = Schema.decodeUnknownSync(StatusNote)(withBlocks)
    assert.deepStrictEqual(decoded, withBlocks)
    assert.isTrue(NoteBlock.guards.When(decoded.blocks[3]!))
  })
})

describe("the patch the agent sends", () => {
  const payload = SandboxRpcs.requests.get("UpdateStatus")!.payloadSchema
  const codec = Schema.toCodecJson(payload)
  // The group's payloads are a union of every RPC's; this one's is UpdateStatus's.
  const decode = (input: unknown) => Schema.decodeUnknownSync(codec)(input) as { readonly note?: NoteInput | null }

  it("leaves the note when absent, clears it with null, and carries a whole note, an older CLI's blocks too", () => {
    assert.notProperty(decode({ now: "x" }), "note")
    assert.strictEqual(decode({ note: null }).note, null)
    const note: NoteInput = {
      line: "Building the charts.",
      blocks: [
        { _tag: "Media", items: [{ media: "med_1" as never, caption: "Squat" }] },
        { _tag: "Ask", messageId: "msg_apple" as MessageId },
        { _tag: "Link", url: "https://lift.example.com", reason: "To try it" }
      ]
    }
    assert.deepStrictEqual(decode({ note }).note, note)
    assert.deepStrictEqual(decode({ note: {} }).note, {})
  })

  it("refuses a block the agent can't write", () => {
    assert.throws(() => decode({ note: { line: "x", blocks: [{ _tag: "Unsupported" }] } }))
    assert.throws(() => decode({ note: { line: "x", blocks: [{ _tag: "Link", url: "u" }] } }))
  })
})

describe("the limits", () => {
  const problems = (note: NoteInput) => noteProblems(note)

  it("passes every sample note", () => {
    for (const state of Fixtures.NoteStates) {
      const { note } = Fixtures.notes[state]
      assert.deepStrictEqual(problems(note.line === undefined ? {} : { line: note.line }), [], state)
    }
  })

  it("keeps the line to two lines' worth, or one when an older CLI marks it quiet", () => {
    const long =
      "Building progress charts for squat, bench and deadlift, then wiring the rest timer into its own Live Activity."
    const [line] = problems({ line: long })
    assert.match(line!, /^The line takes 3 lines where two at most fit; it would read "Building .*…"/)
    assert.deepStrictEqual(problems({ line: "Building the progress charts for squat, bench and deadlift." }), [])
    assert.match(
      problems({ line: "Building the progress charts for squat, bench and deadlift.", quiet: true })[0]!,
      /^A quiet line gets one line, and this takes 2/
    )
    assert.isTrue(noteLineOnCard("Sent today’s digest at 7:00. Next one tomorrow.", true).whole)
    assert.deepStrictEqual(problems({ line: " " }), ["The line is empty."])
    assert.match(problems({ line: "x".repeat(NoteLimits.lineChars + 1) })[0]!, /keep it to 120/)
  })

  it("lets a note pin nothing, and wants a line with an older CLI's blocks", () => {
    assert.deepStrictEqual(problems({}), [])
    assert.deepStrictEqual(problems({ blocks: [] }), [])
    assert.deepStrictEqual(problems({ blocks: [{ _tag: "Prose", text: "Hi" }] }), [
      "A note needs a line: it's what shows under the project's name."
    ])
  })

  it("bounds an older CLI's blocks, text, asks, plans and links, and wants a reason on every link", () => {
    const prose = { _tag: "Prose", text: "Hi." } as const
    assert.deepStrictEqual(problems({ line: "x", blocks: Array(6).fill(prose) }), [
      "It has 6 blocks; a note takes 5 at most."
    ])
    assert.deepStrictEqual(problems({ line: "x", blocks: [{ _tag: "Prose", text: "y".repeat(401) }] }), [
      "Block 1 (Prose)'s text is 401 characters; keep it to 400."
    ])
    const ask = { _tag: "Ask", messageId: "msg_a" as MessageId } as const
    assert.deepStrictEqual(problems({ line: "x", blocks: [ask, { ...ask, messageId: "msg_b" as MessageId }] }), [
      "A note points at one ask at most: the one thing that needs them now."
    ])
    assert.deepStrictEqual(
      problems({ line: "x", blocks: [{ _tag: "Link", url: "https://cabin.example.com", reason: "  " }] }),
      ["Block 1 (Link) has no reason. Every link says, in your words, why it's here."]
    )
    assert.deepStrictEqual(
      problems({ line: "x", blocks: [{ _tag: "Link", url: "http://localhost:3000", reason: "Try it" }] }),
      ["Block 1 (Link)'s url must start with https://."]
    )
    const link = { _tag: "Link", url: "https://cabin.example.com", reason: "Try it" } as const
    assert.deepStrictEqual(problems({ line: "x", blocks: [link, link, link] }), ["A note has 2 links at most."])
    assert.deepStrictEqual(
      problems({ line: "x", blocks: [{ _tag: "Plan", steps: [{ title: "Only", state: "current" }] }] }),
      ["Block 1 (Plan) needs at least two steps; one step isn't a plan."]
    )
    assert.deepStrictEqual(problems({ line: "x", blocks: [{ _tag: "Media", items: [] }] }), [
      "Block 1 (Media) has no media."
    ])
    assert.deepStrictEqual(problems({ line: "x", blocks: [{ _tag: "When", text: "" }] }), [
      "Block 1 (When)'s text is empty."
    ])
  })
})

describe("reading a note", () => {
  it("drops an older CLI's ask once its message isn't open, and leaves the rest", () => {
    assert.strictEqual(
      withoutClosedAsks(withBlocks, () => true),
      withBlocks
    )
    assert.deepStrictEqual(
      withoutClosedAsks(withBlocks, () => false).blocks.map((b) => b._tag),
      ["Prose", "Plan", "When"]
    )
  })

  it("fills now from the line, and leaves it empty when nothing is pinned", () => {
    assert.strictEqual(
      nowFromNote({ line: "  Sent the digest.\n Next one tomorrow. " }),
      "Sent the digest. Next one tomorrow."
    )
    assert.isUndefined(nowFromNote({}))
  })
})
