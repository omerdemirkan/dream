/**
 * The project's name as the agent sees it: `dream status` says whether it's still Dream's placeholder or their own
 * name, `--title` is checked before anything is sent, and a name they gave it is kept, which the CLI says plainly.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Fx from "@dream/domain/fixtures"
import { NodeServices } from "@effect/platform-node"
import { Cause, ConfigProvider, DateTime, Effect, Layer } from "effect"
import { CliOutput, Command } from "effect/cli"
import { FetchHttpClient } from "effect/http"
import { dream } from "../src/Cli.ts"
import { Dream } from "../src/cli/Client.ts"
import { keptIcon, keptName, projectIcon, projectName, status } from "../src/cli/Format.ts"
import { PageCheck } from "../src/cli/PageCheck.ts"
import { invalidInvocation } from "../src/cli/Usage.ts"

const now = DateTime.makeUnsafe("2026-12-18T12:00:00Z")

/** Run `dream` with `args` against a dreamd socket that isn't there: what it printed, or the message it failed with. */
const run = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const printed: Array<string> = []
    const presenter = CliOutput.layerPresenter({
      present: (event) =>
        Effect.sync(() => {
          if (event._tag === "InvalidInvocation") printed.push(invalidInvocation(event))
          if (event._tag === "Help") printed.push(CliOutput.defaultFormatter().formatHelpDoc(event.helpDoc))
        })
    })
    const exit = yield* Command.runWith(dream, { version: "test" })(args).pipe(Effect.provide(presenter), Effect.exit)
    if (printed[0] !== undefined) return printed[0]
    if (exit._tag === "Success") return "(succeeded)"
    const failure = Cause.squash(exit.cause)
    return failure instanceof Error ? failure.message : String(failure)
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Dream.layer,
        FetchHttpClient.layer,
        NodeServices.layer,
        PageCheck.layerTest(Effect.die("no page checks here"))
      ).pipe(
        Layer.provide(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { DREAM_SOCKET: "/nonexistent/dreamd.sock" } }))
        )
      )
    )
  )

describe("the project's name in dream status", () => {
  it("says a placeholder is one, and to name the project", () => {
    const text = status({ ...Fx.liftLogStatus, name: { title: "Something to show up in Apple", by: "dream" } }, now)
    assert.strictEqual(
      text.split("\n")[0],
      'Name: "Something to show up in Apple", a placeholder Dream cut from their idea. Name the project with --title once you know what it is.'
    )
  })

  it("says a name they gave it is theirs, and the agent's own plainly", () => {
    assert.strictEqual(
      projectName({ title: "Anki podcast", by: "person", at: now }),
      'Name: "Anki podcast", which they gave it. Use it when you mention the project; --title doesn\'t change it.'
    )
    assert.strictEqual(projectName({ title: "Lift Log", by: "agent" }), 'Name: "Lift Log"')
    // An older API's card has no name, and the card reads as before.
    assert.match(status(Fx.liftLogStatus, now), /^Phase: /)
  })

  it("says plainly when --title met their name and was left", () => {
    assert.strictEqual(
      keptName("Anki podcast", "Arabic Podcast", true),
      'They named this project "Anki podcast" themselves, so it keeps their name and "Arabic Podcast" wasn\'t applied. Everything else you passed was.'
    )
    assert.strictEqual(
      keptName("Anki podcast", "Arabic Podcast", false),
      'They named this project "Anki podcast" themselves, so it keeps their name and "Arabic Podcast" wasn\'t applied. Use their name when you mention the project.'
    )
  })

  it.effect("checks --title before sending anything", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* run(["status", "--title", "   "]), "--title is empty. A few words that name it.")
      assert.strictEqual(
        yield* run(["status", "--title", "x".repeat(41)]),
        "--title is 41 characters; 40 at most. A few words that name it."
      )
      const help = yield* run(["status", "--help"])
      assert.include(help, "placeholder Dream cut from their idea")
      assert.include(help, "their name stays")
    })
  )
})

describe("the project's icon in dream status", () => {
  it("shows the icon, and says when it's theirs", () => {
    const text = status({ ...Fx.liftLogStatus, icon: { icon: "🏋️", by: "person" } }, now)
    assert.strictEqual(text.split("\n")[0], "Icon: 🏋️, which they chose; --icon doesn't change it.")
    assert.strictEqual(projectIcon({ icon: "dumbbell", by: "agent" }), "Icon: dumbbell")
  })

  it("says plainly when --icon met theirs and was left", () => {
    assert.strictEqual(
      keptIcon("🏋️", true),
      "They chose the project's icon (🏋️) themselves, so it stays and your --icon wasn't applied. Everything else you passed was."
    )
  })

  it.effect("checks --icon before sending anything", () =>
    Effect.gen(function* () {
      assert.strictEqual(
        yield* run(["status", "--icon", "Dumbbell"]),
        '--icon "Dumbbell" isn\'t an SF Symbol name (lowercase, dotted: dumbbell, sun.horizon.fill) or one emoji.'
      )
      assert.include(yield* run(["status", "--help"]), "Once they've chosen one themselves, theirs stays.")
    })
  )
})
