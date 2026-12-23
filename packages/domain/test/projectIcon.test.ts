/**
 * A project's icon (December 2026): what it can be, who chose it, and the additive shapes that carry it, to the phone
 * (`SetProjectIcon`, `Project.iconBy`) and to the agent (`AgentStatusCard.icon`).
 */
import { assert, describe, it } from "@effect/vitest"
import { Exit, Schema } from "effect"
import {
  AgentStatusCard,
  AuthedAppRpcs,
  isSymbolName,
  Project,
  ProjectIcon,
  projectIconProblem,
  PublicAppRpcs,
  SandboxRpcs,
  StatusCard
} from "../src/index.ts"
import * as Fixtures from "../src/fixtures.ts"

const codec = <S extends Schema.Top>(schema: S) =>
  Schema.toCodecJson(schema) as unknown as Schema.Codec<unknown, unknown, never, never>
const wire = <S extends Schema.Top>(schema: S, value: S["Type"]) =>
  JSON.parse(JSON.stringify(Schema.encodeSync(codec(schema))(value)))
const payloadOf = (rpc: unknown) => codec((rpc as { payloadSchema: Schema.Top }).payloadSchema)
const successOf = (rpc: unknown) => codec((rpc as { successSchema: Schema.Top }).successSchema)

describe("ProjectIcon", () => {
  it("is an SF Symbol name or one emoji", () => {
    for (const icon of ["dumbbell", "sun.horizon.fill", "🎙️", "🏋🏽‍♀️", "🇯🇵"]) {
      assert.isUndefined(projectIconProblem(icon), icon)
      assert.isTrue(Exit.isSuccess(Schema.decodeUnknownExit(ProjectIcon)(icon)), icon)
    }
  })

  it("says why anything else isn't", () => {
    for (const icon of ["", "Dumbbell", "sun horizon", "🎙️🎧", "a.", "x".repeat(65)]) {
      assert.include(projectIconProblem(icon) ?? "", "isn't an SF Symbol name", icon)
      assert.isTrue(Exit.isFailure(Schema.decodeUnknownExit(ProjectIcon)(icon)), icon)
    }
    assert.isTrue(isSymbolName("x".repeat(64)))
    assert.isFalse(isSymbolName("x".repeat(65)))
  })
})

describe("who chose the icon (additive)", () => {
  it("a project carries who chose its icon, and a project from before reads without it", () => {
    const chosen: Project = { ...Fixtures.recipeScaler, icon: "🍳", iconBy: "person" }
    const encoded = wire(Project, chosen)
    assert.strictEqual(encoded.iconBy, "person")
    assert.deepStrictEqual(Schema.decodeUnknownSync(codec(Project))(encoded), chosen)
    const { iconBy: _, ...before } = encoded
    assert.isUndefined((Schema.decodeUnknownSync(codec(Project))(before) as Project).iconBy)
  })

  it("an older phone reads a project with iconBy, ignoring it", () => {
    const encoded = wire(Project, { ...Fixtures.recipeScaler, icon: "🍳", iconBy: "person" })
    const { iconBy: _, ...older } = Project.fields
    const decoded = Schema.decodeUnknownSync(codec(Schema.Struct(older)))(encoded) as Record<string, unknown>
    assert.isFalse("iconBy" in decoded)
    assert.strictEqual(decoded.icon, "🍳")
  })

  it("SetProjectIcon is behind the session, takes any string the Worker checks, and no icon to clear theirs", () => {
    const rpc = AuthedAppRpcs.requests.get("SetProjectIcon")!
    assert.isFalse(PublicAppRpcs.requests.has("SetProjectIcon"))
    const payload = { projectId: Fixtures.cabin.id, icon: " tree " }
    assert.deepStrictEqual(Schema.decodeUnknownSync(payloadOf(rpc))(payload), payload)
    assert.deepStrictEqual(Schema.decodeUnknownSync(payloadOf(rpc))({ projectId: Fixtures.cabin.id }), {
      projectId: Fixtures.cabin.id
    })
    const chosen: Project = { ...Fixtures.cabin, icon: "tree", iconBy: "person" }
    assert.deepStrictEqual(Schema.decodeUnknownSync(successOf(rpc))(wire(Project, chosen)), chosen)
  })

  it("the agent's card carries the icon; an older API's card decodes without it", () => {
    const card: AgentStatusCard = { ...Fixtures.liftLogStatus, icon: { icon: "dumbbell", by: "person" } }
    for (const tag of ["GetStatus", "UpdateStatus"]) {
      const success = successOf(SandboxRpcs.requests.get(tag)!)
      assert.deepStrictEqual(Schema.decodeUnknownSync(success)(wire(AgentStatusCard, card)), card)
      const older = Schema.decodeUnknownSync(success)(wire(StatusCard, Fixtures.liftLogStatus)) as AgentStatusCard
      assert.isUndefined(older.icon)
    }
  })
})
