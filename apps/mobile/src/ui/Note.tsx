/**
 * The agent's note (mocks/screens/status-directions/a-note.html): folded above Chat, its line; opened over Chat (in
 * `RoadmapSheet`), the blocks the agent chose, in order, and when it wrote them (not for the note made from its card
 * before it wrote one). What it says is `noteView.ts`'s.
 */
import { type AppLink, linkHost, type NoteMedia, type PlanStep, type WorkstreamId } from "@dream/domain"
import { useAtomValue } from "@effect/atom-react"
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import * as WebBrowser from "expo-web-browser"
import { useRef } from "react"
import { type HostInstance, Pressable, Text, useWindowDimensions, View } from "react-native"
import type { ProjectState } from "../data/projectState.ts"
import { linksAtom } from "../state/atoms.ts"
import { useOpenLink } from "./AppLinks.tsx"
import { useOpenMessage } from "./hooks.ts"
import { Dot, Icon } from "./kit.tsx"
import { LinkTile } from "./LinkTile.tsx"
import { MediaTile } from "./Media.tsx"
import type { NoteBlockView, NoteView } from "./noteView.ts"
import type { RowView } from "./workstreamRows.ts"
import { bigTextScale, color } from "./theme.ts"

type Shown = Extract<NoteView, { _tag: "Note" }>

/** The note's line and the folded card's size: 16 pt on up to two lines; a quiet one 14 pt on one. */
export const noteType = {
  line: { fontSize: 16, lineHeight: 22, letterSpacing: -0.19 },
  quiet: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1 }
} as const

function Chevron(props: { readonly up?: boolean; readonly size?: number }) {
  return (
    <Icon
      name="chevDown"
      size={props.size ?? 13}
      color={color.t3}
      weight="semibold"
      style={props.up ? { transform: [{ rotate: "180deg" }] } : undefined}
    />
  )
}

/** What the folded note says: Dream's pause while one holds the project, else the agent's line. */
export const foldedText = (note: Shown) => note.pause?.text ?? note.line

/** The note above Chat, at its full folded size: the line beside the chevron, or a quiet line with no surface. */
export function NoteLine(props: { readonly note: Shown }) {
  const { note } = props
  if (note.quiet)
    return (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingLeft: 2,
          paddingRight: 10,
          paddingVertical: 8
        }}
      >
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={bigTextScale}
          style={{ flex: 1, ...noteType.quiet, color: color.t2 }}
        >
          {note.line}
        </Text>
        {note.opens ? <Chevron size={12} /> : null}
      </View>
    )
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 12,
        paddingLeft: 18,
        paddingRight: 16,
        paddingVertical: 13
      }}
    >
      <Text
        numberOfLines={2}
        maxFontSizeMultiplier={bigTextScale}
        style={{ flex: 1, ...noteType.line, color: color.t1 }}
      >
        {foldedText(note)}
      </Text>
      {note.opens ? (
        <View style={{ marginTop: 5 }}>
          <Chevron />
        </View>
      ) : null}
    </View>
  )
}

/** The note folded to one line while they read back through Chat or type. */
export function NoteFolded(props: { readonly note: Shown; readonly working: boolean; readonly height: number }) {
  const { note } = props
  return (
    <View style={{ height: props.height, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16 }}>
      <Dot kind={note.ask ? "need" : props.working && !note.pause ? "live" : "quiet"} />
      <Text numberOfLines={1} style={{ flex: 1, fontSize: 15, letterSpacing: -0.15, color: color.t1 }}>
        {foldedText(note)}
      </Text>
      {note.opens ? <Chevron /> : null}
    </View>
  )
}

// ---------------------------------------------------------------------------
// Opened
// ---------------------------------------------------------------------------

function Prose(props: { readonly text: string }) {
  return (
    <Text style={{ marginTop: 14, fontSize: 15.5, lineHeight: 23, letterSpacing: -0.08, color: color.t2 }}>
      {props.text}
    </Text>
  )
}

function StepMarker(props: { readonly state: PlanStep["state"]; readonly paused: boolean }) {
  const box = {
    width: 18,
    height: 18,
    borderRadius: 9,
    marginTop: 1.5,
    alignItems: "center",
    justifyContent: "center"
  } as const
  if (props.state === "done")
    return (
      <View style={[box, { backgroundColor: "rgba(255,255,255,0.18)" }]}>
        <Icon name="check" size={9} color={color.t1} weight="bold" />
      </View>
    )
  if (props.state === "current")
    return (
      <View style={[box, { borderWidth: 1.5, borderColor: color.t1 }]}>
        <Dot
          kind={props.paused ? "quiet" : "live"}
          style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color.t1 }}
        />
      </View>
    )
  return <View style={[box, { borderWidth: 1.5, borderColor: "rgba(255,255,255,0.25)" }]} />
}

