/** Work that has to finish after the response went out (workerd's `waitUntil`), as a service so tests run it in Node. */
import { Context, Effect, Layer } from "effect"

export class AfterResponse extends Context.Service<
  AfterResponse,
  { readonly run: (effect: Effect.Effect<void>) => Effect.Effect<void> }
>()("@dream/api/AfterResponse") {
  /** Forked, for tests and anywhere the runtime outlives the request. */
  static readonly layerFork = Layer.succeed(
    AfterResponse,
    AfterResponse.of({ run: (effect) => Effect.asVoid(Effect.forkDetach(effect)) })
  )
}
