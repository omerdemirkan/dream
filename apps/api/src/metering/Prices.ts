/**
 * The price book: Dream's estimate of what each meter event cost, at the providers' list prices, for the app to
 * show. Prices live here and never in the events, so a change of price never rewrites history: the D1 sink prices
 * an event once, as it records it, and keeps the book's date beside the estimate (`PriceBook`).
 *
 * Plan fees and what plans include (E2B Pro's $150 a month, Browserbase's 100 hours, R2's 10 GB, Email Service's
 * 3,000 messages) are left out: every quantity is priced as if past the included amount, so a project's estimate
 * doesn't depend on what the others used first.
 *
 * Sources, fetched 2026-11-08 (docs/research/metering.md):
 * - E2B: e2b.dev/pricing, $0.000014 per vCPU-second and $0.0000045 per GiB-second of RAM.
 * - Browserbase: browserbase.com/pricing, $0.12 per browser hour with a one-minute minimum, proxies $12 per GB.
 * - Namespace: namespace.so/pricing, macOS pay-as-you-go per minute by shape; the last 15 seconds of a minute
 *   round down.
 * - Cloudflare: R2 $0.015 per GB-month; Email Service $0.35 per 1,000 messages
 *   (developers.cloudflare.com/email-service/platform/pricing).
 */
import type { CostCenter, CostPayer, CostUnit } from "@dream/domain"
import { DateTime } from "effect"
import type { MeterEvent, MeterName } from "./Meter.ts"

/** The date of the prices below, kept with each estimate. */
export const PriceBook = "2026-11-08"

export const E2BPrices = { vcpuSecond: 0.000014, gibSecond: 0.0000045 } as const
export const BrowserbasePrices = { hour: 0.12, minimumMinutes: 1, proxyGb: 12 } as const
/** Per minute, by vCPU count; another shape is priced per vCPU at the smallest one's rate. */
export const NamespaceMacPerMinute: Readonly<Record<number, number>> = { 4: 0.06, 6: 0.09, 8: 0.12 }
export const R2Prices = { gbMonth: 0.015 } as const
export const EmailPrices = { message: 0.35 / 1000 } as const

/** What a meter counts toward in the app. */
export const centerOf: Record<MeterName, CostCenter> = {
  sandbox_run: "sandbox",
  browser_session: "browser",
  mac_session: "mac",
  storage_day: "storage",
  email_sent: "email"
}

export const unitOf: Record<CostCenter, CostUnit> = {
  sandbox: "hour",
  browser: "minute",
  mac: "minute",
  storage: "gbMonth",
  email: "message"
}

/** An event's estimate: dollars, and its amount in its center's unit (billed minutes, hours, GB-months, …). */
export interface Priced {
  readonly center: CostCenter
  readonly payer: CostPayer
  readonly usd: number
  readonly units: number
}

/** Namespace's billed minutes: started minutes, but the last 15 seconds of one round down; at least one. */
export const macMinutes = (ms: number) => Math.max(1, Math.ceil((ms / 1000 - 15) / 60))

/** Browserbase's billed minutes: started minutes, at least one. */
export const browserMinutes = (ms: number) => Math.max(BrowserbasePrices.minimumMinutes, Math.ceil(ms / 60_000))

const daysInMonth = (at: DateTime.Utc) => {
  const start = DateTime.startOf(at, "month")
  return Math.round(
    (DateTime.toEpochMillis(DateTime.add(start, { months: 1 })) - DateTime.toEpochMillis(start)) / 86_400_000
  )
}

/** Prices one event from the book; what it can't price is 0. Never fails. */
export const price = (event: MeterEvent): Priced => {
  const q = event.quantities
  const get = (key: string) => q[key] ?? 0
  const center = centerOf[event.meter]
  const payer: CostPayer = event.dimensions.payer === "person" ? "person" : "dream"
  switch (event.meter) {
    case "sandbox_run": {
      const seconds = get("ms") / 1000
      const usd = seconds * (get("vcpus") * E2BPrices.vcpuSecond + (get("memory_mb") / 1024) * E2BPrices.gibSecond)
      return { center, payer, usd, units: seconds / 3600 }
    }
    case "browser_session": {
      const minutes = browserMinutes(get("ms"))
      const usd = (minutes / 60) * BrowserbasePrices.hour + (get("proxy_bytes") / 1e9) * BrowserbasePrices.proxyGb
      return { center, payer, usd, units: minutes }
    }
    case "mac_session": {
      const minutes = macMinutes(get("ms"))
      const vcpus = get("vcpus") || 4
      const perMinute = NamespaceMacPerMinute[vcpus] ?? vcpus * (NamespaceMacPerMinute[4]! / 4)
      return { center, payer, usd: minutes * perMinute, units: minutes }
    }
    case "storage_day": {
      const gbMonths = get("bytes") / 1e9 / daysInMonth(event.at)
      return { center, payer, usd: gbMonths * R2Prices.gbMonth, units: gbMonths }
    }
    case "email_sent": {
      const messages = get("recipients") || 1
      return { center, payer, usd: messages * EmailPrices.message, units: messages }
    }
  }
}
