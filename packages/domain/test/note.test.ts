/**
 * The agent's note: its shape on the wire, what a build that doesn't know a later block makes of it, the limits Dream
 * holds it to, the patch the agent sends, and which blocks a phone shows.
 */
import { assert, describe, it } from "@effect/vitest"
import { DateTime, Schema } from "effect"
import {
  type Message,
  type MessageId,
  NoteBlock,
  type NoteInput,
  NoteLimits,
  noteBlocksShown,
  noteLineOnCard,
  notePinned,
  noteProblems,
  nowFromNote,
  ProjectEvent,
  QuestionMessage,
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

describe("the note on the wire", () => {
  it("round-trips every sample state on the card, blocks and all", () => {
    for (const state of Fixtures.NoteStates) {
      const value = card(Fixtures.notes[state].note)
      const { wire, decoded } = roundTrip(StatusCard, value)
      assert.deepStrictEqual(decoded, value, state)
      assert.strictEqual(typeof wire.note.writtenAt, "string")
    }
    const when = roundTrip(StatusCard, card(Fixtures.notes.paused.note)).wire.note.blocks[1]
    assert.deepStrictEqual(Object.keys(when), ["_tag", "text", "at"])
    assert.strictEqual(typeof when.at, "string")
  })

  it("leaves a card without a note as it was, and tells 'nothing pinned' from no note", () => {
    const { wire, decoded } = roundTrip(StatusCard, card(undefined))
    assert.notProperty(wire, "note")
    assert.notProperty(decoded, "note")
    const nothing = Fixtures.notes.interview.note
    assert.isFalse(notePinned(nothing))
    assert.deepStrictEqual(roundTrip(StatusCard, card(nothing)).wire.note, {
      blocks: [],
      writtenAt: "2026-11-04T22:11:00.000Z"
    })
    assert.isTrue(notePinned(Fixtures.notes.building.note))
  })

  it("reads a block it doesn't know as Unsupported, in its place, rather than failing the card", () => {
    const { wire } = roundTrip(StatusCard, card(Fixtures.notes.building.note))
    wire.note.blocks.splice(1, 0, { _tag: "Poll", question: "Which?", options: ["A", "B"] })
    // A kind it knows in a shape it doesn't (a later MediaRef kind) is unsupported too.
    wire.note.blocks.push({ _tag: "Media", items: [{ media: { id: "med_x", kind: "hologram" } }] })
    wire.note.blocks.push("not even an object")
    wire.note.later = "a field added later"
    const decoded = Schema.decodeUnknownSync(Schema.toCodecJson(StatusCard))(wire)
    assert.deepStrictEqual(
      decoded.note?.blocks.map((b) => b._tag),
      ["Prose", "Unsupported", "Media", "Plan", "Unsupported", "Unsupported"]
    )
    // And through the live socket's event, as a phone decodes it.
    const event = Schema.decodeUnknownSync(Schema.toCodecJson(ProjectEvent))({ _tag: "StatusChanged", status: wire })
    assert.strictEqual(event._tag, "StatusChanged")
    assert.strictEqual(event._tag === "StatusChanged" ? event.status.note?.blocks.length : 0, 6)
  })

  it("accepts blocks already decoded, as when a card is built in code and decoded again", () => {
    const note = Fixtures.notes.paused.note
    const decoded = Schema.decodeUnknownSync(StatusNote)(note)
    assert.deepStrictEqual(decoded, note)
    assert.isTrue(NoteBlock.guards.When(decoded.blocks[1]!))
  })
})

describe("the patch the agent sends", () => {
  const payload = SandboxRpcs.requests.get("UpdateStatus")!.payloadSchema
  const codec = Schema.toCodecJson(payload)
  // The group's payloads are a union of every RPC's; this one's is UpdateStatus's.
  const decode = (input: unknown) => Schema.decodeUnknownSync(codec)(input) as { readonly note?: NoteInput | null }

  it("leaves the note when absent, clears it with null, and carries a whole note", () => {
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
      const input: NoteInput = {
        ...(note.line === undefined ? {} : { line: note.line }),
        ...(note.quiet === undefined ? {} : { quiet: note.quiet }),
        blocks: note.blocks.map((b) =>
          b._tag === "Media" ? { ...b, items: b.items.map((i) => ({ ...i, media: i.media.id })) } : (b as never)
        )
      }
      assert.deepStrictEqual(problems(input), [], state)
    }
  })

  it("keeps the line to two lines above Chat, or one when quiet", () => {
    const long =
      "Building progress charts for squat, bench and deadlift, then wiring the rest timer into its own Live Activity."
    const [line] = problems({ line: long })
    assert.match(line!, /^The line takes 3 lines above Chat, which shows two; it would read "Building .*…"/)
    assert.deepStrictEqual(problems({ line: "Building the progress charts for squat, bench and deadlift." }), [])
    assert.match(
      problems({ line: "Building the progress charts for squat, bench and deadlift.", quiet: true })[0]!,
      /^A quiet line gets one line above Chat, and this takes 2/
    )
    assert.isTrue(noteLineOnCard("Sent today’s digest at 7:00. Next one tomorrow.", true).whole)
    assert.deepStrictEqual(problems({ line: " " }), ["The line is empty."])
    assert.match(problems({ line: "x".repeat(NoteLimits.lineChars + 1) })[0]!, /keep it to 120/)
  })

  it("needs a line for blocks, and lets a note pin nothing", () => {
    assert.deepStrictEqual(problems({}), [])
    assert.deepStrictEqual(problems({ blocks: [] }), [])
    assert.deepStrictEqual(problems({ blocks: [{ _tag: "Prose", text: "Hi" }] }), [
      "A note with blocks needs a line: it's what shows above Chat until they open it."
    ])
  })

  it("bounds blocks, text, asks, plans and links, and wants a reason on every link", () => {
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
  const question = (id: string, state: QuestionMessage["state"]): Message =>
    QuestionMessage.make({
      id: id as MessageId,
      projectId: Fixtures.liftLog.id,
      createdAt: DateTime.makeUnsafe("2026-11-04T22:00:00Z"),
      question: "Which?",
      options: ["A", "B"],
      state
    })
  const note = Fixtures.notes.exploring.note
  const tags = (blocks: ReadonlyArray<NoteBlock>) => blocks.map((b) => b._tag)

  it("shows an ask while its message is open, and drops it once it's answered or withdrawn", () => {
    const id = Fixtures.cabinDirections.id
    assert.deepStrictEqual(tags(noteBlocksShown(note, [question(id, { _tag: "Open" })])), ["Prose", "Media", "Ask"])
    // Not loaded: Dream checked it was open, and leaves it out of the card it sends once it isn't.
    assert.deepStrictEqual(tags(noteBlocksShown(note, [])), ["Prose", "Media", "Ask"])
    const answered = question(id, {
      _tag: "Answered",
      answer: { _tag: "Choice", option: "A" },
      answeredAt: DateTime.makeUnsafe("2026-11-04T22:05:00Z")
    })
    assert.deepStrictEqual(tags(noteBlocksShown(note, [answered])), ["Prose", "Media"])
    assert.deepStrictEqual(
      tags(
        noteBlocksShown(note, [
          question(id, { _tag: "Withdrawn", withdrawnAt: DateTime.makeUnsafe("2026-11-04T22:06:00Z") })
        ])
      ),
      ["Prose", "Media"]
    )
    assert.strictEqual(
      withoutClosedAsks(note, () => true),
      note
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
