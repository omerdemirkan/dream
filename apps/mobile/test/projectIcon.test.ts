/**
 * Changing a project's icon against the fixtures backend: the glyph picker's choices as a project's icon and back,
 * the open project and Home's row following, and clearing back to the default.
 */
import type { ProjectId } from "@dream/domain"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Option, Redacted, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { AppClient } from "../src/data/AppClient.ts"
import { makeAppLayer } from "../src/data/AppLayer.ts"
import { glyphOfProjectIcon, projectIconOfGlyph, setProjectIcon } from "../src/data/projectIcon.ts"
import { ProjectStates } from "../src/data/ProjectStates.ts"
import { SecureStorage } from "../src/data/SecureStorage.ts"
import { Session } from "../src/data/Session.ts"

const appLayer = makeAppLayer(
  { apiUrl: "https://dream.test", backend: "fixtures" },
  { storage: SecureStorage.layerMemory(), webSocket: Socket.layerWebSocketConstructorGlobal, fetch: globalThis.fetch }
).pipe(Layer.provideMerge(Reactivity.layer))

const signIn = Effect.gen(function* () {
  const app = yield* AppClient
  const result = yield* app.DevSignIn({ email: "ada@example.com", secret: Redacted.make("fixtures") })
  yield* (yield* Session).signIn({ token: result.sessionToken, user: result.user })
})

const run = <A, E>(effect: Effect.Effect<A, E, any>) => effect.pipe(Effect.provide(appLayer)) as Effect.Effect<A, E>

const cabin = "prj_cabin" as ProjectId

describe("a project's icon", () => {
  it("reads as the picker's glyph and back", () => {
    assert.deepStrictEqual(glyphOfProjectIcon("dumbbell"), { _tag: "Symbol", name: "dumbbell" })
    assert.deepStrictEqual(glyphOfProjectIcon("🏡"), { _tag: "Emoji", emoji: "🏡" })
    assert.isUndefined(glyphOfProjectIcon(undefined))
    assert.strictEqual(projectIconOfGlyph({ _tag: "Symbol", name: "tree" }), "tree")
    assert.strictEqual(projectIconOfGlyph({ _tag: "Emoji", emoji: "🏡" }), "🏡")
    assert.isUndefined(projectIconOfGlyph(undefined))
  })

  it.effect("the open project shows the new icon, Home's row follows, and the icon is theirs", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const app = yield* AppClient
        const states = yield* ProjectStates
        const icons: Array<string | undefined> = []
        const fiber = yield* states.state(cabin).pipe(
          Stream.filter(Option.isSome),
          Stream.tap((state) => Effect.sync(() => icons.push(state.value.project.icon))),
          Stream.runDrain,
          Effect.forkChild
        )
        yield* TestClock.adjust("10 millis")
        const chosen = yield* setProjectIcon({ projectId: cabin, icon: "🏡" })
        assert.strictEqual(chosen.icon, "🏡")
        assert.strictEqual(chosen.iconBy, "person")
        yield* TestClock.adjust("10 millis")
        yield* Fiber.interrupt(fiber)
        assert.strictEqual(icons[icons.length - 1], "🏡")
        const row = (yield* app.ListProjects()).find((r) => r.project.id === cabin)
        assert.strictEqual(row?.project.icon, "🏡")

        const cleared = yield* setProjectIcon({ projectId: cabin })
        assert.isUndefined(cleared.icon)
        assert.isUndefined(cleared.iconBy)
        assert.isUndefined((yield* app.ListProjects()).find((r) => r.project.id === cabin)?.project.icon)
      })
    )
  )

  it.effect("an icon the API can't take fails with why, and an unknown project with NotFound", () =>
    run(
      Effect.gen(function* () {
        yield* signIn
        const wrong = yield* Effect.flip(setProjectIcon({ projectId: cabin, icon: "Lake House" }))
        assert.strictEqual(wrong._tag, "InvalidRequest")
        const missing = yield* Effect.flip(setProjectIcon({ projectId: "prj_nope" as ProjectId, icon: "tree" }))
        assert.strictEqual(missing._tag, "NotFound")
      })
    )
  )
})
