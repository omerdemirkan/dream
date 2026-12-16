/**
 * A plan the provider turned away (December 2026): the shapes are additive, so an older app, Worker or dreamd keeps
 * working; the agent hears in plain words when the plan works again.
 */
import { assert, describe, it } from "@effect/vitest"
import { DateTime, Exit, Schema } from "effect"
import {
  AgentEvent,
  EventId,
  ModelConnection,
  type ModelConnectionId,
  type NotificationId,
  type ProjectId,
  PushData,
  renderAgentEvent,
  SandboxRpcs
} from "../src/index.ts"

const json = <S extends Schema.Codec<unknown, unknown, never, never>>(schema: S) => Schema.toCodecJson(schema)

describe("a plan the provider turned away", () => {
  it("rides on a finished turn's report, which an older payload without it still fits", () => {
    const payload = json(
      SandboxRpcs.requests.get("ReportTurn")!.payloadSchema as Schema.Codec<unknown, unknown, never, never>
    )
    const refused = {
      state: "finished",
      eventIds: ["evt_1"],
      refused: { problem: "plan", message: "To use Codex with your ChatGPT plan, upgrade to Plus" }
    }
    assert.deepStrictEqual(Schema.decodeUnknownSync(payload)(refused), refused)
    assert.isTrue(Exit.isSuccess(Schema.decodeUnknownExit(payload)({ state: "finished", eventIds: [] })))
    assert.isTrue(
      Exit.isFailure(
        Schema.decodeUnknownExit(payload)({ ...refused, refused: { problem: "subscription", message: "?" } })
      )
    )
  })

  it("marks the connection, which an app that predates it reads as a failed sign-in", () => {
    const wire = { id: "mcn_1", provider: "chatgpt", status: "failed", problem: "plan" }
    assert.strictEqual(Schema.decodeUnknownSync(json(ModelConnection))(wire).problem, "plan")
    // An older app's schema has no `problem`: the key is dropped, and the status says the rest.
    const Older = Schema.Struct({ id: Schema.String, provider: Schema.String, status: Schema.String })
    assert.deepStrictEqual(Schema.decodeUnknownSync(Older)(wire), {
      id: "mcn_1",
      provider: "chatgpt",
      status: "failed"
    })
    const connected: ModelConnection = { id: "mcn_2" as ModelConnectionId, provider: "claude", status: "connected" }
    assert.notProperty(Schema.encodeSync(json(ModelConnection))(connected), "problem")
  })

  it("opens the project from its notification", () => {
    const data = PushData.cases.OpenProject.make({
      projectId: "prj_1" as ProjectId,
      notificationId: "0b6a2d1e-3c4f-4e5a-8b7c-9d0e1f2a3b4c" as NotificationId
    })
    assert.deepStrictEqual(Schema.encodeSync(json(PushData))(data), {
      _tag: "OpenProject",
      projectId: "prj_1",
      notificationId: "0b6a2d1e-3c4f-4e5a-8b7c-9d0e1f2a3b4c"
    })
  })

  it("tells the agent the plan works again, since when it didn't, and why", () => {
    const since = DateTime.makeUnsafe("2026-12-16T16:01:07Z")
    const event = AgentEvent.cases.PlanReconnected.make({
      id: EventId.make("evt_2"),
      at: DateTime.makeUnsafe("2026-12-17T09:00:00Z"),
      provider: "chatgpt",
      problem: "plan",
      since
    })
    const text = renderAgentEvent(event, { timeZone: "UTC" })
    assert.include(text, "ChatGPT turned this project's turns away (their plan no longer included it)")
    assert.include(text, "They've connected ChatGPT again, and what waited comes with this.")
    const decoded = Schema.decodeUnknownSync(json(AgentEvent))(Schema.encodeSync(json(AgentEvent))(event))
    assert.deepStrictEqual(decoded, event)
  })
})
