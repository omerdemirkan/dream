/**
 * Renaming a project (`RenameProject`), from Home's hold menu or the project's header. The phone tidies what they typed
 * the way the API would take it (one line, trimmed, `ProjectTitleMaxLength` at most), and the open project shows the
 * new name as soon as the API answers, ahead of the live stream's `ProjectChanged`.
 */
import { type ProjectId, ProjectTitleMaxLength } from "@dream/domain"
import { Effect } from "effect"
import { AppClient } from "./AppClient.ts"
import { withWriteTimeout } from "./errors.ts"
import { ProjectStates } from "./ProjectStates.ts"

/** Reactivity keys refreshed after a rename: Home's rows, and Settings' archived list. */
export const projectRenamed = ["projects", "archived"] as const

/**
 * What they typed as a name: whitespace collapsed to single spaces, trimmed, cut at `ProjectTitleMaxLength`
 * characters. Undefined when that leaves nothing, or the name it already has.
 */
export const projectTitleInput = (typed: string, current: string): string | undefined => {
  const title = [...typed.replace(/\s+/g, " ").trim()].slice(0, ProjectTitleMaxLength).join("").trim()
  return title.length === 0 || title === current ? undefined : title
}

export const renameProject = Effect.fn("renameProject")(function* (input: {
  readonly projectId: ProjectId
  readonly title: string
}) {
  const app = yield* AppClient
  const project = yield* app.RenameProject(input).pipe(withWriteTimeout)
  yield* ProjectStates.use((states) => states.renamed(project))
  return project
})
