/**
 * The agent's note pinned under the project's header, over Chat (`noteView.ts`, `Note.tsx`); while the agent hasn't
 * written one, the note made from what its card says.
 *
 * It folds to a single line while they read back through Chat or type, and opens over Chat (`RoadmapSheet`).
 */
import type { WorkstreamId } from "@dream/domain"
import { type ReactNode, useEffect, useState } from "react"
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native"
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { scheduleOnRN } from "react-native-worklets"
import type { ProjectState } from "../data/projectState.ts"
import { useNow } from "./hooks.ts"
import { foldedText, NoteFolded, NoteLine, NoteOpen } from "./Note.tsx"
import { type NoteView, noteOf } from "./noteView.ts"
import { color, gutter, needGlow } from "./theme.ts"

const easing = Easing.bezier(0.22, 0.8, 0.2, 1)

/** The folded note's height: one line. */
const lineHeight = 46

const cardFrame = (need: boolean) => ({
  borderRadius: 24,
  borderWidth: 1,
  borderColor: need ? color.needLine : color.line2,
  backgroundColor: color.s1,
  ...(need ? { experimental_backgroundImage: needGlow } : {})
})

// ---------------------------------------------------------------------------
// The note above Chat
// ---------------------------------------------------------------------------

/** Where the note folds and unfolds. */
function PinFrame(props: {
  readonly compact: boolean
  readonly look: "card" | "need" | "quiet"
  readonly label?: string | undefined
  /** Opens the note; absent when the note is only its line, which then isn't a button. */
  readonly onPress: (() => void) | undefined
  readonly onHeight: (height: number) => void
  /** What it shows unfolded. */
  readonly full: ReactNode
  /** What it shows folded; without one, it doesn't fold (a quiet note is already a line). */
  readonly line: ReactNode | undefined
}) {
  const folds = props.line !== undefined
  const fold = useSharedValue(props.compact && folds ? 1 : 0)
  const full = useSharedValue(0)
  useEffect(() => {
    fold.value = withTiming(props.compact && folds ? 1 : 0, { duration: 280, easing })
  }, [props.compact, folds, fold])
  const frame = useAnimatedStyle(() =>
    full.value === 0
      ? {}
      : { height: interpolate(fold.value, [0, 1], [full.value, Math.min(full.value, lineHeight + 2)]) }
  )
  const fullStyle = useAnimatedStyle(() => ({ opacity: interpolate(fold.value, [0, 0.5], [1, 0], "clamp") }))
  const lineStyle = useAnimatedStyle(() => ({ opacity: interpolate(fold.value, [0.4, 1], [0, 1], "clamp") }))
  const quiet = props.look === "quiet"
  return (
    <Pressable
      accessibilityRole={props.onPress ? "button" : "text"}
      accessibilityLabel={props.label}
      {...(props.onPress
        ? { accessibilityState: { expanded: false }, accessibilityHint: "Opens the note", onPress: props.onPress }
        : { disabled: true })}
    >
      {({ pressed }) => (
        <Animated.View
          style={[
            quiet ? { borderRadius: 14 } : cardFrame(props.look === "need"),
            { overflow: "hidden", opacity: pressed ? (quiet ? 0.6 : 0.85) : 1 },
            frame
          ]}
        >
          <Animated.View
            style={fullStyle}
            pointerEvents={props.compact && folds ? "none" : "auto"}
            onLayout={(e) => {
              const height = Math.round(e.nativeEvent.layout.height) + (quiet ? 0 : 2)
              full.value = height
              props.onHeight(height)
            }}
          >
            {props.full}
          </Animated.View>
          {folds ? (
            <Animated.View
              pointerEvents="none"
              style={[{ position: "absolute", left: 0, right: 0, top: 0 }, lineStyle]}
            >
              {props.line}
            </Animated.View>
          ) : null}
        </Animated.View>
      )}
    </Pressable>
  )
}

export function StatusCardPin(props: {
  readonly state: ProjectState
  /** Folded to one line: they're reading back through Chat, or typing. */
  readonly compact: boolean
  readonly onRoadmap: () => void
  /** The unfolded note's height, which Chat keeps clear above its first message. */
  readonly onHeight: (height: number) => void
}) {
  const now = useNow()
  return <NotePin {...props} note={noteOf(props.state, now)} />
}

/** Nothing pinned: only a hairline between the header and Chat. */
function Hairline(props: { readonly onHeight: (height: number) => void }) {
  const { onHeight } = props
  useEffect(() => onHeight(1), [onHeight])
  return <View style={{ height: 1, marginHorizontal: -gutter, backgroundColor: color.line }} />
}

