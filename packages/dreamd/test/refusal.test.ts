/**
 * Which failed turns are the provider turning the plan away (`harness/Refusal.ts`). The messages are the ones each
 * harness ended a turn with against the fakes' refusing modes (`scripts/plan-refusal-check.ts`), next to failures
 * that pass and a usage limit, which mustn't read as one.
 */
import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"
import { refusalOf } from "../src/harness/Refusal.ts"

const problem = (harness: "codex" | "claude-code", message: string) =>
  Option.getOrUndefined(Option.map(refusalOf(harness, message), (refusal) => refusal.problem))

describe("a turn the provider turned away", () => {
  it("reads Codex's answers for a plan without Codex and for a sign-in it no longer takes", () => {
    assert.strictEqual(
      problem("codex", "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus."),
      "plan"
    )
    assert.strictEqual(
      problem(
        "codex",
        'unexpected status 403 Forbidden: {"detail":"You do not have an active ChatGPT subscription."}, url: https://chatgpt.com/backend-api/codex/responses'
      ),
      "plan"
    )
    assert.strictEqual(
      problem("codex", 'unexpected status 402 Payment Required: {"detail":{"code":"deactivated_workspace"}}'),
      "plan"
    )
    assert.strictEqual(
      problem("codex", "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account."),
      "plan"
    )
    assert.strictEqual(
      problem("codex", 'unexpected status 401 Unauthorized: {"detail":"Unauthorized"}, url: https://chatgpt.com/x'),
      "signIn"
    )
    assert.strictEqual(
      problem("codex", "Your access token could not be refreshed. Please log out and sign in again."),
      "signIn"
    )
  })

  it("reads Claude Code's", () => {
    assert.strictEqual(problem("claude-code", "HTTP 401: authentication_failed"), "signIn")
    assert.strictEqual(problem("claude-code", "OAuth token has been revoked. Please run /login"), "signIn")
    assert.strictEqual(
      problem("claude-code", "Failed to authenticate. API Error: 403 This account doesn't have access to Claude Code."),
      "plan"
    )
  })

  it("lets everything else pass, to be tried again", () => {
    assert.isUndefined(problem("codex", "You've hit your usage limit. Upgrade to Pro or try again at 5:24 PM."))
    assert.isUndefined(problem("codex", "unexpected status 500 Internal Server Error: upstream"))
    assert.isUndefined(problem("codex", "stream disconnected before completion"))
    assert.isUndefined(problem("claude-code", "API Error: 529 Overloaded"))
    // Cloudflare's own page is the way there, not the plan.
    assert.isUndefined(
      problem("codex", "unexpected status 403 Forbidden: <html><title>Just a moment...</title> cloudflare</html>")
    )
    // Each harness's words only.
    assert.isUndefined(problem("claude-code", "To use Codex with your ChatGPT plan, upgrade to Plus"))
  })

  it("keeps the provider's words", () => {
    const message = "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus."
    assert.deepStrictEqual(Option.getOrUndefined(refusalOf("codex", message)), { problem: "plan", message })
  })
})
