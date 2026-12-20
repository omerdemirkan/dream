/**
 * @dream/agent-context — everything the agent reads from Dream:
 * the system prompt, Dream's skills, and each turn's prompt.
 *
 * The prompt, skill and task-prompt text is canonical in the sections in
 * docs/prompts/; `bun run sync-prompts` regenerates ./generated/prompts.ts.
 */
import {
  renderAgentEvent,
  type AgentEvent,
  familyOf,
  type Harness,
  type MediaId,
  modelName,
  type NotePresence,
  type ProjectName
} from "@dream/domain"
import { DateTime, Order } from "effect"

export { skills, systemPrompt, taskPrompt } from "./generated/prompts.ts"
export { type SkillName, skillNames } from "./sections.ts"

/** One session that worked in a turn: the agent's own, or a subagent's. */
export interface SessionSpend {
  readonly own: boolean
  /** A subagent's description, as the agent gave it. */
  readonly description?: string | undefined
  /** The model, as the agent named it or as the provider reports it. */
  readonly model?: string | undefined
  readonly effort?: string | undefined
  /** Model calls. */
  readonly steps: number
  /** The most context one of its steps sent, in tokens. */
  readonly peakContext: number
  /** What it cost: dollars at list prices, or (`LastTurn.priced` false) a unit common to the turn's sessions. */
  readonly cost: number
  /** The part of `cost` spent sending the session afresh after a pause had let its cache lapse. */
  readonly recached: number
}

/** What the previous turn used, which the next turn's prompt opens with (`renderLastTurn`). */
export interface LastTurn {
  readonly startedAt: DateTime.Utc
  readonly endedAt: DateTime.Utc
  /** Whether `cost` is in dollars (it isn't for a provider whose prices dreamd doesn't know). */
  readonly priced: boolean
  /** Every session with a step in the turn, the agent's own included. */
  readonly sessions: ReadonlyArray<SessionSpend>
  /** Their weekly window (used percent) at the turn's first model call and at its end, when both were read. */
  readonly weekly?: { readonly before: number; readonly after: number } | undefined
}

export interface TurnPromptInput {
  /** The events that woke the agent, in any order; they are shown oldest first. */
  readonly events: ReadonlyArray<AgentEvent>
  readonly now: DateTime.Utc
  /** Their IANA time zone. Times are shown in it, so "7:00" means 7:00 where they are. */
  readonly timeZone?: string | undefined
  /** Attachments dreamd couldn't copy into the sandbox, so the prompt doesn't point at a missing file. */
  readonly missingAttachments?: ReadonlySet<MediaId> | undefined
  /** What the previous turn used; the prompt says so after the time. */
  readonly lastTurn?: LastTurn | undefined
  /** The project's name and who gave it, as the last delivery carried it (`renderProjectName`). */
  readonly name?: ProjectName | undefined
  /** Whether the agent has written its note, as the last delivery carried it (`renderNotePresence`). */
  readonly note?: NotePresence | undefined
}

const byTime = Order.mapInput(DateTime.Order, (event: AgentEvent) => event.at)

const render = (
  heading: string,
  { events, now, timeZone, missingAttachments, lastTurn, name, note }: TurnPromptInput
): string => {
  const zone = timeZone ?? "UTC"
  const clock = DateTime.format(now, {
    locale: "en-US",
    timeZone: zone,
    dateStyle: "full",
    timeStyle: "short"
  })
  const sorted = [...events].sort(byTime)
  const body =
    sorted.length === 0
      ? "Nothing new has arrived."
      : sorted.map((event) => renderAgentEvent(event, { timeZone: zone, missingAttachments })).join("\n\n")
  const spent = lastTurn === undefined ? "" : renderLastTurn(lastTurn)
  const named = name === undefined ? "" : renderProjectName(name, lastTurn)
  const noted = note === undefined ? "" : renderNotePresence(note)
  const before = [spent, named, noted].filter((part) => part !== "").map((part) => `${part}\n\n`)
  return `It's ${clock} where they are (${zone}).\n\n${before.join("")}${heading}:\n\n${body}\n`
}

