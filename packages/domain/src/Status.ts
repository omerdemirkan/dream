/**
 * The Status card: what the agent keeps current with `dream status` and `dream note`.
 *
 * Since December 2026 the agent writes a note (`note`, Note.ts): its line is the one under the project's name, in the
 * project and on Home (as `now`). Until the agent writes one, apps show `now` there.
 *
 * Older builds show the card pinned above Chat: `now`, and opened, the media with their captions. `justDid` and
 * `next` are no longer shown or asked for (November 2026), nor are milestones (December 2026); they stay in the
 * contract because older builds still read them.
 */
import { Schema } from "effect"
import { MessageId } from "./Ids.ts"
import { fitLine, linkUrlProblem, wrapLines } from "./Links.ts"
import { MediaRef } from "./Media.ts"
import { type NoteBlockInput, type NoteInput, NoteLimits, NotePresence, StatusNote } from "./Note.ts"
import { ProjectIconChoice, ProjectName, ProjectPhase } from "./Project.ts"
import { UsageLimitReached } from "./Usage.ts"
import { Workstream } from "./Workstream.ts"

/** Something the agent would need from them, pinned to a milestone. No longer produced (see above). */
export const Need = Schema.Struct({
  /** A short noun phrase, shown as "Needs …" in amber while its ask is open. */
  what: Schema.NonEmptyString,
  /** Roughly when, in the agent's words. Absent means now. */
  when: Schema.optionalKey(Schema.String),
  /** The question or access request that resolves this need, once the agent has sent one. */
  messageId: Schema.optionalKey(MessageId)
})
export type Need = typeof Need.Type

export const MilestoneState = Schema.Literals(["done", "current", "upcoming"])
export type MilestoneState = typeof MilestoneState.Type

/** No longer produced or shown (see above). */
export const Milestone = Schema.Struct({
  title: Schema.NonEmptyString,
  state: MilestoneState,
  /** When it was done, or when it's expected (e.g. the next scheduled run). */
  date: Schema.optionalKey(Schema.DateTimeUtc),
  detail: Schema.optionalKey(Schema.String),
  needs: Schema.Array(Need)
})
export type Milestone = typeof Milestone.Type

export const StatusCard = Schema.Struct({
  phase: ProjectPhase,
  /** When the current phase began ("Building · day 3"). */
  phaseSince: Schema.DateTimeUtc,
  /** One sentence: the line under the project's name until the agent writes a note, whose line then fills it. */
  now: Schema.optionalKey(Schema.String),
  /** No longer shown (see above). */
  justDid: Schema.optionalKey(Schema.String),
  /** No longer shown (see above). */
  next: Schema.optionalKey(Schema.String),
  /** Screenshots and recordings shown with `justDid`. */
  media: Schema.Array(MediaRef),
  /** Always empty since December 2026: Dream no longer keeps milestones. Required because older builds read it. */
  milestones: Schema.Array(Milestone),
  /**
   * The project's workstreams (`dream work`), every state. While two or more are active, apps that know them show a
   * row for each in place of `now`, which stays the sentence for Home and for older apps. Added in November 2026.
   */
  workstreams: Schema.optionalKey(Schema.Array(Workstream)),
  /** Set by Dream, not the agent, while a usage limit holds the project. */
  pausedUntil: Schema.optionalKey(Schema.DateTimeUtc),
  /**
   * With `pausedUntil`, when it's a limit they set on the project that holds it rather than the plan's own; it
   * lasts until they raise or clear it, or until `pausedUntil` (the week's reset). Added November 2026; older apps
   * read it as the plan's pause, which ends at the same time.
   */
  pausedBy: Schema.optionalKey(UsageLimitReached),
  /**
   * The agent's note (Note.ts): its line is the one under the project's name. Absent: the agent hasn't written one,
   * and apps show `now` there. A note with no `line` pins nothing. Added December 2026; older apps ignore it and keep
   * showing `now`, which Dream fills from the note's line.
   */
  note: Schema.optionalKey(StatusNote),
  updatedAt: Schema.DateTimeUtc
})
export type StatusCard = typeof StatusCard.Type

/**
 * The card as the agent reads it (`dream status`, `dream note`): the card, and the project's name with who gave it,
 * since the agent sees its name nowhere else. Added December 2026; `name` is absent from older APIs.
 */
export const AgentStatusCard = Schema.Struct({
  ...StatusCard.fields,
  name: Schema.optionalKey(ProjectName),
  /** The project's icon and who chose it, when it has one. Added December 2026; absent from older APIs too. */
  icon: Schema.optionalKey(ProjectIconChoice)
})
export type AgentStatusCard = typeof AgentStatusCard.Type

// ---------------------------------------------------------------------------
// The agent's note (Note.ts)
// ---------------------------------------------------------------------------

/**
 * The most Dream takes for a note's line: how it laid out when apps showed it above Chat on a 6.3" iPhone
 * (mocks/screens/status-directions/a-note.html), 16 pt type about 303 pt wide, two lines at most; a quiet line 14
 * pt, about 326 pt wide, on one. Apps now show it on one line under the project's name and cut the rest, so a short
 * line reads best; the limit stays so a script that passed it still does. The widths here run over, because the estimate runs a little wide. Checked in
 * the Simulator (iPhone, iOS 26, December 2026): every fixture line breaks where this says it does.
 */
