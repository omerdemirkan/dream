/**
 * Renaming, changing the icon of, archiving and deleting a project: Home's
 * long-press menu (iOS's own context menu, through expo-router's `Link.Menu`),
 * and the actions the project's header and Settings' archived list share with it.
 */
import type { Project } from "@dream/domain"
import * as Haptics from "expo-haptics"
import { Link } from "expo-router"
import { useAtomSet } from "@effect/atom-react"
import { Option } from "effect"
import type { ReactNode } from "react"
import { Alert } from "react-native"
import { projectTitleInput } from "../data/rename.ts"
import { archiveProjectFn, deleteProjectFn, renameProjectFn } from "../state/atoms.ts"
import { projectIconSheetAtom } from "../state/ui.ts"
import { useAction, useToast } from "./actions.ts"

export function useProjectActions(project: Pick<Project, "id" | "title" | "icon">) {
  const archive = useAction(archiveProjectFn)
  const remove = useAction(deleteProjectFn)
  const rename = useAction(renameProjectFn)
  const openIconSheet = useAtomSet(projectIconSheetAtom)
  const toast = useToast()
  return {
    deleting: remove.busy,
    /** iOS's text prompt with the name it has; its agent hears of the new one on its next turn. */
    rename: () =>
      Alert.prompt(
        "Rename",
        "Its agent will use the name you give it.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Save",
            isPreferred: true,
            onPress: (value?: string) => {
              const title = projectTitleInput(value ?? "", project.title)
              if (title === undefined) return
              rename.run(
                { projectId: project.id, title },
                { onFailure: (message) => toast(`Couldn’t rename it. ${message}`) }
              )
            }
          }
        ],
        "plain-text",
        project.title
      ),
    /** The icon sheet (`ProjectIconSheet`): a symbol or an emoji, which its agent's own no longer replaces. */
    changeIcon: () =>
      openIconSheet(Option.some({ id: project.id, ...(project.icon === undefined ? {} : { icon: project.icon }) })),
    /** Leaves Home at once, with Undo in the toast. */
    archive: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      toast(`Archived ${project.title}`, { restore: project.id, done: true })
      archive.run(project.id, { onFailure: (message) => toast(`Couldn’t archive ${project.title}. ${message}`) })
    },
    /** Asks first: there's no undoing it. */
    confirmDelete: () =>
      Alert.alert(
        `Delete ${project.title}?`,
        "Its code and app, its chat and status, its published link and any keys only it used are deleted for good. Services your other projects use stay connected.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Delete",
            style: "destructive",
            onPress: () => {
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
              remove.run(project.id, {
                onSuccess: () => toast(`Deleted ${project.title}`, { done: true }),
                onFailure: (message) => toast(`Couldn’t delete ${project.title}. ${message}`)
              })
            }
          }
        ]
      )
  }
}

/** A Home row: a tap opens the project; holding it brings up Rename, Change icon, Archive and Delete. */
export function ProjectLink(props: { readonly project: Project; readonly children: ReactNode }) {
  const { rename, changeIcon, archive, confirmDelete } = useProjectActions(props.project)
  return (
    <Link href={{ pathname: "/project/[id]", params: { id: props.project.id } }} asChild>
      <Link.Trigger>{props.children}</Link.Trigger>
      <Link.Menu>
        <Link.MenuAction title="Rename" icon="pencil" onPress={rename} />
        <Link.MenuAction title="Change icon" icon="photo" onPress={changeIcon} />
        <Link.MenuAction title="Archive" icon="archivebox" onPress={archive} />
        <Link.MenuAction title="Delete" icon="trash" destructive onPress={confirmDelete} />
      </Link.Menu>
    </Link>
  )
}