/**
 * What a turn's prompt says about the project's name, since the agent sees it nowhere else: while it's still Dream's
 * placeholder, that it is, on every turn until the agent names it; after they renamed it, that it's theirs, on the
 * first turn since. Otherwise nothing.
 */
export const renderProjectName = (name: ProjectName, lastTurn?: LastTurn | undefined): string => {
  if (name.by === "dream")
    return (
      `The project is still called "${name.title}" on their Home, above Chat and on its notifications: a placeholder ` +
      "Dream cut from the first words of their idea. Once you know what it is, name it with `dream status --title`, " +
      "in a few words they'd use for it themselves."
    )
  const renamedSince =
    name.by === "person" &&
    (lastTurn === undefined || name.at === undefined || DateTime.isGreaterThan(name.at, lastTurn.startedAt))
  return renamedSince
    ? `They renamed the project "${name.title}" since your last turn. That's its name now, so use it when you mention ` +
        "the project; Dream keeps their name whatever `dream status --title` says."
    : ""
}

/**
 * What a turn's prompt says while the agent hasn't written its note: what they see under the project's name in its
 * place (the `now` sentence, or Dream's own state line), and what a note is for. Once it has, nothing.
 */
export const renderNotePresence = (note: NotePresence): string => {
  if (note._tag === "Written") return ""
  const end = note.now !== undefined && /[.!?…]$/.test(note.now) ? "" : "."
  const shown =
    note.now === undefined
      ? "the line under the project's name is Dream's own."
      : `under the project's name they see your \`dream status --now\` sentence, "${note.now}"${end}`
  return (
    `You haven't written a note yet, so ${shown} A note (\`dream note\`) is where you tell them where things ` +
    "stand, in your words."
  )
}

/**
 * The user-turn prompt that starts a turn: the current time where they are, what the last turn used, then what
 * woke the agent.
 */
export const renderTurnPrompt = (input: TurnPromptInput): string => render("What woke you", input)

/**
 * Input given to a turn that's already running (Claude Code and Codex both
 * accept it mid-turn), for events that arrive while the agent works.
 */
export const renderSteerPrompt = ({ lastTurn: _, name: _name, note: _note, ...input }: TurnPromptInput): string =>
  render("This arrived while you were working", input)

const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`)

const dollars = (n: number) => (n < 1 ? `$${n.toFixed(2)}` : n < 10 ? `$${n.toFixed(1)}` : `$${Math.round(n)}`)

const span = (startedAt: DateTime.Utc, endedAt: DateTime.Utc) => {
  const minutes = Math.max(
    1,
    Math.round((DateTime.toEpochMillis(endedAt) - DateTime.toEpochMillis(startedAt)) / 60_000)
  )
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`
}

const sum = (sessions: ReadonlyArray<SessionSpend>, of: (session: SessionSpend) => number) =>
  sessions.reduce((total, session) => total + of(session), 0)

const sized = (steps: number, peakContext: number, unit = "") =>
  `${steps} ${steps === 1 ? "step" : "steps"}, up to ${tokens(peakContext)}${unit}`

const subagentName = ({ description, model, effort }: SessionSpend) => {
  const how = [model, effort].filter((part) => part !== undefined && part !== "").join(", ")
  const name = description === undefined ? "a subagent" : `"${description}"`
  return how === "" ? name : `${name} (${how})`
}

/**
 * What the previous turn used, session by session, since the agent can't see its own spending otherwise: the total
 * in dollars at list prices when they're known, each session's share with its steps and the most context it sent,
 * and, when it's large, the share spent re-sending sessions whose cache had lapsed. The system prompt's Usage
 * section tells the agent what this paragraph is.
 */
