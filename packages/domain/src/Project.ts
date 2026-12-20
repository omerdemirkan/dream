import { Schema } from "effect"
import { ProjectId, UserId } from "./Ids.ts"
import { isSingleEmoji, isSymbolName } from "./Links.ts"
import { ModelProvider, UsageLimitReached } from "./Usage.ts"

/**
 * The coding agent that runs the project: its plan's (`harnessOf`), chosen when the project is created. They can
 * move the project to another plan they've connected later (`AppRpcs.SwitchPlan`), which changes it.
 */
export const Harness = Schema.Literals(["claude-code", "codex"])
export type Harness = typeof Harness.Type

/** The subscription a harness runs on: a person can connect both, and each project uses its harness's. */
export const providerOf = (harness: Harness): ModelProvider => (harness === "codex" ? "chatgpt" : "claude")

/** The harness a subscription runs. */
export const harnessOf = (provider: ModelProvider): Harness => (provider === "chatgpt" ? "codex" : "claude-code")

/**
 * How hard the top-level agent reasons: the levels both harnesses take for a session (Claude Code's `effort`,
 * Codex's `model_reasoning_effort`). Each model may accept more (Codex's `ultra`) or fewer.
 */
export const ReasoningEffort = Schema.Literals(["low", "medium", "high", "xhigh", "max"])
export type ReasoningEffort = typeof ReasoningEffort.Type

/**
 * Where the project is, as the agent describes it (`dream status --phase`).
 * Starts at "new" (shown as "Looking into this"). If the agent hasn't set one
 * when its first turn starts, the platform moves it to "exploring".
 * Being paused for usage is not a phase; see `StatusCard.pausedUntil`.
 */
export const ProjectPhase = Schema.Literals(["new", "interviewing", "exploring", "building", "live"])
export type ProjectPhase = typeof ProjectPhase.Type

/**
 * A move of the project to another of their plans (`AppRpcs.SwitchPlan`), the latest one, as the project's record
 * carries it:
 * - `waiting`: asked for. The agent on `from` hands over first (a turn of its own, or the end of the one running),
 *   and messages wait for the agent on `to`. Asking for `from` again cancels it, and the record goes.
 * - `done`: the project runs on `to`, in a new conversation that picks up from the handoff.
 * - `failed`: it couldn't move (`reason`), and runs on `from` as before.
 *
 * Added November 2026; older apps ignore it.
 */
export const PlanSwitch = Schema.Struct({
  from: ModelProvider,
  to: ModelProvider,
  state: Schema.Literals(["waiting", "done", "failed"]),
  requestedAt: Schema.DateTimeUtc,
  /** `done` or `failed`: when. */
  endedAt: Schema.optionalKey(Schema.DateTimeUtc),
  /** `failed`: why, in a few words for their phone. */
  reason: Schema.optionalKey(Schema.String)
})
export type PlanSwitch = typeof PlanSwitch.Type

/**
 * The longest name a project can have, from the agent (`dream status --title`) or the person (`RenameProject`). Home's
 * row and the project's header show about 30 characters of it.
 */
export const ProjectTitleMaxLength = 40

/** Why `text` can't be a project's name, as a phrase ("is empty"), or undefined when it can. */
export const projectTitleProblem = (text: string): string | undefined =>
  text.trim().length === 0
    ? "is empty"
    : /[\n\r\t]/.test(text)
      ? "has to be one line"
      : text.trim() !== text
        ? "has spaces at either end"
        : [...text].length > ProjectTitleMaxLength
          ? `is ${[...text].length} characters; ${ProjectTitleMaxLength} at most`
          : undefined

/** A project's name: one line, trimmed, not empty, `ProjectTitleMaxLength` characters at most. */
export const ProjectTitle = Schema.String.check(
  Schema.makeFilter((text: string) => {
    const problem = projectTitleProblem(text)
    return problem === undefined || problem
  })
)

/**
 * Who gave the project the name it has: Dream, from the first words of the idea, until someone names it (`dream`);
 * the agent (`dream status --title`); or the person (`RenameProject`). A name the person chose stays: the agent's
 * `--title` doesn't replace it.
 */
export const TitleSource = Schema.Literals(["dream", "agent", "person"])
export type TitleSource = typeof TitleSource.Type

