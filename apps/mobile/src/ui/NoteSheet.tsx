/**
 * The agent's note opened over Chat, growing down from the project's header, whose subtitle is its line
 * (`noteView.ts`, `Note.tsx`); while the agent hasn't written one, the note made from what its card says.
 */
import type { WorkstreamId } from "@dream/domain"
import { useEffect, useState } from "react"
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native"
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { scheduleOnRN } from "react-native-worklets"
import type { ProjectState } from "../data/projectState.ts"
import { useNow } from "./hooks.ts"
import { NoteOpen } from "./Note.tsx"
import { type NoteView, noteOf } from "./noteView.ts"
import { color, needGlow } from "./theme.ts"

const easing = Easing.bezier(0.22, 0.8, 0.2, 1)

/**
 * The note grown into its whole self, over dimmed Chat and the header. Tapping its line, the grabber, the header or
 * Chat folds it back. What it holds is `NoteOpen`'s, so the contents can change without touching this.
 */
export function NoteSheet(props: {
  readonly state: ProjectState
  readonly open: boolean
  readonly onClose: () => void
  /** Where it grows from: the bottom of the header's row. */
  readonly top: number
  /** The subtitle's width (`subtitleRoom`), so it opens exactly when the header offers to. */
  readonly room: number
  /** From a pause in the note: the usage sheet, where a move to their other plan is offered. */
  readonly onUsage: () => void
  /** From a workstream's row in the note: write to it. */
  readonly onScope: (id: WorkstreamId) => void
}) {
  const now = useNow()
  const note = noteOf(props.state, now, undefined, props.room)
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
  const to = useSharedValue(target)
  useEffect(() => {
    to.value = target
  }, [target, to])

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
    height: to.value === 0 ? 0 : interpolate(progress.value, [0, 1], [0, to.value]),
    // It fades in as it leaves the header and out as it folds back, so no sliver of its border stays behind.
    opacity: to.value === 0 ? 0 : interpolate(progress.value, [0, 0.12], [0, 1], "clamp")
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
          {
            borderRadius: 24,
            borderWidth: 1,
            borderColor: note.ask ? color.needLine : color.line2,
            ...(note.ask ? { experimental_backgroundImage: needGlow } : {}),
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