export const renderLastTurn = ({ startedAt, endedAt, priced, sessions, weekly }: LastTurn): string => {
  const total = sum(sessions, (session) => session.cost)
  if (total <= 0) return ""
  const share = (cost: number) => {
    const percent = (100 * cost) / total
    return percent < 1 ? "under 1%" : `${Math.round(percent)}%`
  }
  const own = sessions.filter((session) => session.own)
  const subagents = sessions.filter((session) => !session.own).sort((a, b) => b.cost - a.cost)
  const ownSize = sized(
    sum(own, (session) => session.steps),
    Math.max(0, ...own.map((session) => session.peakContext)),
    " tokens of context"
  )
  const rest = subagents.slice(3)
  const parts = [
    `Your last turn ran ${span(startedAt, endedAt)}${priced ? ` and came to about ${dollars(total)} at API prices` : ""}.`,
    ...(weekly !== undefined && weekly.after > weekly.before
      ? [
          `Their weekly window went from ${Math.round(weekly.before)}% to ${Math.round(weekly.after)}% while it ran, which counts anything else on their plan meanwhile.`
        ]
      : []),
    ...(own.length === 0
      ? []
      : subagents.length === 0
        ? [`It was all your own session: ${ownSize}.`]
        : [`Your own session was ${share(sum(own, (session) => session.cost))} of it: ${ownSize}.`]),
    ...(subagents.length === 0
      ? []
      : [
          `Subagents: ${[
            ...subagents
              .slice(0, 3)
              .map(
                (session) =>
                  `${subagentName(session)} ${share(session.cost)}, ${sized(session.steps, session.peakContext)}`
              ),
            ...(rest.length === 0
              ? []
              : [`${rest.length} more, ${share(sum(rest, (session) => session.cost))} together`])
          ].join("; ")}.`
        ]),
    ...(sum(sessions, (session) => session.recached) / total >= 0.1
      ? [
          `About ${share(sum(sessions, (session) => session.recached))} of it went to sending sessions afresh after a pause had let their cache lapse.`
        ]
      : [])
  ]
  return parts.join(" ")
}

export interface TaskPromptInput {
  /** The wake's reason, as the agent gave it. */
  readonly why: string
  /** The agent's brief: the whole of what the task's session is told about the job. */
  readonly brief: string
  readonly now: DateTime.Utc
  readonly timeZone?: string | undefined
}

/** The prompt that starts a scheduled task's session (`dream wake --task`): the time where they are, then the brief. */
export const renderTaskPrompt = ({ why, brief, now, timeZone }: TaskPromptInput): string => {
  const zone = timeZone ?? "UTC"
  const clock = DateTime.format(now, { locale: "en-US", timeZone: zone, dateStyle: "full", timeStyle: "short" })
  return `It's ${clock} where they are (${zone}).\n\nThe agent scheduled this job ("${why}"). Its brief:\n\n${brief.trim()}\n`
}

export interface GuidanceChange {
  /** Whether the system prompt changed. */
  readonly prompt: boolean
  /** Whether any of Dream's skills changed. */
  readonly skill: boolean
}

/**
 * Said before the turn's prompt the first time a session that keeps its conversation (Claude Code's) runs on new
 * guidance from Dream, so the agent doesn't work from what it remembers of the old.
 */
export const renderGuidanceNote = ({ prompt, skill }: GuidanceChange): string => {
  const changed = [
    ...(prompt ? ["your system prompt is the new version now"] : []),
    ...(skill
      ? ["Dream's skills changed, so read again any you need rather than rely on what you remember of them"]
      : [])
  ]
  return `Dream updated its guidance for you since your last turn: ${changed.join(", and ")}.\n`
}

export interface ModelChange {
  readonly harness: Harness
  /** The concrete model the turn runs on, e.g. `claude-fable-5-2`. */
  readonly model: string
  /** The one the conversation's last turn ran on. */
  readonly was: string
}

/**
 * Said before the turn's prompt when it runs on another model than the last turn did: a project chooses a family, and
 * each turn runs on its newest model, so a CLI release can move it (or they chose another family).
 */
