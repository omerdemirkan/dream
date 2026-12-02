/**
 * The Worker: phone RPC (`Routes.app`), sandbox RPC (`Routes.sandbox`), the
 * live WebSocket hand-off to ProjectDO, media, OAuth callbacks, Codex's token
 * refresh, and the gateway that maps `<slug>-<rand>.<domain>` to a project's
 * sandbox port. It serves the API host as a custom domain and `*.<domain>/*`
 * as a zone route, and dispatches by host. A cron refreshes expiring
 * credentials and cleans up abandoned sign-ins; another, hourly, fills in the
 * metering ledger (E2B runs a webhook missed, yesterday's storage).
 *
 * Config read here (init) is bound by alchemy at deploy from the deploying
 * shell's environment. Operator secrets are not: they're Cloudflare dashboard
 * secrets, read when a request runs (see Config.ts).
 */
import * as Cloudflare from "@alchemy.run/cloudflare"
import type { D1Database, R2Bucket } from "@cloudflare/workers-types"
import type { ProjectId } from "@dream/domain"
import { ALCHEMY_DEV } from "alchemy"
import { RuntimeContext } from "alchemy/RuntimeContext"
import { Config, Effect, Option } from "effect"
import type { HttpClientRequest } from "effect/http"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { mailDomain, type SendEmailBinding } from "./email/Mailer.ts"
import { route } from "./http/Router.ts"
import type { ProjectFetch } from "./project/Client.ts"
import ProjectDO from "./ProjectDO.ts"
import RelayDO from "./RelayDO.ts"
import OpenAICallDO, { SidebandPath } from "./OpenAICallDO.ts"
import { UpstreamFailure } from "@dream/domain"
import { hourlyMetering, maintenance, type WorkerBindings, workerLayer } from "./WorkerLayer.ts"
import { Database, Media, Updates } from "./Resources.ts"

/** The apex domain Dream runs on, e.g. "omer.build". */
export const DreamDomain = Config.NonEmptyString("DREAM_DOMAIN")

/** The API's hostname; defaults to `dream.<domain>`. */
export const ApiHost = Config.option(Config.NonEmptyString("DREAM_API_HOST"))

/** The Worker's script name, fixed so secrets set outside alchemy stay attached to it. */
export const WorkerName = "dream-api"

/** Set once R2 is enabled on the account; until then the Worker runs without media storage. */
export const R2Enabled = Config.Boolean("DREAM_R2_ENABLED").pipe(Config.withDefault(false))

/**
 * Set once Cloudflare Email Service can send for the domain (Workers Paid, and a deploy token with Email Sending:
 * Edit); the Stack then onboards `mail.<domain>` and the Worker gets its `send_email` binding. Until then
 * `EmailAccessLink` fails with "email isn't set up".
 */
export const EmailEnabled = Config.Boolean("DREAM_EMAIL_ENABLED").pipe(Config.withDefault(false))

/** Emails of the people who see everyone's costs in the app, comma-separated (read at runtime by Config.ts). */
export const Operators = Config.String("DREAM_OPERATORS").pipe(Config.withDefault(""))

/**
 * Dream's AI gateway (`openai.<domain>`, OpenAI's API on Dream's key) for the apps the agent builds: "true" turns it
 * on. A plain binding, so a deploy without it leaves it off and the host answering 404.
 */
export const AiGatewayEnabled = Config.Boolean("DREAM_AI_GATEWAY_ENABLED").pipe(Config.withDefault(false))

