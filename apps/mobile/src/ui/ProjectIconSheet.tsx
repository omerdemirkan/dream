/**
 * Changing a project's icon: the app links' glyph picker (a symbol or an emoji), on the project's own plain tile.
 * Opened from Home's hold menu (`useProjectActions().changeIcon`); mounted once over every screen.
 */
import type { LinkIcon, Project } from "@dream/domain"
import { useAtom } from "@effect/atom-react"
import { Option } from "effect"
import { useState } from "react"
import { ScrollView } from "react-native"
import { glyphOfProjectIcon, projectIconOfGlyph } from "../data/projectIcon.ts"
import { setProjectIconFn } from "../state/atoms.ts"
import { projectIconSheetAtom } from "../state/ui.ts"
import { useAction } from "./actions.ts"
import { GlyphPicker, Heading, Sheet } from "./IconPicker.tsx"
import { Button, Tile } from "./kit.tsx"

export function ProjectIconSheet() {
  const [sheet, setSheet] = useAtom(projectIconSheetAtom)
  const close = () => setSheet(Option.none())
  const project = Option.getOrUndefined(sheet)
  return (
    <Sheet visible={project !== undefined} onClose={close}>
      {project ? <ChangeIcon key={project.id} project={project} onDone={close} /> : null}
    </Sheet>
  )
}

function ChangeIcon(props: { readonly project: Pick<Project, "id" | "icon">; readonly onDone: () => void }) {
  const { project } = props
  const [glyph, setGlyph] = useState<LinkIcon | undefined>(glyphOfProjectIcon(project.icon))
  const save = useAction(setProjectIconFn)
  return (
    <ScrollView keyboardShouldPersistTaps="handled" bounces={false}>
      <Heading title="Change icon" />
      <GlyphPicker
        icon={glyph}
        blank="Default"
        tile={(icon) => <Tile icon={projectIconOfGlyph(icon)} />}
        onPick={setGlyph}
      />
      <Button
        title="Done"
        style={{ marginTop: 22 }}
        busy={save.busy}
        onPress={() => {
          const icon = projectIconOfGlyph(glyph)
          if (icon === project.icon) return props.onDone()
          save.run({ projectId: project.id, icon }, { onSuccess: props.onDone })
        }}
      />
    </ScrollView>
  )
}