export const renderModelNote = ({ harness, model, was }: ModelChange): string => {
  // A concrete model's family: Claude's ids name it (`claude-fable-5-2`), as Codex's slugs do.
  const of = (id: string) =>
    familyOf(harness, harness === "claude-code" ? (/^claude-([a-z]+)-/.exec(id)?.[1] ?? id) : id)
  const family = of(model)
  return family !== undefined && family === of(was)
    ? `Since your last turn you run on the newest ${modelName(harness, family)}, ${model}; your last turn ran on ${was}.\n`
    : `Since your last turn you run on another model, ${model}; your last turn ran on ${was}.\n`
}

export interface HandoffInput {
  /** The previous conversation's log, if it was found. */
  readonly log?: string | undefined
  /** Its last exchanges, oldest first: Dream's prompts to the agent, and what the agent said. */
  readonly recent: ReadonlyArray<{ readonly from: "dream" | "you"; readonly text: string }>
}

/**
 * Said before the turn's prompt in a new conversation that replaces one whose guidance changed (Codex keeps a
 * conversation's instructions for its whole life): where the old one is, and how it ended.
 */
export const renderHandoff = ({ log, recent }: HandoffInput): string => {
  const where =
    log === undefined
      ? "Its log wasn't found, so the project's files and git history are what you have of it."
      : `Its log is ${log} (JSON lines; the messages are the "response_item" lines). Read more of it when you need to.`
  const exchanges =
    recent.length === 0
      ? ""
      : `\n\nHow it ended:\n\n${recent.map(({ from, text }) => `[${from === "dream" ? "Dream" : "You"}]\n${text.trim()}`).join("\n\n")}`
  return `Dream started this conversation for you because its guidance for you changed; your instructions are the new version. It continues your previous conversation with this project. ${where}${exchanges}\n`
}

export interface PlanHandoffInput {
  /** The harness the project ran on, and the one it runs on now. */
  readonly from: Harness
  readonly to: Harness
  /** The previous conversation's log, if it was found. */
  readonly log?: string | undefined
  /** The previous harness's own summary of the conversation, from when it last compacted, if it wrote a readable one. */
  readonly summary?: string | undefined
  /** Its last exchanges, oldest first, as in `HandoffInput`. */
  readonly recent: HandoffInput["recent"]
}

const harnessLabel: Record<Harness, string> = { "claude-code": "Claude Code", codex: "Codex" }
const logLines: Record<Harness, string> = {
  "claude-code": 'the messages are its "user" and "assistant" lines',
  codex: 'the messages are its "response_item" lines'
}

/**
 * Said before the turn's prompt in the new conversation of a project moved to another plan, and so to another harness
 * (`AppRpcs.SwitchPlan`): what dreamd could read of the old conversation without a model, which reaches the new agent
 * whether or not the old one wrote it a handoff. The turn's `PlanSwitched` event says the rest.
 */
export const renderPlanHandoff = ({ from, to, log, summary, recent }: PlanHandoffInput): string => {
  const where =
    log === undefined
      ? "Its log wasn't found, so the project's files and git history are what you have of it."
      : `Its log is ${log} (JSON lines; ${logLines[from]}). Read more of it when you need to.`
  const summarized =
    summary === undefined
      ? ""
      : `\n\nWhen it last compacted, ${harnessLabel[from]} summarized the conversation up to then:\n\n${summary.trim()}`
  const exchanges =
    recent.length === 0
      ? ""
      : `\n\nHow it ended:\n\n${recent.map(({ from: who, text }) => `[${who === "dream" ? "Dream" : "Its agent"}]\n${text.trim()}`).join("\n\n")}`
  return (
    `Until now this project's agent ran on ${harnessLabel[from]}. They moved the project to another plan, so you ` +
    `carry on as its agent, on ${harnessLabel[to]}, in a new conversation that continues that one. ${where}` +
    `${summarized}${exchanges}\n`
  )
}