/**
 * The project's name as the agent hears of it: with each delivery (`DaemonRpcs.Deliver`, for the turn's prompt) and in
 * `dream status`. Added December 2026.
 */
export const ProjectName = Schema.Struct({
  title: Schema.String,
  by: TitleSource,
  /** When it got this name; absent for names given before Dream kept track. */
  at: Schema.optionalKey(Schema.DateTimeUtc)
})
export type ProjectName = typeof ProjectName.Type

/**
 * Why `text` can't be a project's icon, as a phrase, or undefined when it can: an SF Symbol name or one emoji, from the
 * agent (`dream status --icon`) or the person (`SetProjectIcon`). Home draws either on the project's tile.
 */
export const projectIconProblem = (text: string): string | undefined =>
  isSymbolName(text) || isSingleEmoji(text)
    ? undefined
    : `"${text}" isn't an SF Symbol name (lowercase, dotted: dumbbell, sun.horizon.fill) or one emoji`

/** A project's icon: an SF Symbol name or one emoji (`projectIconProblem`). */
export const ProjectIcon = Schema.String.check(
  Schema.makeFilter((text: string) => {
    const problem = projectIconProblem(text)
    return problem === undefined || problem
  })
)

/**
 * Who chose the project's icon: the agent (`dream status --icon`) or the person (`SetProjectIcon`). An icon the person
 * chose stays: the agent's `--icon` doesn't replace it until they clear theirs.
 */
export const IconSource = Schema.Literals(["agent", "person"])
export type IconSource = typeof IconSource.Type

/** The project's icon as the agent reads it in `dream status`, with who chose it. Added December 2026. */
export const ProjectIconChoice = Schema.Struct({ icon: Schema.String, by: IconSource })
export type ProjectIconChoice = typeof ProjectIconChoice.Type

export const Project = Schema.Struct({
  id: ProjectId,
  ownerId: UserId,
  /**
   * Starts as a few words of the idea (Dream's placeholder); the agent names it (`dream status --title`), and they can
   * rename it (`RenameProject`).
   */
  title: Schema.String,
  /**
   * Who gave it `title`. Absent on projects made before December 2026, whose title the Worker reads as Dream's
   * placeholder when it still matches the idea's first words, and as the agent's otherwise.
   */
  titleBy: Schema.optionalKey(TitleSource),
  /** When it got `title`. Absent where `titleBy` is. */
  titledAt: Schema.optionalKey(Schema.DateTimeUtc),
  /** Short label under the title, e.g. "iOS app" or "Background worker". Set by the agent. */
  kind: Schema.optionalKey(Schema.String),
  /**
   * SF Symbol name for the project tile, e.g. "dumbbell", or one emoji; the app shows either. Set by the agent, or by
   * them (`SetProjectIcon`).
   */
  icon: Schema.optionalKey(Schema.String),
  /**
   * Who chose `icon`, when they did (`person`) or the agent did since December 2026 (`agent`). Absent with no icon,
   * and on icons set before, which are the agent's.
   */
  iconBy: Schema.optionalKey(IconSource),
  /** What they first asked for, verbatim. */
  idea: Schema.String,
  harness: Harness,
  /**
   * The model family its top-level agent runs on (`fable`, `sol`; each turn runs on the family's newest model), when
   * they chose one other than Dream's default (`agentOf` in `Agent.ts` resolves either, and reads a Codex slug saved
   * before families as its family). Only the project's own record carries it (`GetProject`, the live snapshot);
   * Home's rows leave it out. Added November 2026.
   */
  agentModel: Schema.optionalKey(Schema.NonEmptyString),
  /** Its top-level agent's reasoning effort, when they chose one other than Dream's default. Added November 2026. */
  agentEffort: Schema.optionalKey(ReasoningEffort),
  /**
   * Its latest move to another plan, while it waits and once it's over. Like `agentModel`, only the project's own
   * record carries it. Added November 2026.
   */
  planSwitch: Schema.optionalKey(PlanSwitch),
  phase: ProjectPhase,
  /** The one line Home shows under the title: the Status card's `now`, else its `justDid`. */
  headline: Schema.optionalKey(Schema.String),
  /** Lowercase, DNS-safe; the first half of the public hostname. */
  slug: Schema.String,
  /**
   * `https://<slug>-<random>.<domain>`. Assigned at creation and stable for the
   * life of the project; it serves traffic once the agent runs `dream publish`.
   */
  publicUrl: Schema.String,
  /** The sandbox port the public URL forwards to, once published. */
  publishedPort: Schema.optionalKey(Schema.Int),
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc
})
export type Project = typeof Project.Type

