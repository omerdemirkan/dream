/**
 * Whether a failed turn was the provider turning the plan away, rather than something that passes. Each harness
 * ends such a turn with the provider's answer as its error, after its own retries (checked against Codex 0.167.1
 * and Claude Code 2.1.322 with `scripts/plan-refusal-check.ts`):
 *
 * - Codex on a ChatGPT plan that doesn't include it (a subscription that ended, or a tier without Codex): the
 *   backend's 429 `usage_not_included`, which Codex words as "To use Codex with your ChatGPT plan, upgrade to Plus"
 *   and records as `usage_limit_exceeded`, so without this it reads as a usage limit that never resets. A 402
 *   (`deactivated_workspace`), a 403 that isn't Cloudflare's page, or a model "not supported when using Codex with
 *   a ChatGPT account" say the same. A 401 is the sign-in: "unexpected status 401 Unauthorized".
 * - Claude Code: a 401 ("HTTP 401: authentication_failed", "OAuth token has been revoked", "Please run /login") is
 *   the sign-in; a 403 ("Failed to authenticate. API Error: 403 …") is the account no longer having Claude Code.
 *
 * Anything else (a 5xx, a dropped stream, a timeout) passes, and the turn is tried again as before. A turn the
 * provider turned away won't run however often it's tried, so dreamd stops trying and Dream says why.
 */
import type { Harness, PlanRefusal } from "@dream/domain"
import { Option } from "effect"

const codexPlan =
  /To use Codex with your ChatGPT plan|usage_not_included|not supported when using Codex with a ChatGPT account|unexpected status 402|deactivated_workspace|unexpected status 403/i
const codexSignIn =
  /unexpected status 401|access token could not be refreshed|authentication session could not be refreshed|log out and sign in again/i
const claudePlan = /API Error: 403|permission_error|does(?:n't| not) have access to Claude/i
const claudeSignIn =
  /HTTP 401|API Error: 401|authentication_error|authentication_failed|OAuth token (?:has been revoked|has expired|revoked|expired)|Please run \/login|Invalid bearer token/i
/** Cloudflare's own block page: a network problem on the way, not the plan. */
const blockPage = /cloudflare|<html|<!doctype/i

/** The refusal in a turn's error message, if it is one. */
export const refusalOf = (harness: Harness, message: string): Option.Option<PlanRefusal> => {
  if (blockPage.test(message)) return Option.none()
  const [plan, signIn] = harness === "codex" ? [codexPlan, codexSignIn] : [claudePlan, claudeSignIn]
  if (signIn.test(message)) return Option.some({ problem: "signIn", message })
  if (plan.test(message)) return Option.some({ problem: "plan", message })
  return Option.none()
}
