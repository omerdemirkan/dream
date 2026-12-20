import type { WorkstreamId } from "@dream/domain"
import { assert, describe, it } from "@effect/vitest"
import type { ProjectState } from "../src/data/projectState.ts"
import { liftWorkstreams, makeWorld, mockNow, type WorkstreamsStage } from "../src/fake/fixtures.ts"
import { labelOf, labelsOf } from "../src/ui/workstreamLabels.ts"

const world = makeWorld(mockNow)
const lift = (() => {
  const p = world.projects.find((x) => x.project.slug === "lift-log")
  if (!p) throw new Error("lift-log")
  return { ...p, hasEarlierMessages: false } satisfies ProjectState
})()

/** Lift Log in one of the workstream states, as the fixtures backend's scenarios put it. */
const liftIn = (stage: WorkstreamsStage): ProjectState => {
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

describe("workstream labels in Chat", () => {
  it("none, or one active: nothing is labeled", () => {
    for (const state of [lift, liftIn("one")]) assert.isUndefined(labelsOf(state.status))
  })

  it("two or more active: each message carries its workstream's title", () => {
    const state = liftIn("three")
    const labels = labelsOf(state.status)
    assert.strictEqual(labels?.get("ws_android" as WorkstreamId), "Android?")
    const labeled = state.messages.find((m) => m.workstream !== undefined)!
    assert.strictEqual(labelOf(state.messages, labeled.id, labels), labels?.get(labeled.workstream!))
    const plain = state.messages.find((m) => m.workstream === undefined)!
    assert.isUndefined(labelOf(state.messages, plain.id, labels))
  })
})
