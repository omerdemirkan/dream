import { isOpenAsk, type Message, NoteBlock, type StatusNote } from "@dream/domain"
import * as Fx from "@dream/domain/fixtures"
import { assert, describe, it } from "@effect/vitest"
import { DateTime } from "effect"
import type { ProjectState } from "../src/data/projectState.ts"
import { liftWorkstreams, makeWorld, mockNow, noteScene, withNote } from "../src/fake/fixtures.ts"
import { noteOf, pauseText, subtitleOf, subtitleRoom, whenLabel, writtenWhen } from "../src/ui/noteView.ts"

const world = makeWorld(mockNow)
const zone = "America/Los_Angeles"

const stateOf = (projectId: string): ProjectState => {
  const p = world.projects.find((x) => x.project.id === projectId)
  if (!p) throw new Error(projectId)
  return { ...p, hasEarlierMessages: false }
}

/** A project with one of the mock's notes, as the fixtures backend's `note-<state>` scenario leaves it. */
const inScene = (state: Fx.NoteState): ProjectState => {
  const scene = noteScene(state, mockNow)
  const base = stateOf(scene.projectId)
  if (state !== "workstreams") return { ...base, ...withNote(base, scene, mockNow) }
  const latest = base.messages.at(-1)!.createdAt
  const { workstreams, labels, added } = liftWorkstreams("waiting", base.project.id, latest)
  const running = {
    ...base,
    status: { ...base.status, workstreams },
    messages: [
      ...base.messages.map((m) => {
        const label = labels.get(m.id)
        return label === undefined ? m : { ...m, workstream: label }
      }),
      ...added
    ]
  }
  return { ...running, ...withNote(running, scene, mockNow) }
}

const shown = (state: ProjectState) => {
  const note = noteOf(state, mockNow, zone)
  if (note?._tag !== "Note") throw new Error(`expected a note, got ${note?._tag}`)
  return note
}

const noteOpens = (state: ProjectState, room: number) => {
  const note = noteOf(state, mockNow, zone, room)
  return note._tag === "Note" && note.opens
}

const withBlocks = (state: ProjectState, change: Partial<StatusNote>): ProjectState => ({
  ...state,
  status: { ...state.status, note: { ...state.status.note!, ...change } }
})

