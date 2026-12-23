/**
 * What Dream paid to run one project, from its row on Dream usage: this month's total and last month's, and a line
 * per thing it paid for. Settings' own header, so back (or the edge swipe) returns to Dream usage.
 */
import { ProjectId } from "@dream/domain"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { useLocalSearchParams } from "expo-router"
import { useEffect } from "react"
import { ActivityIndicator, Text } from "react-native"
import { projectCostsPage } from "../../data/costs.ts"
import { projectCostsAtom, projectsAtom } from "../../state/atoms.ts"
import { CostRow, costsFootnote, Total } from "../../ui/Costs.tsx"
import { DetailScreen } from "../../ui/DetailScreen.tsx"
import { color } from "../../ui/theme.ts"
import { Footnote, SectionHeading } from "../../ui/Usage.tsx"

const decodeProjectId = Schema.decodeUnknownOption(ProjectId)

export default function ProjectCostsScreen() {
  const params = useLocalSearchParams<{ id: string }>()
  const projectId = Option.getOrUndefined(decodeProjectId(params.id))
  if (!projectId) return null
  return <ProjectCosts projectId={projectId} />
}

function ProjectCosts(props: { readonly projectId: ProjectId }) {
  const result = useAtomValue(projectCostsAtom(props.projectId))
  const refresh = useAtomRefresh(projectCostsAtom(props.projectId))
  useEffect(() => refresh(), [refresh])
  const summaries = Option.getOrUndefined(AsyncResult.value(useAtomValue(projectsAtom)))
  const title = summaries?.find((s) => s.project.id === props.projectId)?.project.title ?? "Dream usage"
  const costs = result.waiting ? undefined : Option.getOrUndefined(AsyncResult.value(result))
  const page = costs ? projectCostsPage(costs) : undefined
  return (
    <DetailScreen title={title}>
      {page ? (
        <>
          <Total total={page.total} aside={page.lastMonth} size={34} />
          <Text style={{ fontSize: 14, lineHeight: 19.6, color: color.t3 }}>{page.about}</Text>
          {page.rows.length > 0 ? (
            <>
              <SectionHeading>What it paid for</SectionHeading>
              {page.rows.map((row) => (
                <CostRow key={row.key} row={row} nested />
              ))}
            </>
          ) : null}
          <Footnote>{costsFootnote}</Footnote>
        </>
      ) : costs ? (
        <Text style={{ fontSize: 15, lineHeight: 21, color: color.t2, marginTop: 4 }}>
          Dream hasn’t paid anything to run it yet.
        </Text>
      ) : AsyncResult.isFailure(result) ? (
        <Text style={{ fontSize: 14.5, color: color.t2, marginTop: 16 }}>Costs aren’t available right now.</Text>
      ) : (
        <ActivityIndicator color={color.t3} style={{ marginTop: 40 }} />
      )}
    </DetailScreen>
  )
}
