/**
 * A project's icon in the control plane: the agent's `dream status --icon`, checked as `ProjectIcon`, and their own
 * (`SetProjectIcon`), which wins until they clear it.
 */
import { assert, describe, it } from "@effect/vitest"
import { DaemonEnvFile, type ProjectId } from "@dream/domain"
import { Effect, Fiber, Redacted, Stream } from "effect"
import { makeCloud } from "./support/Cloud.ts"

const claudeUrl =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&scope=user%3Ainference&state=abc"
const claudeToken = `sk-ant-oat01-${"x".repeat(60)}`

type Cloud = Effect.Success<ReturnType<typeof makeCloud>>

const tokenOf = (cloud: Cloud, projectId: ProjectId): string => {
  const sandbox = [...cloud.world.sandboxes.values()].find((s) => s.metadata.projectId === projectId)!
  const line = sandbox.files
    .get(DaemonEnvFile)!
    .split("\n")
    .find((l) => l.startsWith("DREAM_PROJECT_TOKEN="))!
  return JSON.parse(line.slice("DREAM_PROJECT_TOKEN=".length))
}

const setup = Effect.gen(function* () {
  const cloud = yield* makeCloud()
  const signedIn = yield* cloud.phone.DevSignIn({ email: "ada@example.com", secret: Redacted.make("dev-secret") })
  cloud.session.token = Redacted.value(signedIn.sessionToken)
  cloud.world.scripts.set("claude setup-token", [
    { _tag: "Output", text: `Use the url below\r\n${claudeUrl}\r\n` },
    { _tag: "Output", text: "Paste code here if prompted > " }
  ])
  const started = yield* cloud.phone.StartModelConnection({ provider: "claude" })
  cloud.world.attachOutput = [
    { _tag: "Output", text: "Long-lived authentication token created successfully!\r\n" },
    { _tag: "Output", text: `${claudeToken}\r\n` }
  ]
  yield* cloud.phone.CompleteModelConnection({ connectionId: started.connection.id, code: Redacted.make("code#state") })
  const project = yield* cloud.phone.CreateProject({ idea: "A log for my lifts" })
  yield* cloud.alarm(project.id)
  const dreamd = yield* cloud.sandbox(tokenOf(cloud, project.id))
  const home = Effect.map(cloud.phone.ListProjects(), (rows) => rows.find((r) => r.project.id === project.id)?.project)
  const iconBy = () => cloud.db.prepare("SELECT icon_by FROM projects WHERE id = ?").all(project.id)[0]?.icon_by
  return { cloud, project, dreamd, home, iconBy }
})

const messageOf = (error: { readonly _tag: string }) =>
  error._tag === "InvalidRequest" && "message" in error ? String(error.message) : error._tag

describe("the project's icon", () => {
  it.live("the agent sets it, checked as an SF Symbol name or one emoji", () =>
    Effect.gen(function* () {
      const { project, dreamd, home, iconBy } = yield* setup
      assert.isUndefined(project.icon)
      assert.isUndefined((yield* dreamd.GetStatus()).icon)
      const card = yield* dreamd.UpdateStatus({ icon: " dumbbell " })
      assert.deepStrictEqual(card.icon, { icon: "dumbbell", by: "agent" })
      assert.strictEqual((yield* home)?.icon, "dumbbell")
      assert.strictEqual((yield* home)?.iconBy, "agent")
      assert.strictEqual(iconBy(), "agent")
      const wrong = yield* dreamd.UpdateStatus({ icon: "Dumbbell icon", kind: "iOS app" }).pipe(Effect.flip)
      assert.include(messageOf(wrong), "isn't an SF Symbol name")
      assert.strictEqual((yield* home)?.icon, "dumbbell")
      const cleared = yield* dreamd.UpdateStatus({ icon: null })
      assert.isUndefined(cleared.icon)
      assert.isUndefined((yield* home)?.icon)
      assert.isNull(iconBy())
    })
  )

  it.live("they choose one: phones hear it, Home follows, and the agent's --icon no longer replaces it", () =>
    Effect.gen(function* () {
      const { cloud, project, dreamd, home, iconBy } = yield* setup
      yield* dreamd.UpdateStatus({ icon: "dumbbell" })
      const live = yield* cloud.live(project.id)
      const changed = yield* live.Subscribe().pipe(
        Stream.filter((e) => e._tag === "ProjectChanged"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild
      )
      yield* Effect.sleep("50 millis")
      const chosen = yield* cloud.phone.SetProjectIcon({ projectId: project.id, icon: " 🏋️ " })
      assert.strictEqual(chosen.icon, "🏋️")
      assert.strictEqual(chosen.iconBy, "person")
      const [event] = yield* Fiber.join(changed)
      assert.strictEqual(event?._tag === "ProjectChanged" ? event.project.icon : undefined, "🏋️")
      assert.strictEqual((yield* home)?.icon, "🏋️")
      assert.strictEqual(iconBy(), "person")

      const card = yield* dreamd.UpdateStatus({ icon: "figure.strengthtraining.traditional", kind: "iOS app" })
      assert.deepStrictEqual(card.icon, { icon: "🏋️", by: "person" })
      assert.strictEqual((yield* home)?.icon, "🏋️")
      assert.strictEqual((yield* home)?.kind, "iOS app")
      yield* dreamd.UpdateStatus({ icon: null })
      assert.strictEqual((yield* home)?.icon, "🏋️")
      assert.deepStrictEqual((yield* dreamd.GetStatus()).icon, { icon: "🏋️", by: "person" })
    })
  )

  it.live("cleared, theirs goes and the tile is the agent's again", () =>
    Effect.gen(function* () {
      const { cloud, project, dreamd, home, iconBy } = yield* setup
      yield* cloud.phone.SetProjectIcon({ projectId: project.id, icon: "tree" })
      const cleared = yield* cloud.phone.SetProjectIcon({ projectId: project.id })
      assert.isUndefined(cleared.icon)
      assert.isUndefined(cleared.iconBy)
      assert.isUndefined((yield* home)?.icon)
      assert.isNull(iconBy())
      const card = yield* dreamd.UpdateStatus({ icon: "dumbbell" })
      assert.deepStrictEqual(card.icon, { icon: "dumbbell", by: "agent" })
      // They can clear the agent's too.
      const left = yield* cloud.phone.SetProjectIcon({ projectId: project.id, icon: "" })
      assert.isUndefined(left.icon)
    })
  )

  it.live("refuses an icon that can't be one, and a project that isn't theirs", () =>
    Effect.gen(function* () {
      const { cloud, project, home } = yield* setup
      const wrong = yield* cloud.phone.SetProjectIcon({ projectId: project.id, icon: "🏋️🏋️" }).pipe(Effect.flip)
      assert.include(messageOf(wrong), "The icon")
      assert.isUndefined((yield* home)?.icon)
      const other = yield* cloud.phone.DevSignIn({ email: "bo@example.com", secret: Redacted.make("dev-secret") })
      cloud.session.token = Redacted.value(other.sessionToken)
      const missing = yield* cloud.phone.SetProjectIcon({ projectId: project.id, icon: "tree" }).pipe(Effect.flip)
      assert.strictEqual(missing._tag, "NotFound")
    })
  )
})