describe("the agent's note", () => {
  it("a note that pins nothing pins nothing", () => {
    assert.deepStrictEqual(noteOf(inScene("interview"), mockNow), { _tag: "None" })
  })

  it("building: the line, then prose, the recording and the plan, in order, and nothing amber", () => {
    const note = shown(inScene("building"))
    assert.strictEqual(note.line, "Building the progress charts for squat, bench and deadlift.")
    assert.isFalse(note.ask)
    assert.isUndefined(note.pause)
    assert.deepStrictEqual(
      note.blocks.map((b) => b._tag),
      ["Prose", "Media", "Plan"]
    )
    assert.strictEqual(note.written, "I wrote this 6 minutes ago, and I keep it current.")
    assert.isTrue(note.opens)
    // Without its blocks it's only its line, written by the agent or not, unless the subtitle cuts the line.
    assert.isTrue(shown(withBlocks(inScene("building"), { blocks: [] })).opens)
    assert.isFalse(shown(withBlocks(inScene("building"), { line: "Building the charts.", blocks: [] })).opens)
  })

  it("an ask is headed from its message, drawn for later when the access request says when, and is amber", () => {
    const note = shown(inScene("building-needs"))
    const ask = note.blocks.find((b) => b._tag === "Ask")
    assert.strictEqual(ask?._tag, "Ask")
    if (ask?._tag !== "Ask") return
    assert.strictEqual(ask.messageId, "msg_apple")
    assert.strictEqual(ask.heading, "Add your Apple Developer key to put Lift Log on your phone.")
    assert.strictEqual(ask.later, "around Thursday")
    assert.isTrue(note.ask)
  })

  it("an ask goes once its message is answered, and the amber with it", () => {
    const state = inScene("building-needs")
    const answered = {
      ...state,
      messages: state.messages.map((m) =>
        m.id === "msg_apple" && m._tag === "Access"
          ? { ...m, state: { _tag: "Declined" as const, declinedAt: mockNow } }
          : m
      )
    }
    const note = shown(answered)
    assert.isFalse(note.blocks.some((b) => b._tag === "Ask"))
    assert.isFalse(note.ask)
  })

  it("exploring: the three prototypes side by side and the question they stand for", () => {
    const note = shown(inScene("exploring"))
    const media = note.blocks.find((b) => b._tag === "Media")
    assert.strictEqual(media?._tag === "Media" ? media.items.length : 0, 3)
    assert.isTrue(note.ask)
  })

  it("live: a link with its reason, and the next run counted from its time", () => {
    const note = shown(inScene("live-quiet"))
    const link = note.blocks.find((b) => b._tag === "Link")
    assert.deepStrictEqual(link?._tag === "Link" ? [link.title, link.reason !== ""] : [], ["Today’s digest", true])
    const when = note.blocks.find((b) => b._tag === "When")
    assert.strictEqual(when?._tag === "When" ? when.label : undefined, "Tomorrow, 2:11 PM")
  })

  it("a link without a title goes by its host", () => {
    const state = withBlocks(inScene("shipped-tweak"), {
      blocks: [{ _tag: "Link", url: "https://cabin.example.com/calendar", reason: "It still starts on Sunday." }]
    })
    const [link] = shown(state).blocks
    assert.deepStrictEqual(link?._tag === "Link" ? [link.title, link.host] : [], [
      "cabin.example.com",
      "cabin.example.com"
    ])
  })

  it("paused: Dream says so above the note, and it opens while that lasts", () => {
    const note = shown(inScene("paused"))
    assert.strictEqual(note.pause?.text, "Paused until 3:22 PM, when your ChatGPT usage resets.")
    const live = withBlocks(inScene("live-quiet"), { blocks: [] })
    const held = { ...live, status: { ...live.status, pausedUntil: DateTime.add(mockNow, { hours: 2 }) } }
    assert.isTrue(shown(held).opens)
    // Once the pause is over, the note is the agent's alone again.
    const over = { ...held, status: { ...held.status, pausedUntil: DateTime.subtract(mockNow, { minutes: 1 }) } }
    assert.isUndefined(shown(over).pause)
  })

  it("several at once: a row per workstream, and the one waiting on them makes the note amber", () => {
    const note = shown(inScene("workstreams"))
    const [block] = note.blocks
    assert.strictEqual(block?._tag, "Workstreams")
    if (block?._tag !== "Workstreams") return
    assert.strictEqual(block.rows.all[0]?.title, "Rest timer")
    assert.strictEqual(block.rows.all[0]?.waiting?.id, "msg_wssound")
    assert.isTrue(note.ask)
  })

  it("a Workstreams block with fewer than two active shows nothing", () => {
    const state = withBlocks(stateOf("prj_liftlog"), {})
    const one = {
      ...state,
      status: {
        ...state.status,
        note: { line: "Charts.", blocks: [NoteBlock.cases.Workstreams.make({})], writtenAt: mockNow }
      }
    }
    assert.deepStrictEqual(shown(one).blocks, [])
  })

  it("a block this build can't read is skipped, and the note says there's more", () => {
    const state = withBlocks(inScene("building"), {
      blocks: [NoteBlock.cases.Prose.make({ text: "Charts." }), NoteBlock.cases.Unsupported.make({})]
    })
    const note = shown(state)
    assert.deepStrictEqual(
      note.blocks.map((b) => b._tag),
      ["Prose"]
    )
    assert.isTrue(note.skipped)
    assert.isFalse(shown(inScene("building")).skipped)
  })
})

