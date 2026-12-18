/**
 * A project's name (December 2026): the limits on it, who gave it, and the additive shapes that carry it, to the phone
 * (`RenameProject`, `Project.titleBy`), to dreamd (`Deliver`'s `name`) and to the agent (`AgentStatusCard.name`).
 */
import { assert, describe, it } from "@effect/vitest"
import { DateTime, Exit, Schema } from "effect"
import {
  AgentStatusCard,
  AuthedAppRpcs,
  DaemonRpcs,
  Project,
  ProjectName,
  ProjectTitle,
  ProjectTitleMaxLength,
  projectTitleProblem,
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

describe("ProjectTitle", () => {
  it("takes a few words, up to the limit", () => {
    for (const title of ["Lift Log", "Arabic podcast from Anki", "x".repeat(ProjectTitleMaxLength), "🎙️ Morning"]) {
      assert.isTrue(Exit.isSuccess(Schema.decodeUnknownExit(ProjectTitle)(title)), title)
      assert.isUndefined(projectTitleProblem(title))
    }
  })

  it("says what's wrong with one it can't take", () => {
    assert.strictEqual(projectTitleProblem(""), "is empty")
    assert.strictEqual(projectTitleProblem("   "), "is empty")
    assert.strictEqual(projectTitleProblem("Two\nlines"), "has to be one line")
    assert.strictEqual(projectTitleProblem(" Padded"), "has spaces at either end")
    assert.strictEqual(
      projectTitleProblem("x".repeat(ProjectTitleMaxLength + 1)),
      `is ${ProjectTitleMaxLength + 1} characters; ${ProjectTitleMaxLength} at most`
    )
    assert.isTrue(Exit.isFailure(Schema.decodeUnknownExit(ProjectTitle)("x".repeat(ProjectTitleMaxLength + 1))))
    assert.isTrue(Exit.isFailure(Schema.decodeUnknownExit(ProjectTitle)("")))
  })
})

describe("who named the project (additive)", () => {
  const at = DateTime.makeUnsafe("2026-12-18T10:00:00Z")

  it("a project carries who gave it its title, and a project from before reads without it", () => {
    const named: Project = { ...Fixtures.recipeScaler, titleBy: "person", titledAt: at }
    const encoded = wire(Project, named)
    assert.strictEqual(encoded.titleBy, "person")
    assert.strictEqual(encoded.titledAt, "2026-12-18T10:00:00.000Z")
    assert.deepStrictEqual(Schema.decodeUnknownSync(codec(Project))(encoded), named)
    const { titleBy: _, titledAt: _at, ...before } = encoded
    assert.isUndefined((Schema.decodeUnknownSync(codec(Project))(before) as Project).titleBy)
  })

  it("an older phone reads a project with titleBy, ignoring it", () => {
    const encoded = wire(Project, { ...Fixtures.recipeScaler, titleBy: "dream", titledAt: at })
    const { titleBy: _, titledAt: _at, ...older } = Project.fields
    const decoded = Schema.decodeUnknownSync(codec(Schema.Struct(older)))(encoded) as Record<string, unknown>
    assert.isFalse("titleBy" in decoded)
  })

  it("RenameProject is behind the session and takes any string, which the Worker checks", () => {
    const rpc = AuthedAppRpcs.requests.get("RenameProject")!
    assert.isFalse(PublicAppRpcs.requests.has("RenameProject"))
    const payload = { projectId: Fixtures.cabin.id, title: "  Cabin  " }
    assert.deepStrictEqual(Schema.decodeUnknownSync(payloadOf(rpc))(payload), payload)
    assert.isTrue(Exit.isFailure(Schema.decodeUnknownExit(payloadOf(rpc))({ projectId: Fixtures.cabin.id })))
    const renamed = { ...Fixtures.cabin, title: "Cabin", titleBy: "person" as const, titledAt: at }
    assert.deepStrictEqual(Schema.decodeUnknownSync(successOf(rpc))(wire(Project, renamed)), renamed)
  })

  it("Deliver carries the project's name, and a delivery without one still decodes", () => {
    const rpc = DaemonRpcs.requests.get("Deliver")!
    const events = [
      {
        _tag: "UserMessage",
        id: "evt_1",
        at: "2026-12-18T10:00:00.000Z",
        messageId: "msg_1",
        text: "Hi"
      }
    ]
    const name: ProjectName = { title: "Something to show up in Apple", by: "dream" }
    const decoded = Schema.decodeUnknownSync(payloadOf(rpc))({ events, name: wire(ProjectName, name) }) as {
      name?: ProjectName
    }
    assert.deepStrictEqual(decoded.name, name)
    const older = Schema.decodeUnknownSync(payloadOf(rpc))({ events }) as { name?: ProjectName }
    assert.isUndefined(older.name)
  })

  it("the agent's card carries the name; an older API's card decodes without it", () => {
    const card: AgentStatusCard = {
      ...Fixtures.liftLogStatus,
      name: { title: "Lift Log", by: "person", at }
    }
    for (const tag of ["GetStatus", "UpdateStatus"]) {
      const success = successOf(SandboxRpcs.requests.get(tag)!)
      assert.deepStrictEqual(Schema.decodeUnknownSync(success)(wire(AgentStatusCard, card)), card)
      const older = Schema.decodeUnknownSync(success)(wire(StatusCard, Fixtures.liftLogStatus)) as AgentStatusCard
      assert.isUndefined(older.name)
    }
  })
})