export const noteLineOnCard = (
  line: string,
  quiet = false
): { readonly lines: number; readonly shown: string; readonly whole: boolean } => {
  const text = line.replace(/\s+/g, " ").trim()
  const [width, size, most] = quiet ? [337, 14, 1] : [322, 16, 2]
  const lines = wrapLines(text, width, size)
  if (lines.length <= most) return { lines: lines.length, shown: text, whole: true }
  const kept = lines.slice(0, most - 1)
  const last = fitLine(lines.slice(most - 1).join(" "), width, size).shown
  return { lines: lines.length, shown: [...kept, last].join(" "), whole: false }
}

/** Whether the card has the agent's note, and if not, the `now` sentence apps show in its place (if any). */
export const notePresenceOf = (card: Pick<StatusCard, "note" | "now">): NotePresence => {
  if (card.note !== undefined) return NotePresence.cases.Written.make({})
  const now = card.now?.replace(/\s+/g, " ").trim()
  return NotePresence.cases.Unwritten.make(now === undefined || now === "" ? {} : { now })
}

/** What `now` becomes when the agent writes `note` without one: its line, or nothing when it pins nothing. */
export const nowFromNote = (note: Pick<StatusNote, "line">): string | undefined => {
  const line = note.line?.replace(/\s+/g, " ").trim()
  return line === undefined || line === "" ? undefined : line
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * What's wrong with a note the agent sent, against `NoteLimits`, as sentences it can act on; empty when nothing is.
 * Dream checks the rest where it has the facts: that media are this project's uploads, that an ask's message is an
 * open question or access request, that there are workstreams to show.
 */
export const noteProblems = (note: NoteInput): ReadonlyArray<string> => {
  const problems: Array<string> = []
  const blocks = note.blocks ?? []
  const long = (what: string, text: string, max: number) => {
    if (text.trim() === "") problems.push(`${what} is empty.`)
    else if (text.length > max) problems.push(`${what} is ${text.length} characters; keep it to ${max}.`)
  }
  const optional = (what: string, text: string | undefined, max: number) => {
    if (text !== undefined) long(what, text, max)
  }
  if (note.line === undefined) {
    if (blocks.length > 0 || note.quiet !== undefined)
      problems.push("A note needs a line: it's what shows under the project's name.")
  } else {
    long("The line", note.line, NoteLimits.lineChars)
    if (note.line.trim() !== "" && note.line.length <= NoteLimits.lineChars) {
      const fit = noteLineOnCard(note.line, note.quiet === true)
      if (!fit.whole)
        problems.push(
          note.quiet === true
            ? `A quiet line gets one line, and this takes ${fit.lines}; it would read "${fit.shown}". Say less: the project's name shows one short line under it.`
            : `The line takes ${fit.lines} lines where two at most fit; it would read "${fit.shown}". Say less: the project's name shows one short line under it.`
        )
    }
  }
  if (blocks.length > NoteLimits.blocks)
    problems.push(`It has ${count(blocks.length, "block")}; a note takes ${NoteLimits.blocks} at most.`)
  const tally = (tag: NoteBlockInput["_tag"]) => blocks.filter((b) => b._tag === tag).length
  if (tally("Ask") > NoteLimits.asks)
    problems.push("A note points at one ask at most: the one thing that needs them now.")
  if (tally("Plan") > 1) problems.push("A note has one plan at most.")
  if (tally("Workstreams") > 1) problems.push("A note shows the workstreams once at most.")
  if (tally("Link") > NoteLimits.links) problems.push(`A note has ${NoteLimits.links} links at most.`)
  blocks.forEach((block, index) => {
    const at = `Block ${index + 1} (${block._tag})`
    switch (block._tag) {
      case "Prose":
        return long(`${at}'s text`, block.text, NoteLimits.proseChars)
      case "Plan":
        if (block.steps.length < 2) problems.push(`${at} needs at least two steps; one step isn't a plan.`)
        if (block.steps.length > NoteLimits.planSteps)
          problems.push(`${at} has ${block.steps.length} steps; keep it to ${NoteLimits.planSteps}.`)
        block.steps.forEach((step, i) => {
          long(`${at}, step ${i + 1}'s title`, step.title, NoteLimits.stepChars)
          optional(`${at}, step ${i + 1}'s detail`, step.detail, NoteLimits.stepChars)
        })
        return
      case "Media":
        if (block.items.length === 0) problems.push(`${at} has no media.`)
        if (block.items.length > NoteLimits.mediaItems)
          problems.push(`${at} has ${block.items.length} items; keep it to ${NoteLimits.mediaItems}.`)
        block.items.forEach((item, i) => {
          optional(`${at}, item ${i + 1}'s title`, item.title, NoteLimits.mediaTitleChars)
          optional(`${at}, item ${i + 1}'s caption`, item.caption, NoteLimits.captionChars)
        })
        return
      case "Ask":
        return optional(`${at}'s text`, block.text, NoteLimits.askChars)
      case "When":
        return long(`${at}'s text`, block.text, NoteLimits.whenChars)
      case "Link": {
        if (block.reason.trim() === "")
          problems.push(`${at} has no reason. Every link says, in your words, why it's here.`)
        else long(`${at}'s reason`, block.reason, NoteLimits.reasonChars)
        optional(`${at}'s title`, block.title, NoteLimits.linkTitleChars)
        const url = linkUrlProblem(block.url)
        if (url !== undefined) problems.push(`${at}'s url ${url}.`)
        return
      }
      case "Workstreams":
        return
    }
  })
  return problems
}
