/**
 * Whether the agent has written its note (December 2026), as `Deliver` carries it to dreamd for the turn's prompt:
 * additive, so an older Worker's delivery still decodes.
 */
import { assert, describe, it } from "@effect/vitest"
import { DateTime, Schema } from "effect"
import { DaemonRpcs, NotePresence, notePresenceOf } from "../src/index.ts"

const codec = <S extends Schema.Top>(schema: S) =>
  Schema.toCodecJson(schema) as unknown as Schema.Codec<unknown, unknown, never, never>
const payloadOf = (rpc: unknown) => codec((rpc as { payloadSchema: Schema.Top }).payloadSchema)

describe("NotePresence", () => {
  const writtenAt = DateTime.makeUnsafe("2026-12-18T10:00:00Z")

  it("a card with a note has one, even a note that pins nothing", () => {
    assert.deepStrictEqual(notePresenceOf({ now: "Charts", note: { line: "Charts", blocks: [], writtenAt } }), {
      _tag: "Written"
    })
    assert.deepStrictEqual(notePresenceOf({ note: { blocks: [], writtenAt } }), { _tag: "Written" })
  })

  it("without one, the now sentence apps pin in its place, or none", () => {
    assert.deepStrictEqual(notePresenceOf({ now: "  Daily at 4:30 AM;\n today's is out " }), {
      _tag: "Unwritten",
      now: "Daily at 4:30 AM; today's is out"
    })
    assert.deepStrictEqual(notePresenceOf({}), { _tag: "Unwritten" })
    assert.deepStrictEqual(notePresenceOf({ now: "  " }), { _tag: "Unwritten" })
  })

  it("Deliver carries it, and a delivery without it still decodes", () => {
    const rpc = DaemonRpcs.requests.get("Deliver")!
    const events = [
      { _tag: "UserMessage", id: "evt_1", at: "2026-12-18T10:00:00.000Z", messageId: "msg_1", text: "Hi" }
    ]
    const decode = Schema.decodeUnknownSync(payloadOf(rpc))
    const note: NotePresence = NotePresence.cases.Unwritten.make({ now: "Daily at 4:30 AM" })
    const decoded = decode({ events, note: Schema.encodeSync(codec(NotePresence))(note) }) as { note?: NotePresence }
    assert.deepStrictEqual(decoded.note, note)
    assert.isUndefined((decode({ events }) as { note?: NotePresence }).note)
  })
})
