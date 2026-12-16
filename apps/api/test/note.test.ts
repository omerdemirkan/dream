/**
 * The agent's note in the control plane: the agent writes it (`dream note`, `UpdateStatus.note`), Dream checks it,
 * fills `now` from its line for Home and older apps, and stops showing its ask once the message is no longer open.
 */
import { assert, describe, it } from "@effect/vitest"
import { DaemonEnvFile, type MessageId, type NoteBlock, type ProjectId, type StatusCard } from "@dream/domain"
import { Effect, Fiber, Redacted, Stream } from "effect"
import { makeCloud } from "./support/Cloud.ts"
import { makeR2 } from "./support/R2.ts"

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
  const cloud = yield* makeCloud({}, { media: makeR2().bucket })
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
  const project = yield* cloud.phone.CreateProject({ idea: "A strength log that reads Apple Health." })
  yield* cloud.alarm(project.id)
  const dreamd = yield* cloud.sandbox(tokenOf(cloud, project.id))
  const upload = (filename: string) =>
    Effect.gen(function* () {
      const { media } = yield* dreamd.CreateMediaUpload({
        filename,
        contentType: "image/png",
        sizeBytes: 3,
        width: 1170,
        height: 2532
      })
      cloud.db.prepare("UPDATE media SET uploaded_at = ? WHERE id = ?").run(new Date().toISOString(), media.id)
      return media
    })
  const headline = Effect.map(
    cloud.phone.ListProjects(),
    (projects) => projects.find((p) => p.project.id === project.id)?.project.headline
  )
  return { cloud, project, dreamd, upload, headline }
})

const tags = (card: StatusCard) => card.note?.blocks.map((b) => b._tag)
const problemsOf = (error: { readonly _tag: string }) =>
  error._tag === "InvalidRequest" && "message" in error ? String(error.message) : error._tag

