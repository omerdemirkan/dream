import type { WorkstreamId } from "@dream/domain"
import { assert, describe, it } from "@effect/vitest"
import type { ProjectState } from "../src/data/projectState.ts"
import { liftWorkstreams, makeWorld, mockNow, type WorkstreamsStage } from "../src/fake/fixtures.ts"
import { labelsOf, rowsOf } from "../src/ui/workstreamRows.ts"

const world = makeWorld(mockNow)
const stateOf = (slug: string, change: Partial<ProjectState> = {}): ProjectState => {
  const p = world.projects.find((x) => x.project.slug === slug)
  if (!p) throw new Error(slug)
  return { ...p, hasEarlierMessages: false, ...change }
}

describe("workstreams in the note", () => {
  /** Lift Log in one of the workstream states, as the fixtures backend's scenarios put it. */
  const liftIn = (stage: WorkstreamsStage): ProjectState => {
    const lift = stateOf("lift-log")
    const latest = lift.messages.at(-1)!.createdAt
    const { workstreams, labels, added } = liftWorkstreams(stage, lift.project.id, latest)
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

  const rowsIn = (state: ProjectState) => rowsOf(state.status, state.messages, mockNow)

  it("none, or one active: no rows, and nothing is labeled", () => {
    for (const state of [stateOf("lift-log"), liftIn("one")]) {
      assert.isUndefined(rowsIn(state))
      assert.isUndefined(labelsOf(state.status))
    }
  })

  it("three in flight (A1): a row each, and the Health import folded", () => {
    const state = liftIn("three")
    const rows = rowsIn(state)!
    assert.deepStrictEqual(
      rows.rows.map((r) => [r.title, r.line, r.waiting?.id]),
      [
        ["Progress charts", "Charting estimated 1RM for each lift", undefined],
        ["Rest timer", "Wiring it into a Live Activity", undefined],
        ["Android?", "Finding out what it would take", undefined]
      ]
    )
    assert.isUndefined(rows.more)
    assert.deepStrictEqual(rows.done, { text: "Health import · 214 workouts from a sample export", others: 0 })
    assert.strictEqual(labelsOf(state.status)?.get("ws_android" as WorkstreamId), "Android?")
  })

  it("one waits on them (A2): its row is amber, at the top, with the question", () => {
    const rows = rowsIn(liftIn("waiting"))!
    const [first] = rows.rows
    assert.strictEqual(first?.title, "Rest timer")
    assert.strictEqual(first?.waiting?.id, "msg_wssound")
    assert.strictEqual(first?.line, "Which sound should the rest timer end with?")
    assert.strictEqual(rows.done?.text, "Progress charts · Estimated 1RM on every chart")
  })

  it("five active: two rows and the rest summed up", () => {
    const rows = rowsIn(liftIn("many"))!
    assert.deepStrictEqual(
      rows.rows.map((r) => r.title),
      ["Progress charts", "Rest timer"]
    )
    assert.deepStrictEqual(rows.more, { text: "3 more: Android?, Onboarding, Lock Screen widget", waiting: false })
    assert.strictEqual(rows.all.length, 5)
  })
})
