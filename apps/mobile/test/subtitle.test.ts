import type { Message } from "@dream/domain"
import * as Fx from "@dream/domain/fixtures"
import { assert, describe, it } from "@effect/vitest"
import { DateTime } from "effect"
import type { Presence } from "../src/data/presence.ts"
import type { ProjectState } from "../src/data/projectState.ts"
import { makeWorld, mockNow, noteScene, withNote } from "../src/fake/fixtures.ts"
import { pauseText, subtitleOf } from "../src/ui/subtitle.ts"

const world = makeWorld(mockNow)
const zone = "America/Los_Angeles"

const stateOf = (projectId: string): ProjectState => {
  const p = world.projects.find((x) => x.project.id === projectId)
  if (!p) throw new Error(projectId)
  return { ...p, hasEarlierMessages: false }
}

/** A project with one of the fixtures' notes, as the fixtures backend's `note-<state>` scenario leaves it. */
const inScene = (state: Fx.NoteState): ProjectState => {
  const scene = noteScene(state, mockNow)
  const base = stateOf(scene.projectId)
  return { ...base, ...withNote(base, scene, mockNow) }
}

const done = { lead: "Done for now", rest: "wakes 3:30 AM", strong: false }
const asleep = { _tag: "Asleep", since: DateTime.subtract(mockNow, { hours: 1 }) } as const
const subtitle = (presence: Presence, project: ProjectState | undefined) =>
  subtitleOf({ presence, project, state: done, now: mockNow, timeZone: zone })
const text = (presence: Presence, project: ProjectState | undefined) => {
  const shown = subtitle(presence, project)
  return shown?._tag === "Line" ? [shown.text, shown.need] : shown
}

describe("the header's subtitle", () => {
  it("is the note's line in place of Dream's, working or done", () => {
    const line = "Building the progress charts for squat, bench and deadlift."
    for (const presence of [{ _tag: "Working", since: mockNow } as const, asleep, { _tag: "Awake" } as const])
      assert.deepStrictEqual(subtitle(presence, inScene("building")), { _tag: "Line", text: line, need: false })
  })

  it("is the card's now sentence before the agent writes a note", () => {
    assert.deepStrictEqual(text(asleep, stateOf("prj_liftlog")), ["Charting your estimated 1RM", false])
  })

  it("is amber while a question or access request waits on them, and not once it's answered", () => {
    const cabin = stateOf("prj_cabin")
    assert.deepStrictEqual(text(asleep, cabin), ["Three prototypes are ready for your reaction.", true])
    const closed = {
      ...cabin,
      messages: cabin.messages.map(
        (m): Message =>
          m._tag === "Question"
            ? { ...m, state: { _tag: "Withdrawn", withdrawnAt: mockNow } }
            : m._tag === "Access"
              ? { ...m, state: { _tag: "Declined", declinedAt: mockNow } }
              : m
      )
    }
    assert.deepStrictEqual(text(asleep, closed), ["Three prototypes are ready for your reaction.", false])
  })

  it("is Dream's pause sentence while a pause holds the project, and the line again after", () => {
    const paused = inScene("paused")
    assert.deepStrictEqual(text({ _tag: "Paused", until: paused.status.pausedUntil! }, paused), [
      "Paused until 3:22 PM, when your ChatGPT usage resets.",
      false
    ])
    const over = { ...paused, status: { ...paused.status, pausedUntil: DateTime.subtract(mockNow, { minutes: 1 }) } }
    assert.deepStrictEqual(text(asleep, over), ["Squat’s chart is drawn; bench and deadlift come next.", false])
  })

  it("is Dream's line when its plan is missing, or while it starts up", () => {
    const building = inScene("building")
    assert.deepStrictEqual(subtitle({ _tag: "NoPlan" }, building), { _tag: "State", line: done })
    assert.deepStrictEqual(subtitle({ _tag: "Starting", since: mockNow }, building), { _tag: "State", line: done })
  })

  it("is Dream's line for a minute or two after they send something, while it wakes or picks it up", () => {
    const building = inScene("building")
    const theirs = building.messages.find(
      (m): m is Extract<Message, { _tag: "Text" }> => m._tag === "Text" && m.from === "user"
    )
    assert.isDefined(theirs)
    if (theirs === undefined) return
    const { seenAt: _, ...unseen } = theirs
    const sentAt = (seconds: number) => ({
      ...building,
      messages: [...building.messages, { ...unseen, createdAt: DateTime.subtract(mockNow, { seconds }) }]
    })
    assert.strictEqual(subtitle(asleep, sentAt(20))?._tag, "State")
    assert.strictEqual(subtitle({ _tag: "Awake" }, sentAt(20))?._tag, "State")
    assert.strictEqual(subtitle(asleep, sentAt(300))?._tag, "Line")
  })

  it("is Dream's line with no line of the agent's, or before the snapshot", () => {
    assert.deepStrictEqual(subtitle(asleep, inScene("interview")), { _tag: "State", line: done })
    assert.isUndefined(stateOf("prj_morningbrief").status.now)
    assert.deepStrictEqual(subtitle(asleep, stateOf("prj_morningbrief")), { _tag: "State", line: done })
    assert.deepStrictEqual(subtitle(asleep, undefined), { _tag: "State", line: done })
    assert.isUndefined(
      subtitleOf({ presence: { _tag: "Unknown" }, project: undefined, state: undefined, now: mockNow })
    )
  })
})

describe("Dream's word on a pause", () => {
  it("says when it's back, and which limit holds it", () => {
    const now = DateTime.makeUnsafe("2026-11-04T22:12:00Z")
    const until = DateTime.makeUnsafe("2026-11-04T23:40:00Z")
    assert.strictEqual(
      pauseText(until, undefined, "codex", now, zone),
      "Paused until 3:40 PM, when your ChatGPT usage resets."
    )
    assert.match(
      pauseText(until, { limit: "project", percent: 30 }, "claude-code", now, zone),
      /^Paused at the 30% limit/
    )
    assert.match(pauseText(until, { limit: "planLeft", percent: 10 }, "codex", now, zone), /^Paused to keep 10%/)
  })
})
