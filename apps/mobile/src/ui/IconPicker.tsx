/**
 * What the icon sheets share: the sheet's chrome and heading, and picking a glyph (an SF Symbol from a set, or one
 * emoji typed in). App links put the glyph on a colour (`LinkSheets`); a project's tile has none (`ProjectIconSheet`).
 */
import { isSingleEmoji, type LinkIcon } from "@dream/domain"
import { type ReactNode, useState } from "react"
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import { KeyboardAvoidingView } from "react-native-keyboard-controller"
import Animated, { Easing, SlideInDown } from "react-native-reanimated"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { color, gutter } from "./theme.ts"

/** Symbols to choose from; the current one comes first when it isn't one of them. */
export const symbols = [
  "house",
  "dumbbell",
  "sun.horizon",
  "calendar",
  "cart",
  "fork.knife",
  "book",
  "music.note",
  "chart.bar",
  "heart",
  "leaf",
  "tram",
  "airplane",
  "gamecontroller",
  "list.bullet"
] as const

export function Sheet(props: {
  readonly visible: boolean
  readonly onClose: () => void
  readonly children: ReactNode
}) {
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={props.visible} transparent animationType="fade" onRequestClose={props.onClose} statusBarTranslucent>
      <View style={{ flex: 1 }}>
        <Pressable
          accessibilityLabel="Close"
          onPress={props.onClose}
          style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(0,0,0,0.58)" }]}
        />
        <KeyboardAvoidingView
          behavior="padding"
          style={{ flex: 1, justifyContent: "flex-end" }}
          pointerEvents="box-none"
        >
          <Animated.View
            entering={SlideInDown.duration(340).easing(Easing.bezier(0.2, 0.8, 0.2, 1))}
            style={{
              backgroundColor: color.sheet,
              borderTopLeftRadius: 34,
              borderTopRightRadius: 34,
              borderCurve: "continuous",
              borderWidth: 1,
              borderBottomWidth: 0,
              borderColor: color.line,
              paddingHorizontal: gutter,
              paddingTop: 10,
              paddingBottom: Math.max(insets.bottom, 16) + 8,
              maxHeight: "90%"
            }}
          >
            <View
              style={{
                alignSelf: "center",
                width: 38,
                height: 5,
                borderRadius: 3,
                backgroundColor: "rgba(255,255,255,0.22)",
                marginBottom: 18
              }}
            />
            {props.children}
          </Animated.View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  )
}

export function Heading(props: { readonly title: string; readonly sub?: string | undefined }) {
  return (
    <View style={{ marginBottom: 18 }}>
      <Text style={{ fontSize: 24, fontWeight: "600", letterSpacing: -0.6, color: color.t1 }}>{props.title}</Text>
      {props.sub ? (
        <Text style={{ fontSize: 15, lineHeight: 21, color: color.t2, marginTop: 6 }}>{props.sub}</Text>
      ) : null}
    </View>
  )
}

/**
 * A glyph: none (`undefined`: a link's first letter, a project's default), a symbol from the set, or an emoji typed
 * into the last box. `tile` draws each choice; `blank` names the first for VoiceOver.
 */
export function GlyphPicker(props: {
  readonly icon: LinkIcon | undefined
  readonly blank: string
  readonly tile: (icon: LinkIcon | undefined) => ReactNode
  readonly onPick: (icon: LinkIcon | undefined) => void
}) {
  const current = props.icon
  const [emoji, setEmoji] = useState(current?._tag === "Emoji" ? current.emoji : "")
  const own = current?._tag === "Symbol" && !symbols.some((s) => s === current.name) ? [current.name] : []
  const choices: ReadonlyArray<LinkIcon | undefined> = [
    undefined,
    ...[...own, ...symbols].map((name): LinkIcon => ({ _tag: "Symbol", name }))
  ]
  const chosen = (icon: LinkIcon | undefined) =>
    icon === undefined
      ? current === undefined
      : icon._tag === "Symbol" && current?._tag === "Symbol" && current.name === icon.name
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 12 }}>
      {choices.map((icon, i) => (
        <Pressable
          key={icon?._tag === "Symbol" ? icon.name : `blank-${i}`}
          accessibilityRole="button"
          accessibilityLabel={icon?._tag === "Symbol" ? icon.name : props.blank}
          accessibilityState={{ selected: chosen(icon) }}
          onPress={() => props.onPick(icon)}
          style={{
            padding: 2,
            borderRadius: 14,
            borderWidth: 2,
            borderColor: chosen(icon) ? color.t1 : "transparent"
          }}
        >
          {props.tile(icon)}
        </Pressable>
      ))}
      <View
        style={{
          padding: 2,
          borderRadius: 14,
          borderWidth: 2,
          borderColor: current?._tag === "Emoji" ? color.t1 : "transparent"
        }}
      >
        <TextInput
          value={emoji}
          onChangeText={(text) => {
            const value = [...text.trim()].slice(-8).join("")
            setEmoji(value)
            if (isSingleEmoji(value)) props.onPick({ _tag: "Emoji", emoji: value })
          }}
          placeholder="☺︎"
          placeholderTextColor={color.t3}
          accessibilityLabel="An emoji"
          style={{
            width: 42,
            height: 42,
            borderRadius: 10,
            backgroundColor: color.s3,
            textAlign: "center",
            fontSize: 22,
            color: color.t1
          }}
        />
      </View>
    </View>
  )
}