describe("before the agent writes a note", () => {
  const liftIn = (stage: "waiting" | "three"): ProjectState => {
    const lift = stateOf("prj_liftlog")
    const { workstreams, labels, added } = liftWorkstreams(stage, lift.project.id, lift.messages.at(-1)!.createdAt)
    return {
      ...lift,
      status: { ...lift.status, workstreams },
      messages: [
        ...lift.messages.map((m) => {
          const label = labels.get(m.id)
          return label === undefined ? m : { ...m, workstream: label }
        }),
        ...added
      ]
    }
  }

  it("its now sentence is the line", () => {
    const lift = stateOf("prj_liftlog")
    const note = shown(lift)
    assert.strictEqual(note.line, "Charting your estimated 1RM")
    assert.isFalse(note.ask)
    assert.deepStrictEqual(note.blocks, [])
    // The agent didn't write it, so it doesn't say it did.
    assert.isUndefined(note.written)
  })

  it("a note that is only its line doesn't open; a block, a pause or a line cut in the subtitle makes it open", () => {
    const lift = stateOf("prj_liftlog")
    const short = { ...lift, status: { ...lift.status, now: "Charting your 1RM" } }
    assert.isFalse(shown(short).opens)
    assert.isTrue(shown(stateOf("prj_cabin")).opens)
    assert.isTrue(
      shown({ ...short, status: { ...short.status, pausedUntil: DateTime.add(mockNow, { hours: 2 }) } }).opens
    )
    // Longer than the subtitle holds: opening shows the rest.
    assert.isTrue(
      shown({ ...lift, status: { ...lift.status, now: "Charting your estimated one-rep max for squat and bench" } })
        .opens
    )
    // The bell beside the ring leaves less room, so a line that fits without it is cut with it.
    const both = { ...lift, status: { ...lift.status, now: "Charting your estimated 1RM" } }
    assert.isFalse(noteOpens(both, subtitleRoom.plain))
    assert.isTrue(noteOpens(both, subtitleRoom.bell))
  })

  it("without a now sentence, nothing is pinned, even while a question waits on them in Chat", () => {
    for (const id of ["prj_morningbrief", "prj_recipescaler"]) {
      assert.isUndefined(stateOf(id).status.now)
      assert.deepStrictEqual(noteOf(stateOf(id), mockNow), { _tag: "None" })
    }
    assert.isTrue(stateOf("prj_recipescaler").messages.some(isOpenAsk))
  })

  it("something waiting on them: the first open ask, headed from its message, and the note is amber", () => {
    const note = shown(stateOf("prj_cabin"))
    assert.strictEqual(note.line, "Three prototypes are ready for your reaction.")
    assert.isTrue(note.ask)
    assert.deepStrictEqual(
      note.blocks.map((b) => (b._tag === "Ask" ? [b._tag, b.messageId, b.heading] : [b._tag])),
      [["Ask", "msg_cabinrule", Fx.cabinQuestion.question]]
    )
  })

  it("an answered ask goes, and the amber with it", () => {
    const cabin = stateOf("prj_cabin")
    const withdrawn = { _tag: "Withdrawn" as const, withdrawnAt: mockNow }
    const closed = {
      ...cabin,
      messages: cabin.messages.map(
        (m): Message =>
          m._tag === "Question"
            ? { ...m, state: withdrawn }
            : m._tag === "Access"
              ? { ...m, state: { _tag: "Declined", declinedAt: mockNow } }
              : m
      )
    }
    const note = shown(closed)
    assert.isFalse(note.ask)
    assert.deepStrictEqual(note.blocks, [])
  })

  it("several at once: a row per workstream, and an ask no row stands for after them", () => {
    const waiting = shown(liftIn("waiting"))
    assert.deepStrictEqual(
      waiting.blocks.map((b) => b._tag),
      ["Workstreams"]
    )
    assert.isTrue(waiting.ask)
    const three = liftIn("three")
    const loose = { ...Fx.cabinQuestion, projectId: three.project.id, createdAt: mockNow }
    const note = shown({ ...three, messages: [...three.messages, loose] })
    assert.deepStrictEqual(
      note.blocks.map((b) => (b._tag === "Ask" ? b.messageId : b._tag)),
      ["Workstreams", loose.id]
    )
  })

  it("paused: Dream says so", () => {
    const lift = stateOf("prj_liftlog")
    const note = shown({ ...lift, status: { ...lift.status, pausedUntil: DateTime.add(mockNow, { hours: 2 }) } })
    assert.match(note.pause?.text ?? "", /^Paused until/)
  })
})

describe("the note's times", () => {
  const at = (iso: string) => DateTime.makeUnsafe(iso)
  const now = at("2026-11-04T22:12:00Z") // 2:12 PM in Los Angeles

  it("when it was written", () => {
    assert.strictEqual(writtenWhen(now, now, zone), "just now")
    assert.strictEqual(writtenWhen(DateTime.subtract(now, { minutes: 1 }), now, zone), "a minute ago")
    assert.strictEqual(writtenWhen(DateTime.subtract(now, { minutes: 40 }), now, zone), "40 minutes ago")
    assert.strictEqual(writtenWhen(DateTime.subtract(now, { minutes: 90 }), now, zone), "an hour ago")
    assert.strictEqual(writtenWhen(at("2026-11-04T15:01:00Z"), now, zone), "at 7:01 this morning")
    assert.strictEqual(
      writtenWhen(at("2026-11-04T20:30:00Z"), at("2026-11-05T02:00:00Z"), zone),
      "at 12:30 this afternoon"
    )
    assert.strictEqual(writtenWhen(at("2026-11-04T02:30:00Z"), now, zone), "yesterday at 6:30 PM")
    assert.strictEqual(writtenWhen(at("2026-11-02T20:00:00Z"), now, zone), "on Monday")
    assert.strictEqual(writtenWhen(at("2026-10-20T20:00:00Z"), now, zone), "on Oct 20")
  })

  it("how long until a When block's time", () => {
    assert.strictEqual(whenLabel(DateTime.add(now, { minutes: 70 }), now, zone), "In 1 hr 10 min")
    assert.strictEqual(whenLabel(DateTime.add(now, { minutes: 120 }), now, zone), "In 2 hr")
    assert.strictEqual(whenLabel(DateTime.add(now, { minutes: 25 }), now, zone), "In 25 min")
    assert.strictEqual(whenLabel(DateTime.add(now, { hours: 5 }), now, zone), "In 5 hr")
    assert.strictEqual(whenLabel(at("2026-11-05T05:00:00Z"), now, zone), "Today, 9:00 PM")
    assert.strictEqual(whenLabel(at("2026-11-05T15:00:00Z"), now, zone), "Tomorrow, 7:00")
    assert.isUndefined(whenLabel(DateTime.subtract(now, { minutes: 5 }), now, zone))
  })

  it("Dream's word on a pause", () => {
    const until = at("2026-11-04T23:40:00Z")
    assert.strictEqual(
      pauseText(until, undefined, "codex", now, zone),
      "Paused until 3:40 PM, when your ChatGPT usage resets."
    )
    assert.match(
      pauseText(until, { limit: "project", percent: 30 }, "claude-code", now, zone),
      /^Paused at the 30% limit/
    )
  })
})

