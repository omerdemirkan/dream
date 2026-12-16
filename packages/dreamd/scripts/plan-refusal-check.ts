/**
 * Runs one real harness turn on this machine against a fake model server that turns the plan away, and prints how
 * dreamd's harness ended it: the outcome, the usage reading, and whether it read the answer as the plan refusing
 * (`refused`), which is what stops the retries and tells Dream to say so. The fake answers as the provider does
 * when it won't serve the account any more:
 *
 *   node packages/dreamd/scripts/plan-refusal-check.ts codex no-plan        (429 usage_not_included)
 *   node packages/dreamd/scripts/plan-refusal-check.ts codex unauthorized   (401)
 *   node packages/dreamd/scripts/plan-refusal-check.ts codex limit          (a usage limit: not a refusal)
 *   node packages/dreamd/scripts/plan-refusal-check.ts claude-code unauthorized
 *
 * Exits 1 when the turn wasn't read as expected: a refusal (and no limit) for `no-plan`, `unauthorized` and
 * `forbidden`, a limit for `limit`, a completed turn for `ok`. `REPEAT=n` runs n turns in a row on one session.
 * Unset CODEX_HOME first if this machine has one: Codex would read that login instead of the sandbox's empty one. Needs the bridges installed under $HOME (`HOME=… node packages/dreamd/src/bin/dreamd.ts bootstrap`,
 * which needs pnpm); uses a scratch project directory under /tmp.
 */
import { spawn } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { DreamdConfig } from "../src/Config.ts"
import { Harness } from "../src/harness/Harness.ts"
import { Models } from "../src/harness/Models.ts"

const [harness = "codex", mode = "no-plan"] = process.argv.slice(2)
if (harness !== "codex" && harness !== "claude-code") throw new Error(`no harness ${harness}`)
const port = 19_500 + Math.floor(Math.random() * 400)
const scratch = mkdtempSync(join(tmpdir(), "plan-refusal-"))

const fake = spawn(
  process.execPath,
  [join(import.meta.dirname, harness === "codex" ? "fake-responses.ts" : "fake-anthropic.ts"), String(port)],
  { env: { ...process.env, MODE: mode }, stdio: ["ignore", "ignore", "inherit"] }
)
await new Promise((resolve) => setTimeout(resolve, 800))
if (harness === "claude-code") process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`

const config = DreamdConfig.layerFromRecord({
  HOME: process.env.HOME ?? "/root",
  DREAM_STATE_DIR: join(scratch, "state"),
  DREAM_WORKDIR: scratch,
  DREAM_API_URL: "http://127.0.0.1:9",
  DREAM_PROJECT_ID: "prj_refusalcheck",
  DREAM_PROJECT_TOKEN: "check",
  DREAM_DAEMON_TOKEN: "check",
  DREAM_HARNESS: harness,
  DREAM_CODEX_BASE_URL: `http://127.0.0.1:${port}/backend-api/codex`
})

const run = Effect.gen(function* () {
  const agent = yield* Harness
  // REPEAT=n: n turns in a row on the same session, as dreamd retries; the last one is reported.
  const turns = Number(process.env.REPEAT ?? 1)
  for (let i = 1; ; i++) {
    const started = Date.now()
    const result = yield* agent.turn("say hi", {
      ask: () => Effect.succeed({ _tag: "NotSent", reason: "no phone in this check" })
    })
    if (i >= turns) return { ...result, ms: Date.now() - started }
    console.log(`turn ${i}: ${Date.now() - started} ms, ${JSON.stringify(result.outcome)}`)
  }
}).pipe(
  Effect.provide(
    Harness.layer.pipe(Layer.provide(Models.layer), Layer.provideMerge(config), Layer.provideMerge(NodeServices.layer))
  )
)

const result = await Effect.runPromise(run).finally(() => fake.kill())
console.log(
  JSON.stringify(
    {
      harness,
      mode,
      ms: result.ms,
      outcome: result.outcome,
      limit: result.usage.limit,
      refused: result.refused,
      progressed: result.progressed
    },
    null,
    2
  )
)
const expected =
  mode === "ok"
    ? result.outcome._tag === "Completed" && result.refused === undefined
    : mode === "limit"
      ? result.usage.limit !== undefined && result.refused === undefined
      : result.refused !== undefined && result.usage.limit === undefined
process.exit(expected ? 0 : 1)