/** The note, or a hairline when it pins nothing. */
function NotePin(props: {
  readonly state: ProjectState
  readonly note: NoteView
  readonly compact: boolean
  readonly onRoadmap: () => void
  readonly onHeight: (height: number) => void
}) {
  const { note, onHeight } = props
  if (note._tag === "None") return <Hairline onHeight={props.onHeight} />
  const pin = (
    <PinFrame
      compact={props.compact}
      look={note.quiet ? "quiet" : note.ask ? "need" : "card"}
      label={foldedText(note)}
      onPress={note.opens ? props.onRoadmap : undefined}
      onHeight={note.quiet ? (height) => onHeight(height + 1) : onHeight}
      full={<NoteLine note={note} />}
      line={note.quiet ? undefined : <NoteFolded note={note} working={props.state.working} height={lineHeight} />}
    />
  )
  if (!note.quiet) return pin
  // A quiet line has no surface of its own, so a hairline closes it off from Chat, as when nothing is pinned.
  return (
    <>
      {pin}
      <View style={{ height: 1, marginHorizontal: -gutter, backgroundColor: color.line }} />
    </>
  )
}

// ---------------------------------------------------------------------------
// The note, opened over Chat
// ---------------------------------------------------------------------------

/**
 * The note grown into its whole self, over dimmed Chat. Tapping its line, the grabber or Chat folds it back. What it
 * holds is `NoteOpen`'s, so the contents can change without touching this.
 */
export function RoadmapSheet(props: {
  readonly state: ProjectState
  readonly open: boolean
  readonly onClose: () => void
  /** Where the note sits, and how tall it is, so it grows out of it and folds back into it. */
  readonly top: number
  readonly from: number
  /** From a pause in the note: the usage sheet, where a move to their other plan is offered. */
  readonly onUsage: () => void
  /** From a workstream's row in the note: write to it. */
  readonly onScope: (id: WorkstreamId) => void
}) {
  const now = useNow()
  const note = noteOf(props.state, now)
  // A note that pins nothing, or is only its line, has nothing to open.
  if (note._tag === "None" || !note.opens) return null
  return <Sheet {...props} note={note} />
}

function Sheet(props: {
  readonly state: ProjectState
  readonly note: Extract<NoteView, { _tag: "Note" }>
  readonly open: boolean
  readonly onClose: () => void
  readonly top: number
  readonly from: number
  readonly onUsage: () => void
  readonly onScope: (id: WorkstreamId) => void
}) {
  const { note } = props
  const closeLabel = "Close the note"
  const { height: H } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const [mounted, setMounted] = useState(props.open)
  const [content, setContent] = useState(0)
  const progress = useSharedValue(0)
  const max = H - props.top - Math.max(insets.bottom, 12) - 8
  const grabber = 30
  const target = content > 0 ? Math.min(content + grabber, max) : 0
  const from = useSharedValue(props.from)
  const to = useSharedValue(target)
  useEffect(() => {
    from.value = props.from
    to.value = target
  }, [props.from, target, from, to])

  useEffect(() => {
    if (props.open) setMounted(true)
    else if (mounted)
      progress.value = withTiming(0, { duration: 260, easing }, (finished) => {
        if (finished) scheduleOnRN(setMounted, false)
      })
  }, [props.open, mounted, progress])
  const ready = target > 0
  useEffect(() => {
    if (mounted && props.open && ready) progress.value = withTiming(1, { duration: 420, easing })
  }, [mounted, props.open, ready, progress])

  const scrim = useAnimatedStyle(() => ({ opacity: progress.value }))
  const card = useAnimatedStyle(() => ({
    height: to.value === 0 ? from.value : interpolate(progress.value, [0, 1], [from.value, to.value]),
    opacity: to.value === 0 ? 0 : 1
  }))
  const inside = useAnimatedStyle(() => ({ opacity: interpolate(progress.value, [0.15, 0.7], [0, 1], "clamp") }))

  if (!mounted) return null
  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} pointerEvents="box-none">
      <Animated.View style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }, scrim]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={closeLabel}
          onPress={props.onClose}
          style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.62)" }}
        />
      </Animated.View>
      <Animated.View
        accessibilityViewIsModal
        style={[
          cardFrame(false),
          note.ask ? { borderColor: color.needLine, experimental_backgroundImage: needGlow } : null,
          {
            position: "absolute",
            top: props.top,
            left: 20,
            right: 20,
            overflow: "hidden",
            backgroundColor: color.sheet,
            boxShadow: "0 30px 60px rgba(0,0,0,0.6)"
          },
          card
        ]}
      >
        <Animated.View style={[{ flex: 1 }, inside]}>
          <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
            <View
              onLayout={(e) => setContent(Math.ceil(e.nativeEvent.layout.height))}
              style={{ paddingHorizontal: 18, paddingTop: 18, paddingBottom: 4 }}
            >
              <NoteOpen
                state={props.state}
                note={note}
                onClose={props.onClose}
                onUsage={props.onUsage}
                onScope={props.onScope}
              />
            </View>
          </ScrollView>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={closeLabel}
            onPress={props.onClose}
            style={{ height: grabber, alignItems: "center", justifyContent: "center" }}
          >
            <View style={{ width: 36, height: 5, borderRadius: 2.5, backgroundColor: color.line2 }} />
          </Pressable>
        </Animated.View>
      </Animated.View>
    </View>
  )
}