describe("the header's subtitle", () => {
  const done = { lead: "Done for now", rest: "wakes 3:30 AM", strong: false }
  const lift = stateOf("prj_liftlog")
  const building = inScene("building")
  const subtitle = (
    presence: Parameters<typeof subtitleOf>[0]["presence"],
    state: ProjectState | undefined,
    messages: ReadonlyArray<Message> = state?.messages ?? []
  ) =>
    subtitleOf({
      presence,
      note: state ? noteOf(state, mockNow, zone) : undefined,
      state: done,
      messages,
      now: mockNow
    })
  const asleep = { _tag: "Asleep", since: DateTime.subtract(mockNow, { hours: 1 }) } as const

  it("is the note's line in place of Dream's, working or done", () => {
    const line = "Building the progress charts for squat, bench and deadlift."
    for (const presence of [{ _tag: "Working", since: mockNow } as const, asleep, { _tag: "Awake" } as const]) {
      assert.deepStrictEqual(subtitle(presence, building), { _tag: "Note", text: line, need: false, opens: true })
    }
  })

  it("is amber while an ask in the note is open", () => {
    const shown = subtitle(asleep, stateOf("prj_cabin"))
    assert.deepStrictEqual(shown?._tag === "Note" ? [shown.text, shown.need] : [], [
      "Three prototypes are ready for your reaction.",
      true
    ])
  })

  it("is Dream's pause sentence while a pause holds the project", () => {
    const shown = subtitle({ _tag: "Paused", until: DateTime.add(mockNow, { hours: 1 }) }, inScene("paused"))
    assert.deepStrictEqual(shown?._tag === "Note" ? [shown.text, shown.opens] : [], [
      "Paused until 3:22 PM, when your ChatGPT usage resets.",
      true
    ])
  })

  it("is Dream's line when its plan is missing, or while it starts up", () => {
    assert.deepStrictEqual(subtitle({ _tag: "NoPlan" }, building), { _tag: "State", line: done })
    assert.deepStrictEqual(subtitle({ _tag: "Starting", since: mockNow }, building), { _tag: "State", line: done })
  })

  it("is Dream's line for a minute or two after they send something, while it wakes or picks it up", () => {
    const theirs = lift.messages.find(
      (m): m is Extract<Message, { _tag: "Text" }> => m._tag === "Text" && m.from === "user"
    )
    assert.isDefined(theirs)
    if (theirs === undefined) return
    const { seenAt: _, ...unseen } = theirs
    const sent = [...building.messages, { ...unseen, createdAt: DateTime.subtract(mockNow, { seconds: 20 }) }]
    assert.strictEqual(subtitle(asleep, building, sent)?._tag, "State")
    assert.strictEqual(subtitle({ _tag: "Awake" }, building, sent)?._tag, "State")
    const later = [...building.messages, { ...unseen, createdAt: DateTime.subtract(mockNow, { minutes: 5 }) }]
    assert.strictEqual(subtitle(asleep, building, later)?._tag, "Note")
  })

  it("is Dream's line with no note line, or before the snapshot", () => {
    assert.deepStrictEqual(subtitle(asleep, inScene("interview")), { _tag: "State", line: done })
    assert.deepStrictEqual(subtitle(asleep, undefined), { _tag: "State", line: done })
    assert.isUndefined(
      subtitleOf({ presence: { _tag: "Unknown" }, note: undefined, state: undefined, messages: [], now: mockNow })
    )
  })
})