/** A checklist: done, the one being worked on, and what's still to come. */
function Plan(props: { readonly steps: ReadonlyArray<PlanStep>; readonly paused: boolean; readonly ask: boolean }) {
  return (
    <View accessibilityRole="list" style={{ marginTop: 12 }}>
      {props.steps.map((step, i) => (
        <View
          key={`${step.title}-${i}`}
          accessible
          accessibilityLabel={`${step.title}${step.detail ? `. ${step.detail}` : ""}, ${step.state === "done" ? "done" : step.state === "current" ? "now" : "to come"}`}
          style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 5 }}
        >
          <StepMarker state={step.state} paused={props.paused} />
          <View style={{ flex: 1 }}>
            <Text
              style={{
                fontSize: 15,
                lineHeight: 21,
                letterSpacing: -0.1,
                fontWeight: step.state === "current" ? "600" : "400",
                color: step.state === "done" ? color.t3 : step.state === "current" ? color.t1 : color.t2
              }}
            >
              {step.title}
            </Text>
            {step.detail ? (
              <Text style={{ fontSize: 13, lineHeight: 18, marginTop: 1, color: props.ask ? color.need : color.t3 }}>
                {step.detail}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  )
}

/** One to three pictures or recordings side by side, each opening full screen, with a title and what it shows. */
function Media(props: { readonly items: ReadonlyArray<NoteMedia> }) {
  const { width: W } = useWindowDimensions()
  // The sheet sits 20 pt in from each side and pads its content 18 pt.
  const inner = W - 76
  const three = props.items.length === 3
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, marginTop: 14 }}>
      {props.items.map((item) => {
        const { media } = item
        const ratio = media.width && media.height ? media.height / media.width : 15 / 9
        const width = three
          ? Math.floor((inner - 20) / 3)
          : Math.min(ratio < 1 ? 200 : ratio < 1.4 ? 150 : 112, Math.floor((inner - 10) / props.items.length))
        const height = Math.min(Math.round(width * ratio), three ? 176 : 200)
        const caption = item.caption ?? media.caption
        return (
          <View key={media.id} style={{ width }}>
            <MediaTile media={media} width={width} height={height} caption={false} />
            {item.title ? (
              <Text
                numberOfLines={2}
                style={{ marginTop: 7, fontSize: 13, lineHeight: 17, fontWeight: "600", color: color.t1 }}
              >
                {item.title}
              </Text>
            ) : null}
            {caption ? (
              <Text
                numberOfLines={4}
                style={{ marginTop: item.title ? 1 : 7, fontSize: 12.5, lineHeight: 17, color: color.t2 }}
              >
                {caption}
              </Text>
            ) : null}
          </View>
        )
      })}
    </View>
  )
}

/** The open question or access request the note stands for; tapping opens it, as from Chat. */
function Ask(props: {
  readonly projectId: ProjectState["project"]["id"]
  readonly block: Extract<NoteBlockView, { _tag: "Ask" }>
}) {
  const ref = useRef<HostInstance>(null)
  const open = useOpenMessage()
  const { block } = props
  const later = block.later !== undefined
  const action = block.message?._tag === "Access" ? (later ? "Connect now" : "Connect") : "Answer"
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={`${block.heading}${later ? `, for later, ${block.later}` : ""}`}
      accessibilityHint="Opens it"
      onPress={() =>
        open({ projectId: props.projectId, messageId: block.messageId, message: block.message, from: ref })
      }
      style={({ pressed }) => ({
        marginTop: 16,
        borderRadius: 16,
        paddingTop: 13,
        paddingHorizontal: 15,
        paddingBottom: 14,
        borderWidth: 1,
        borderColor: color.needLine,
        borderStyle: later ? "dashed" : "solid",
        backgroundColor: later ? "transparent" : color.needBg,
        opacity: pressed ? 0.7 : 1
      })}
    >
      {later ? (
        <Text style={{ fontSize: 12.5, color: color.t3, marginBottom: 4 }}>{`For later, ${block.later}`}</Text>
      ) : null}
      <Text style={{ fontSize: 15.5, lineHeight: 21, fontWeight: "600", letterSpacing: -0.15, color: color.need }}>
        {block.heading}
      </Text>
      {block.text ? (
        <Text style={{ fontSize: 14, lineHeight: 20, marginTop: 4, color: color.t2 }}>{block.text}</Text>
      ) : null}
      <View
        style={{
          alignSelf: "flex-start",
          marginTop: 12,
          height: 32,
          paddingHorizontal: 13,
          borderRadius: 14,
          justifyContent: "center",
          backgroundColor: later ? "transparent" : color.need,
          borderWidth: later ? 1 : 0,
          borderColor: color.line2
        }}
      >
        <Text style={{ fontSize: 14, fontWeight: "600", color: later ? color.t1 : color.needInk }}>{action}</Text>
      </View>
    </Pressable>
  )
}

