/**
 * Choosing a project's icon (`SetProjectIcon`), from Home's hold menu. The picker is the app links' glyph picker
 * (`GlyphPicker`), without a colour; the open project shows the new icon as soon as the API answers, ahead of the
 * live stream's `ProjectChanged`.
 */
import { isSymbolName, type LinkIcon, type ProjectId } from "@dream/domain"
import { Effect } from "effect"
import { AppClient } from "./AppClient.ts"
import { withWriteTimeout } from "./errors.ts"
import { ProjectStates } from "./ProjectStates.ts"

/** Reactivity keys refreshed after a change of icon: Home's rows, and Settings' archived list. */
export const projectIconChanged = ["projects", "archived"] as const

/** A project's icon (a symbol name or an emoji) as the picker's glyph. */
export const glyphOfProjectIcon = (icon: string | undefined): LinkIcon | undefined =>
  icon === undefined || icon === ""
    ? undefined
    : isSymbolName(icon)
      ? { _tag: "Symbol", name: icon }
      : { _tag: "Emoji", emoji: icon }

/** The picker's glyph as a project's icon; undefined is the default (and an image, which the picker never offers). */
export const projectIconOfGlyph = (glyph: LinkIcon | undefined): string | undefined =>
  glyph?._tag === "Symbol" ? glyph.name : glyph?._tag === "Emoji" ? glyph.emoji : undefined

/** Sets the project's icon, or without `icon` clears it. */
export const setProjectIcon = Effect.fn("setProjectIcon")(function* (input: {
  readonly projectId: ProjectId
  readonly icon?: string | undefined
}) {
  const app = yield* AppClient
  const project = yield* app
    .SetProjectIcon({ projectId: input.projectId, ...(input.icon === undefined ? {} : { icon: input.icon }) })
    .pipe(withWriteTimeout)
  yield* ProjectStates.use((states) => states.iconChanged(project))
  return project
})
