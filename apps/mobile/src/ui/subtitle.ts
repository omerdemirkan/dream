/**
 * The one line under a project's name in its header: the agent's (`dream note`), Dream's sentence while a pause
 * holds the project, or Dream's own state line when the agent has nothing to say there or Dream has something it can't.
 */
import type { Harness, StatusCard, UsageLimitReached } from "@dream/domain"
import { DateTime } from "effect"
import { aheadLabel, planName, type Presence, type StateLine, sentPending } from "../data/presence.ts"
import type { ProjectState } from "../data/projectState.ts"
import { needsThem } from "./asks.ts"

/** The subtitle's type size, under the project's name. */
export const subtitleSize = 13

/** Dream's sentence for a pause, as the header says it. */
export const pauseText = (
  until: DateTime.Utc,
  by: UsageLimitReached | undefined,
  harness: Harness,
  now: DateTime.Utc,
  timeZone?: string
): string => {
  const when = aheadLabel(until, now, timeZone)
  if (by === undefined) return `Paused until ${when}, when your ${planName(harness)} usage resets.`
  return by.limit === "project"
    ? `Paused at the ${by.percent}% limit you set for this project, until you raise it or ${when}.`
    : `Paused to keep ${by.percent}% of your plan free, until you change that or ${when}.`
}

/**
 * The agent's line: its note's, or until it writes a note, the card's `now` sentence. Absent when it pins nothing
 * (`dream note --nothing`) or has said nothing yet.
 */
const agentLine = (status: StatusCard): string | undefined => {
  const line = (status.note === undefined ? status.now : status.note.line)?.replace(/\s+/g, " ").trim()
  return line === "" ? undefined : line
}

export type Subtitle =
  /** The agent's line, or Dream's pause sentence in its place: amber while a question or access request waits on them. */
  | { readonly _tag: "Line"; readonly text: string; readonly need: boolean }
  /** Dream's own state line (`headerLine`). */
  | { readonly _tag: "State"; readonly line: StateLine }

/**
 * The agent's line, so the header never says two things at once. Dream's state line instead when there's no line
 * (nothing pinned, or no snapshot yet), and when Dream has something to say the agent can't: the plan it runs on is
 * missing, or they just sent something and its computer is starting, waking or picking it up (feedback to their tap,
 * gone within a minute or two). `timeZone` is for tests.
 */
export const subtitleOf = (input: {
  readonly presence: Presence
  /** The project's live state; `undefined` before the snapshot. */
  readonly project: ProjectState | undefined
  /** Dream's state line (`headerLine`); `undefined` when it has nothing to say. */
  readonly state: StateLine | undefined
  readonly now: DateTime.Utc
  readonly timeZone?: string
}): Subtitle | undefined => {
  const { presence, project, now } = input
  const state = input.state === undefined ? undefined : ({ _tag: "State", line: input.state } as const)
  const line = project ? agentLine(project.status) : undefined
  if (project === undefined || line === undefined) return state
  const { status, messages } = project
  const dreams =
    presence._tag === "NoPlan" ||
    presence._tag === "Starting" ||
    ((presence._tag === "Awake" || presence._tag === "Asleep") && sentPending(messages, now))
  if (dreams) return state
  const until = status.pausedUntil
  const paused = until !== undefined && DateTime.isGreaterThan(until, now)
  return {
    _tag: "Line",
    text: paused ? pauseText(until, status.pausedBy, project.project.harness, now, input.timeZone) : line,
    need: messages.some(needsThem)
  }
}
