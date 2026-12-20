/** What a project's screen shows while its live connection isn't there yet. */
import { Pressable, Text } from "react-native"
import Animated, { FadeIn } from "react-native-reanimated"
import type { Connection } from "../data/ProjectStates.ts"
import { Dot } from "./kit.tsx"
import { color } from "./theme.ts"

/**
 * Nothing while the snapshot is on its way; a line once it's slow or not getting through. Over the composer while
 * the screen shows what it showed last, and alone in the middle of a project opened for the first time.
 */
export function WaitingLine(props: { readonly connection: Connection; readonly onRetry: () => void }) {
  if (props.connection !== "slow" && props.connection !== "failing") return null
  const failing = props.connection === "failing"
  return (
    <Animated.View entering={FadeIn.duration(240)} style={{ alignItems: "center", marginBottom: 8 }}>
      <Pressable
        accessibilityRole={failing ? "button" : undefined}
        accessibilityHint={failing ? "Tries to reach Dream again" : undefined}
        disabled={!failing}
        onPress={props.onRetry}
        hitSlop={8}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, opacity: pressed ? 0.5 : 1 })}
      >
        {failing ? null : <Dot kind="soft" />}
        <Text style={{ fontSize: 13, color: color.t3 }}>
          {failing ? "Can’t reach Dream. Trying again." : "Catching up"}
        </Text>
      </Pressable>
    </Animated.View>
  )
}
