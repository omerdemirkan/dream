/**
 * A project's name in the control plane: Dream's placeholder until the agent names it (and each delivery says which it
 * is, for the turn's prompt), the agent's `dream status --title`, and their own name (`RenameProject`), which wins.
 * Each delivery also says whether the agent has written its note.
 */
import { assert, describe, it } from "@effect/vitest"
import { DaemonEnvFile, type ProjectId, type ProjectName } from "@dream/domain"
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

const idea =
  "I want something to show up in Apple podcasts that is a dialog between one or more people in Arabic that pulls from my vocab list in Anki Web."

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
  const project = yield* cloud.phone.CreateProject({ idea })
  yield* cloud.alarm(project.id)
  const dreamd = yield* cloud.sandbox(tokenOf(cloud, project.id))
  const home = Effect.map(cloud.phone.ListProjects(), (rows) => rows.find((r) => r.project.id === project.id)?.project)
  const titleBy = () => cloud.db.prepare("SELECT title_by FROM projects WHERE id = ?").all(project.id)[0]?.title_by
  /** The name the latest delivery carried. */
  const delivered = () => cloud.world.delivered.at(-1)?.name as ProjectName | undefined
  /** Something for the agent, delivered. */
  const write = (text: string) =>
    Effect.gen(function* () {
      yield* cloud.phone.SendMessage({ projectId: project.id, text })
      yield* cloud.alarm(project.id)
    })
  return { cloud, project, dreamd, home, titleBy, delivered, write }
})

const messageOf = (error: { readonly _tag: string }) =>
  error._tag === "InvalidRequest" && "message" in error ? String(error.message) : error._tag

describe("the project's name", () => {
  it.live("starts as Dream's placeholder, which every delivery and dream status say it is", () =>
    Effect.gen(function* () {
      const { project, dreamd, delivered, titleBy } = yield* setup
      assert.strictEqual(project.title, "Something to show up in Apple podcasts")
      assert.strictEqual(project.titleBy, "dream")
      assert.strictEqual(titleBy(), "dream")
      assert.deepStrictEqual({ title: delivered()?.title, by: delivered()?.by }, { title: project.title, by: "dream" })
      const card = yield* dreamd.GetStatus()
      assert.strictEqual(card.name?.by, "dream")
      assert.strictEqual(card.name?.title, project.title)
    })
  )

  it.live("the agent names it, and Home and the next delivery follow", () =>
    Effect.gen(function* () {
      const { dreamd, home, titleBy, delivered, write } = yield* setup
      const card = yield* dreamd.UpdateStatus({ title: "  Arabic Podcast  ", kind: "Private podcast" })
      assert.deepStrictEqual({ title: card.name?.title, by: card.name?.by }, { title: "Arabic Podcast", by: "agent" })
      const row = yield* home
      assert.strictEqual(row?.title, "Arabic Podcast")
      assert.strictEqual(row?.titleBy, "agent")
      assert.strictEqual(titleBy(), "agent")
      yield* write("How's it going?")
      assert.strictEqual(delivered()?.by, "agent")
    })
  )

  it.live("refuses a --title that can't be a name", () =>
    Effect.gen(function* () {
      const { dreamd, home } = yield* setup
      const long = yield* dreamd.UpdateStatus({ title: "x".repeat(41) }).pipe(Effect.flip)
      assert.include(messageOf(long), "41 characters; 40 at most")
      const lines = yield* dreamd.UpdateStatus({ title: "Two\nlines" }).pipe(Effect.flip)
      assert.include(messageOf(lines), "one line")
      assert.strictEqual((yield* home)?.title, "Something to show up in Apple podcasts")
    })
  )

  it.live("they rename it: phones hear it, Home follows, and the next delivery says it's theirs", () =>
    Effect.gen(function* () {
      const { cloud, project, home, titleBy, delivered, write } = yield* setup
      const live = yield* cloud.live(project.id)
      const changed = yield* live.Subscribe().pipe(
        Stream.filter((e) => e._tag === "ProjectChanged"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild
      )
      yield* Effect.sleep("50 millis")
      const renamed = yield* cloud.phone.RenameProject({ projectId: project.id, title: "  Anki   podcast " })
      assert.strictEqual(renamed.title, "Anki podcast")
      assert.strictEqual(renamed.titleBy, "person")
      assert.isDefined(renamed.titledAt)
      const [event] = yield* Fiber.join(changed)
      assert.strictEqual(event?._tag === "ProjectChanged" ? event.project.title : undefined, "Anki podcast")
      assert.strictEqual((yield* home)?.title, "Anki podcast")
      assert.strictEqual(titleBy(), "person")
      yield* write("Thanks")
      assert.deepStrictEqual(
        { title: delivered()?.title, by: delivered()?.by },
        { title: "Anki podcast", by: "person" }
      )
    })
  )

  it.live("their name wins over the agent's --title, and the rest of the update still applies", () =>
    Effect.gen(function* () {
      const { cloud, project, dreamd, home } = yield* setup
      yield* cloud.phone.RenameProject({ projectId: project.id, title: "Anki podcast" })
      const card = yield* dreamd.UpdateStatus({ title: "Arabic Podcast", kind: "Private podcast", phase: "live" })
      assert.deepStrictEqual({ title: card.name?.title, by: card.name?.by }, { title: "Anki podcast", by: "person" })
      assert.strictEqual(card.phase, "live")
      const row = yield* home
      assert.strictEqual(row?.title, "Anki podcast")
      assert.strictEqual(row?.titleBy, "person")
      assert.strictEqual(row?.kind, "Private podcast")
      assert.strictEqual((yield* dreamd.GetStatus()).name?.by, "person")
      // They can rename it again.
      const again = yield* cloud.phone.RenameProject({ projectId: project.id, title: "Daily Arabic" })
      assert.strictEqual(again.title, "Daily Arabic")
    })
  )

  it.live("refuses a name that can't be one, and a project that isn't theirs", () =>
    Effect.gen(function* () {
      const { cloud, project, home } = yield* setup
      const empty = yield* cloud.phone.RenameProject({ projectId: project.id, title: "   " }).pipe(Effect.flip)
      assert.strictEqual(messageOf(empty), "The name is empty.")
      const long = yield* cloud.phone.RenameProject({ projectId: project.id, title: "y".repeat(41) }).pipe(Effect.flip)
      assert.include(messageOf(long), "40 at most")
      assert.strictEqual((yield* home)?.titleBy, "dream")
      const other = yield* cloud.phone.DevSignIn({ email: "bo@example.com", secret: Redacted.make("dev-secret") })
      cloud.session.token = Redacted.value(other.sessionToken)
      const missing = yield* cloud.phone.RenameProject({ projectId: project.id, title: "Mine" }).pipe(Effect.flip)
      assert.strictEqual(missing._tag, "NotFound")
    })
  )
})

describe("whether the agent has written its note", () => {
  it.live("each delivery says, with the now sentence the app pins until it has", () =>
    Effect.gen(function* () {
      const { cloud, dreamd, write } = yield* setup
      const note = () => cloud.world.delivered.at(-1)?.note
      assert.deepStrictEqual(note(), { _tag: "Unwritten" })
      yield* dreamd.UpdateStatus({ now: "Daily at 4:30 AM; today's is out" })
      yield* write("How's it going?")
      assert.deepStrictEqual(note(), { _tag: "Unwritten", now: "Daily at 4:30 AM; today's is out" })
      yield* dreamd.UpdateStatus({ note: { line: "Today's episode is out; the next is at 4:30 tomorrow." } })
      yield* write("Thanks")
      assert.deepStrictEqual(note(), { _tag: "Written" })
    })
  )
})