/**
 * Whether the agent is up, as the ProjectDO sees it.
 * - `starting`: events are waiting and the ProjectDO is creating or resuming the sandbox to deliver them.
 * - `working`: a turn is running.
 * - `idle`: neither. The sandbox stays awake until `awakeUntil`, then sleeps until something wakes it.
 *
 * New states may be added; the phone treats one it doesn't know as if `activity` were absent.
 */
export const AgentState = Schema.Literals(["idle", "starting", "working"])
export type AgentState = typeof AgentState.Type

/**
 * What the presence dot and state line (Home, a project's header) and the row at the bottom of Chat show. Being
 * paused for usage is `pausedUntil`, and waiting for them is an open ask; neither is a state here.
 */
/** The most characters a progress line may have. dreamd also checks how wide it would be on the phone. */
export const ProgressLineMaxLength = 60

/** One line in the agent's voice saying what it's doing right now ("Making the slip detector stricter"). */
export const ProgressText = Schema.NonEmptyString.check(Schema.isMaxLength(ProgressLineMaxLength))

/**
 * What a long turn is doing, so it shows real progress without a message. dreamd derives it from the turn's
 * harness events (no model) and reports it while someone is watching: a new line at most once a minute, when the
 * work has moved on, and the liveness fields every couple of minutes.
 */
export const TurnProgress = Schema.Struct({
  /** What the agent is doing, once dreamd has something to say. */
  line: Schema.optionalKey(ProgressText),
  /** When the harness last did anything: proof the turn is alive. */
  activeAt: Schema.DateTimeUtc,
  /** Set while one long step (a command, a build, a helper) runs with nothing else happening: since when. */
  waitingSince: Schema.optionalKey(Schema.DateTimeUtc),
  /** When dreamd reported this. */
  at: Schema.DateTimeUtc
})
export type TurnProgress = typeof TurnProgress.Type

export const AgentActivity = Schema.Struct({
  state: AgentState,
  /**
   * When `state` began: when the ProjectDO started bringing the sandbox up (`starting`), when the turn started
   * (`working`), when the last turn ended (`idle`; absent before the first turn).
   */
  since: Schema.optionalKey(Schema.DateTimeUtc),
  /** `idle` only: when the sandbox goes to sleep, a few minutes after the last turn. Past or absent: asleep. */
  awakeUntil: Schema.optionalKey(Schema.DateTimeUtc),
  /** The next scheduled wake (`dream wake`), if there is one. */
  nextWakeAt: Schema.optionalKey(Schema.DateTimeUtc),
  /** `working` only: what the turn is doing, once dreamd has reported it. Absent from older APIs. */
  progress: Schema.optionalKey(TurnProgress)
})
export type AgentActivity = typeof AgentActivity.Type

/** A row on Home. Derived from D1; cheap to list. */
export const ProjectSummary = Schema.Struct({
  project: Project,
  /** Open questions and access requests that need them now. */
  openAsks: Schema.Int,
  /** Milestone progress, which builds before December 2026 draw as a bar on the row. No longer sent. */
  progress: Schema.optionalKey(Schema.Struct({ done: Schema.Int, total: Schema.Int })),
  /** Set while the project waits for a usage window to reset. */
  pausedUntil: Schema.optionalKey(Schema.DateTimeUtc),
  /** As `StatusCard.pausedBy`: a limit they set holds it. Added November 2026. */
  pausedBy: Schema.optionalKey(UsageLimitReached),
  /** Whether the agent is up, and its next wake. Absent from older APIs. */
  activity: Schema.optionalKey(AgentActivity)
})
export type ProjectSummary = typeof ProjectSummary.Type

/**
 * A project they archived (`ArchiveProject`): off Home and out of the needs-you deck, its agent stopped and its
 * sandbox paused with everything in it, until they restore it (`RestoreProject`) as it was.
 */
export const ArchivedProject = Schema.Struct({
  project: Project,
  archivedAt: Schema.DateTimeUtc
})
export type ArchivedProject = typeof ArchivedProject.Type