export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  Effect.gen(function* () {
    const domain = yield* DreamDomain
    const apiHost = Option.getOrElse(yield* ApiHost, () => `dream.${domain}`)
    const operators = yield* Operators
    const local = yield* ALCHEMY_DEV
    const port = local ? yield* Config.option(Config.Port("PORT")) : Option.none()
    const localKeys = local
      ? yield* Config.all({
          DREAM_ENCRYPTION_KEY: Config.Redacted("DREAM_LOCAL_ENCRYPTION_KEY"),
          DREAM_SIGNING_KEY: Config.Redacted("DREAM_LOCAL_SIGNING_KEY"),
          DEV_LOGIN_SECRET: Config.Redacted("DREAM_LOCAL_DEV_LOGIN_SECRET")
        })
      : {}
    // DREAM_ENCRYPTION_KEY and DREAM_SIGNING_KEY are Worker secrets generated once by
    // infra/scripts/ensure-secrets.ts, outside alchemy's state, and never rotated by a deploy.
    return {
      main: import.meta.url,
      name: WorkerName,
      domain: apiHost,
      routes: [{ pattern: `*.${domain}/*`, zoneName: domain }],
      workersDev: false,
      ...(Option.isSome(port) ? { dev: { port: port.value, strictPort: true } } : {}),
      // Query strings carry one-time secrets: OAuth codes on the callbacks (the provider picks the format), the live
      // WebSocket ticket, the connect page's ticket. Keep them out of Workers Logs; the rest is as before.
      observability: {
        enabled: true,
        headSamplingRate: 1,
        logs: { enabled: true, invocationLogs: true, persist: true, headSamplingRate: 1 },
        redactQueryString: true
      },
      env: {
        ...localKeys,
        DREAM_API_HOST: apiHost,
        DREAM_AI_GATEWAY_ENABLED: String(yield* AiGatewayEnabled),
        ...(operators.trim() === "" ? {} : { DREAM_OPERATORS: operators })
      }
    }
  }),
  Effect.gen(function* () {
    const projects = yield* ProjectDO
    // Bound so the Worker exports the class; ProjectDOs reach relays through the env, and the Worker never does.
    yield* RelayDO
    const calls = yield* OpenAICallDO
    const database = yield* Cloudflare.D1.QueryDatabase(Database)
    const r2Enabled = yield* R2Enabled
    const media = r2Enabled ? yield* Cloudflare.R2.ReadWriteBucket(Media) : undefined
    const updates = r2Enabled ? yield* Cloudflare.R2.ReadWriteBucket(Updates) : undefined
    const domain = yield* DreamDomain
    const mail = (yield* EmailEnabled)
      ? yield* Cloudflare.Email.Send(
          yield* Cloudflare.Email.SendEmail("Email", { allowedSenderAddresses: [`dream@${mailDomain(domain)}`] })
        )
      : undefined

    const bindings = Effect.gen(function* () {
      const d1 = (yield* database.raw) as unknown as D1Database
      const r2 = media === undefined ? undefined : ((yield* media.raw) as unknown as R2Bucket)
      const updatesBucket = updates === undefined ? undefined : ((yield* updates.raw) as unknown as R2Bucket)
      const email = mail === undefined ? undefined : ((yield* mail.raw) as unknown as SendEmailBinding)
      return {
        email,
        d1,
        r2,
        updates: updatesBucket,
        fetchProject: (projectId: ProjectId, request: HttpClientRequest.HttpClientRequest) =>
          (
            projects.getByName(projectId).fetch as unknown as (
              r: HttpClientRequest.HttpClientRequest
            ) => ReturnType<ProjectFetch>
          )(request),
        forwardLive: (projectId: ProjectId, request: Request) =>
          projects
            .getByName(projectId)
            .fetch(HttpServerRequest.fromWeb(request))
            .pipe(Effect.catch(() => Effect.succeed(HttpServerResponse.text("Unavailable", { status: 503 })))),
        attachSideband: (request) =>
          calls
            .getByName(request.id)
            .fetch(
              HttpServerRequest.fromWeb(
                new Request(`https://openai-call${SidebandPath}`, { method: "POST", body: JSON.stringify(request) })
              )
            )
            .pipe(
              Effect.flatMap((response) =>
                response.status < 300
                  ? Effect.void
                  : Effect.fail(new UpstreamFailure({ service: "OpenAI", message: `sideband ${response.status}` }))
              ),
              Effect.catch((error) =>
                Effect.fail(
                  error instanceof UpstreamFailure
                    ? error
                    : new UpstreamFailure({ service: "OpenAI", message: "couldn't reach the sideband" })
                )
              )
            )
      } satisfies Omit<WorkerBindings, "afterResponse">
    })

    yield* Cloudflare.Workers.cron("*/5 * * * *", () =>
      Effect.flatMap(bindings, (b) => maintenance.pipe(Effect.provide(workerLayer(b)))).pipe(
        Effect.catchCause((cause) => Effect.logError("maintenance failed", cause))
      )
    )

    yield* Cloudflare.Workers.cron("17 * * * *", () =>
      Effect.flatMap(bindings, (b) => hourlyMetering.pipe(Effect.provide(workerLayer(b)))).pipe(
        Effect.catchCause((cause) => Effect.logError("hourly metering failed", cause))
      )
    )

    return {
      fetch: Effect.gen(function* () {
        const raw = yield* Cloudflare.Request
        const b = yield* bindings
        const context = yield* Cloudflare.WorkerExecutionContext
        const runtime = yield* RuntimeContext
        const afterResponse = (effect: Effect.Effect<void>) =>
          context.waitUntil(effect).pipe(Effect.provideService(RuntimeContext, runtime))
        return yield* route(raw).pipe(Effect.provide(workerLayer({ ...b, afterResponse })))
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("request failed", cause).pipe(
            Effect.as(HttpServerResponse.text("Something went wrong", { status: 500 }))
          )
        )
      )
    }
  }).pipe(
    Effect.provide([
      Cloudflare.D1.QueryDatabaseBinding,
      Cloudflare.R2.ReadWriteBucketBinding,
      Cloudflare.Email.SendBinding,
      Cloudflare.Workers.CronEventSourceLive
    ])
  )
) {}