function When(props: { readonly text: string; readonly label: string | undefined }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, marginTop: 14 }}>
      <Icon name="clock" size={16} color={color.t3} style={{ marginTop: 1.5 }} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 14.5, lineHeight: 20, color: color.t2 }}>{props.text}</Text>
        {props.label ? (
          <Text style={{ fontSize: 13, lineHeight: 18, marginTop: 2, color: color.t3, fontVariant: ["tabular-nums"] }}>
            {props.label}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

/** A link with the agent's reason for it; it opens as the project's app links do, full screen in Dream. */
function Link(props: {
  readonly projectId: ProjectState["project"]["id"]
  readonly block: Extract<NoteBlockView, { _tag: "Link" }>
}) {
  const links = Option.getOrElse(AsyncResult.value(useAtomValue(linksAtom)), (): ReadonlyArray<AppLink> => [])
  const openLink = useOpenLink()
  const { block } = props
  const own = links.filter((l) => l.removedAt === undefined && linkHost(l.url) === block.host)
  const app = own.find((l) => l.projectId === props.projectId) ?? own[0]
  const open = () =>
    app && app.url === block.url
      ? openLink(app)
      : void WebBrowser.openBrowserAsync(block.url, {
          presentationStyle: WebBrowser.WebBrowserPresentationStyle.FULL_SCREEN,
          controlsColor: color.t1,
          toolbarColor: color.bg,
          dismissButtonStyle: "done"
        })
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${block.title}, ${block.host}`}
      accessibilityHint={block.reason}
      onPress={open}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        marginTop: 16,
        paddingVertical: 11,
        paddingLeft: 11,
        paddingRight: 12,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: color.line,
        backgroundColor: pressed ? color.s3 : color.s2
      })}
    >
      {app ? (
        <LinkTile look={app} size={40} />
      ) : (
        <View
          style={{
            width: 40,
            height: 40,
            borderRadius: 11,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: color.s3
          }}
        >
          <Icon name="globe" size={19} color={color.t2} />
        </View>
      )}
      <View style={{ flex: 1 }}>
        <Text
          numberOfLines={1}
          style={{ fontSize: 15, lineHeight: 20, fontWeight: "600", letterSpacing: -0.15, color: color.t1 }}
        >
          {block.title}
        </Text>
        <Text style={{ fontSize: 13.5, lineHeight: 19, marginTop: 1, color: color.t2 }}>{block.reason}</Text>
        <Text numberOfLines={1} style={{ fontSize: 12.5, lineHeight: 17, marginTop: 3, color: color.t3 }}>
          {block.host}
        </Text>
      </View>
      <Icon name="arrowOut" size={13} color={color.t3} weight="semibold" />
    </Pressable>
  )
}

/** One workstream: tapping it writes to it, or while it waits on them, opens what it asks. */
function WorkstreamLine(props: {
  readonly row: RowView
  readonly first: boolean
  readonly onScope: (id: WorkstreamId) => void
}) {
  const ref = useRef<HostInstance>(null)
  const open = useOpenMessage()
  const { row } = props
  const waiting = row.waiting
  const ink = waiting ? color.need : color.t1
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={`${row.title}${row.line ? `, ${row.line}` : ""}`}
      accessibilityHint={waiting ? "Opens what it needs from you" : "Writes to this workstream"}
      onPress={() =>
        waiting
          ? open({ projectId: waiting.projectId, messageId: waiting.id, message: waiting, from: ref })
          : props.onScope(row.id)
      }
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 12,
        paddingVertical: 11,
        borderTopWidth: props.first ? 0 : 1,
        borderColor: color.line,
        opacity: pressed ? 0.6 : 1
      })}
    >
      <View
        style={{
          width: 7,
          height: 7,
          borderRadius: 3.5,
          marginTop: 8,
          backgroundColor: ink,
          boxShadow: `0 0 0 3px ${waiting ? color.needBg : "rgba(255,255,255,0.09)"}`
        }}
      />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 15.5, lineHeight: 21, fontWeight: "600", letterSpacing: -0.25, color: ink }}>
          {row.title}
        </Text>
        {row.line ? (
          <Text numberOfLines={3} style={{ fontSize: 14, lineHeight: 20, marginTop: 2, color: color.t2 }}>
            {row.line}
          </Text>
        ) : null}
      </View>
      <Icon name="chev" size={13} color={waiting ? color.need : color.t3} weight="semibold" style={{ marginTop: 4 }} />
    </Pressable>
  )
}

function Workstreams(props: {
  readonly rows: Extract<NoteBlockView, { _tag: "Workstreams" }>["rows"]
  readonly onScope: (id: WorkstreamId) => void
}) {
  const { rows } = props
  return (
    <View style={{ marginTop: 8 }}>
      {rows.all.map((row, i) => (
        <WorkstreamLine key={row.id} row={row} first={i === 0} onScope={props.onScope} />
      ))}
      {rows.done ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingTop: 11,
            borderTopWidth: 1,
            borderColor: color.line
          }}
        >
          <View
            style={{
              width: 15,
              height: 15,
              marginLeft: -4,
              borderRadius: 7.5,
              backgroundColor: color.s3,
              alignItems: "center",
              justifyContent: "center"
            }}
          >
            <Icon name="check" size={8} color={color.t2} weight="bold" />
          </View>
          <Text numberOfLines={1} style={{ flex: 1, fontSize: 13.5, color: color.t3 }}>
            {rows.done.text}
          </Text>
          {rows.done.others > 0 ? (
            <Text style={{ fontSize: 13, color: color.t3 }}>{`+${rows.done.others}`}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

/** Dream's word on a pause, above the note: the agent can't update its note while it lasts. */
function Pause(props: { readonly text: string; readonly onUsage: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.text}
      accessibilityHint="Opens usage and your plans"
      onPress={props.onUsage}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 11,
        marginBottom: 16,
        paddingVertical: 11,
        paddingLeft: 13,
        paddingRight: 12,
        borderRadius: 14,
        backgroundColor: pressed ? color.s3 : color.s2
      })}
    >
      <View
        style={{
          width: 26,
          height: 26,
          borderRadius: 13,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1.5,
          borderColor: color.t3
        }}
      >
        <Icon name="pause" size={10} color={color.t2} />
      </View>
      <Text style={{ flex: 1, fontSize: 14.5, lineHeight: 20, color: color.t1 }}>{props.text}</Text>
      <Icon name="chev" size={13} color={color.t3} weight="semibold" />
    </Pressable>
  )
}

/** The whole note, opened over Chat. Tapping its line folds it. */
export function NoteOpen(props: {
  readonly state: ProjectState
  readonly note: Shown
  readonly onClose: () => void
  readonly onUsage: () => void
  readonly onScope: (id: WorkstreamId) => void
}) {
  const { note, state } = props
  const projectId = state.project.id
  return (
    <View>
      {note.pause ? <Pause text={note.pause.text} onUsage={props.onUsage} /> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: true }}
        accessibilityHint="Folds the note"
        onPress={props.onClose}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}
      >
        <Text
          maxFontSizeMultiplier={bigTextScale}
          style={{
            flex: 1,
            fontSize: 20,
            lineHeight: 26,
            fontWeight: "600",
            letterSpacing: -0.5,
            color: note.pause ? color.t2 : color.t1
          }}
        >
          {note.line}
        </Text>
        <View style={{ marginTop: 6 }}>
          <Chevron up size={14} />
        </View>
      </Pressable>
      {note.blocks.map((block, i) => {
        const key = `${block._tag}-${i}`
        switch (block._tag) {
          case "Prose":
            return <Prose key={key} text={block.text} />
          case "Plan":
            return <Plan key={key} steps={block.steps} paused={note.pause !== undefined} ask={note.ask} />
          case "Media":
            return <Media key={key} items={block.items} />
          case "Ask":
            return <Ask key={key} projectId={projectId} block={block} />
          case "When":
            return <When key={key} text={block.text} label={block.label} />
          case "Link":
            return <Link key={key} projectId={projectId} block={block} />
          case "Workstreams":
            return <Workstreams key={key} rows={block.rows} onScope={props.onScope} />
        }
      })}
      {note.skipped ? (
        <Text style={{ marginTop: 14, fontSize: 13.5, lineHeight: 19, color: color.t3 }}>
          Update Dream to see the rest of this note.
        </Text>
      ) : null}
      {note.written ? (
        <Text style={{ marginTop: 18, fontSize: 12.5, lineHeight: 17, color: color.t3 }}>{note.written}</Text>
      ) : null}
    </View>
  )
}