describe("the agent's note", () => {
  it.live("sets a whole note, fills now and Home from its line, and reaches the phone", () =>
    Effect.gen(function* () {
      const { cloud, project, dreamd, upload, headline } = yield* setup
      const live = yield* cloud.live(project.id)
      const changes = yield* live.Subscribe().pipe(
        Stream.filter((e) => e._tag === "StatusChanged"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild
      )
      yield* Effect.sleep("50 millis")
      const shot = yield* upload("charts.png")
      const asked = yield* dreamd.AskQuestion({ question: "Kilograms or pounds?", options: ["kg", "lb"] })
      const card = yield* dreamd.UpdateStatus({
        note: {
          line: "  Building the progress charts for squat,\n bench and deadlift. ",
          blocks: [
            { _tag: "Prose", text: "Health import works: 214 workouts from a sample export." },
            { _tag: "Media", items: [{ media: shot.id, title: "Squat", caption: "Drawn from your Health data." }] },
            {
              _tag: "Plan",
              steps: [
                { title: "Health import", state: "done" },
                { title: "Progress charts", state: "current" },
                { title: "Rest timer", state: "upcoming", detail: "With its own Live Activity" }
              ]
            },
            { _tag: "Ask", messageId: asked.id, text: "Only the units are left before the charts." },
            { _tag: "Link", url: "https://lift.example.com/charts", reason: "To see them on your phone." }
          ]
        }
      })
      assert.strictEqual(card.note?.line, "Building the progress charts for squat, bench and deadlift.")
      assert.strictEqual(card.now, "Building the progress charts for squat, bench and deadlift.")
      assert.deepStrictEqual(tags(card), ["Prose", "Media", "Plan", "Ask", "Link"])
      const media = card.note?.blocks[1]
      assert.deepStrictEqual(media?._tag === "Media" ? [media.items[0]?.media.id, media.items[0]?.title] : [], [
        shot.id,
        "Squat"
      ])
      assert.isDefined(card.note?.writtenAt)
      assert.strictEqual(yield* headline, "Building the progress charts for squat, bench and deadlift.")
      const [changed] = yield* Fiber.join(changes)
      assert.deepStrictEqual(changed?._tag === "StatusChanged" ? changed.status.note : undefined, card.note)
      assert.deepStrictEqual((yield* dreamd.GetStatus()).note, card.note)

      // An explicit now wins over the line; milestones are left alone.
      yield* dreamd.UpdateStatus({ milestones: [{ title: "Charts", state: "current", needs: [] }] })
      const both = yield* dreamd.UpdateStatus({ now: "Charts", note: { line: "Charting your lifts." } })
      assert.deepStrictEqual([both.now, both.note?.line, both.milestones.length], ["Charts", "Charting your lifts.", 1])
      assert.deepStrictEqual(both.note?.blocks, [])
      yield* cloud.close
    })
  )

  it.live("pins nothing, which clears now and Home's line; null removes the note and leaves now", () =>
    Effect.gen(function* () {
      const { cloud, dreamd, headline } = yield* setup
      yield* dreamd.UpdateStatus({ note: { line: "Sent today’s digest at 7:00. Next one tomorrow.", quiet: true } })
      assert.strictEqual(yield* headline, "Sent today’s digest at 7:00. Next one tomorrow.")
      const nothing = yield* dreamd.UpdateStatus({ note: {} })
      assert.isDefined(nothing.note)
      assert.notProperty(nothing.note!, "line")
      assert.notProperty(nothing, "now")
      assert.isUndefined(yield* headline)

      yield* dreamd.UpdateStatus({ note: { line: "Back to it." } })
      const removed = yield* dreamd.UpdateStatus({ note: null })
      assert.notProperty(removed, "note")
      assert.strictEqual(removed.now, "Back to it.")
      yield* cloud.close
    })
  )

  it.live("stops showing the ask once its question is answered, to the phone and the agent", () =>
    Effect.gen(function* () {
      const { cloud, project, dreamd } = yield* setup
      const asked = yield* dreamd.AskQuestion({ question: "Kilograms or pounds?", options: ["kg", "lb"] })
      yield* dreamd.UpdateStatus({
        note: {
          line: "One question before the charts.",
          blocks: [
            { _tag: "Prose", text: "Everything else is ready." },
            { _tag: "Ask", messageId: asked.id }
          ]
        }
      })
      const live = yield* cloud.live(project.id)
      const events = yield* live.Subscribe().pipe(
        Stream.filter((e) => e._tag === "Snapshot" || e._tag === "StatusChanged"),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild
      )
      yield* Effect.sleep("50 millis")
      yield* cloud.phone.AnswerQuestion({
        projectId: project.id,
        messageId: asked.id,
        answer: { _tag: "Choice", option: "kg" }
      })
      const [snapshot, changed] = yield* Fiber.join(events)
      const blocks = (e: typeof snapshot) =>
        e?._tag === "Snapshot" || e?._tag === "StatusChanged"
          ? e.status.note?.blocks.map((b: NoteBlock) => b._tag)
          : undefined
      assert.deepStrictEqual(blocks(snapshot), ["Prose", "Ask"])
      assert.deepStrictEqual(blocks(changed), ["Prose"])
      assert.deepStrictEqual(tags(yield* dreamd.GetStatus()), ["Prose"])
      // A later change to the card keeps it out too.
      assert.deepStrictEqual(tags(yield* dreamd.UpdateStatus({ phase: "building" })), ["Prose"])

      // And one the agent withdraws.
      const other = yield* dreamd.AskQuestion({ question: "Dark mode?", options: ["Yes", "No"] })
      yield* dreamd.UpdateStatus({ note: { line: "x", blocks: [{ _tag: "Ask", messageId: other.id }] } })
      yield* dreamd.WithdrawQuestion({ messageId: other.id })
      assert.deepStrictEqual(tags(yield* dreamd.GetStatus()), [])
      yield* cloud.close
    })
  )

  it.live("refuses what wouldn't show right, saying what to change, and changes nothing", () =>
    Effect.gen(function* () {
      const { cloud, project, dreamd } = yield* setup
      const before = yield* dreamd.UpdateStatus({ note: { line: "Building the charts." } })
      const sent = yield* dreamd.SendMessage({ text: "Charts are next.", media: [], notify: false })
      const answered = yield* dreamd.AskQuestion({ question: "Kilograms or pounds?", options: ["kg", "lb"] })
      yield* cloud.phone.AnswerQuestion({
        projectId: project.id,
        messageId: answered.id,
        answer: { _tag: "Choice", option: "kg" }
      })
      const refused = yield* dreamd
        .UpdateStatus({
          now: "Should not stick",
          note: {
            line: "Building progress charts for squat, bench and deadlift, then wiring the rest timer into its own Live Activity.",
            blocks: [
              { _tag: "Ask", messageId: answered.id },
              { _tag: "Link", url: "https://lift.example.com", reason: " " },
              { _tag: "Media", items: [{ media: "med_nope" as never }] },
              { _tag: "Workstreams" }
            ]
          }
        })
        .pipe(Effect.flip)
      const message = problemsOf(refused)
      assert.isTrue(
        message.startsWith("Nothing changed; the note can't be pinned yet:\n- The line takes 3 lines"),
        message
      )
      assert.include(message, `Block 1 (Ask) points at ${answered.id}, which is already answered`)
      assert.include(message, "Block 2 (Link) has no reason.")
      assert.include(message, "Block 3 (Media): There's no media med_nope in this project.")
      assert.include(message, "Block 4 (Workstreams) would show nothing: no workstream is active")

      const text = problemsOf(
        yield* dreamd
          .UpdateStatus({ note: { line: "x", blocks: [{ _tag: "Ask", messageId: sent.id }] } })
          .pipe(Effect.flip)
      )
      assert.include(text, "a message; an ask stands for a question")
      const missing = problemsOf(
        yield* dreamd
          .UpdateStatus({ note: { line: "x", blocks: [{ _tag: "Ask", messageId: "msg_nope" as MessageId }] } })
          .pipe(Effect.flip)
      )
      assert.include(missing, "msg_nope, which isn't a message in this project")

      const after = yield* dreamd.GetStatus()
      assert.deepStrictEqual([after.now, after.note], [before.now, before.note])
      yield* cloud.close
    })
  )
})
