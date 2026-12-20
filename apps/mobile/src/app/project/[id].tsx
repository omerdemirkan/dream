/**
 * A project: Chat (only what Dream chose to send) under a header with the project's name, one line under it (the
 * agent's, `subtitle.ts`), and at the right the settings button, which opens the project's settings sheet
 * (`ProjectSettings.tsx`). Tapping the name renames the project.
 *
 * `?focus=<messageId>` opens that question or access request expanded (deep links and notifications use it).
 * `?sheet=settings` (or `usage`) opens the settings sheet, as the settings button does (`?sheet=limits`,
 * `?sheet=agent` and `?sheet=plans` at one of its pages, `?sheet=plan` at its Plan page asking to move the project to
 * their other plan), and `?sheet=notifications` the Notifications sheet, as the bell does (shown once one of its apps has asked
 * to notify them). `?options=<messageId>&option=<n>` opens a question's option previews full screen at option n.
 * `?thread=<messageId>` opens that message's thread (`&compose=1` gives its composer the keyboard), and
 * `?hold=<messageId>` holds that message, bringing up its menu.
 */
import { MessageId, type Project as ProjectRecord, ProjectId, type ProjectSummary } from "@dream/domain"
import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { DateTime, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router"
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react"
import { Keyboard, Pressable, Text, View } from "react-native"
import { KeyboardStickyView } from "react-native-keyboard-controller"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { headerLine, presenceOf, type StateLine } from "../../data/presence.ts"
import type { ProjectState } from "../../data/projectState.ts"
import { draftKey } from "../../data/Replies.ts"
import { useViewingProject } from "../../platform/viewing.ts"
import {
  clearDraftFn,
  draftAtom,
  projectConnectionAtom,
  projectsAtom,
  reconnectProjectsFn,
  sendMessageFn
} from "../../state/atoms.ts"
import {
  appNotificationsSheetAtom,
  declineAtom,
  heldAtom,
  holdRequestAtom,
  landingAtom,
  threadOpenAtom
} from "../../state/ui.ts"
import { useAction } from "../../ui/actions.ts"
import { AppNotificationsSheet, useOpenAppNotifications } from "../../ui/AppNotifications.tsx"
import { needsThem } from "../../ui/asks.ts"
import { ChatTab } from "../../ui/Chat.tsx"
import { samplesFor } from "../../ui/attachmentSamples.ts"
import { useStagedAttachments } from "../../ui/Attachments.tsx"
import { ChatComposer } from "../../ui/Composer.tsx"
import { HoldMenu } from "../../ui/HoldMenu.tsx"
import { ThreadView } from "../../ui/Thread.tsx"
import { LayerBoundary } from "../../ui/ErrorBoundary.tsx"
import { useKeyboardShown, useOpenMessage, usePlanMissing, useProject, useRequestId } from "../../ui/hooks.ts"
import { useOpenOptions } from "../../ui/Options.tsx"
import { ProjectSettingsSheet, type SettingsStart } from "../../ui/ProjectSettings.tsx"
import { hideKeyboard, IconButton } from "../../ui/kit.tsx"
import { StateLineText, useTickingNow } from "../../ui/Presence.tsx"
import { useProjectActions } from "../../ui/ProjectMenu.tsx"
import { type Subtitle, subtitleOf, subtitleSize } from "../../ui/subtitle.ts"
import { useUsageAttention } from "../../ui/Usage.tsx"
import { WaitingCard, WaitingLine } from "../../ui/Waiting.tsx"
import { labelOf, labelsOf } from "../../ui/workstreamLabels.ts"
import { bigTextScale, color, gutter } from "../../ui/theme.ts"

const decodeProjectId = Schema.decodeUnknownOption(ProjectId)
const decodeMessageId = Schema.decodeUnknownOption(MessageId)

/** The back button, title and settings row. */
const header = 48
/** Under the header's row, before the fade. */
const edge = 6
/** Between the header and the waiting card, before the snapshot. */
const gap = 8
/**
 * `?sheet=` values that open the project's settings sheet, and where. `usage` and `adjust` (names it had) open its
 * index; `costs`, a page that moved to Settings' Dream usage, opens the index too.
 */
const settingsStarts: Readonly<Record<string, SettingsStart>> = {
  settings: "index",
  usage: "index",
  adjust: "index",
  costs: "index",
  limits: "limits",
  agent: "agent",
  plans: "plan",
  plan: "move"
}

export default function ProjectScreen() {
  const params = useLocalSearchParams<{
    id: string
    focus?: string
    land?: string
    decline?: string
    sheet?: string
    options?: string
    option?: string
    thread?: string
    compose?: string
    hold?: string
    /** Fixtures: `sample` stages sample attachments in the composer. */
    attach?: string
  }>()
  const projectId = Option.getOrUndefined(decodeProjectId(params.id))
  if (!projectId) return null
  return (
    <Project
      projectId={projectId}
      focus={params.focus}
      land={params.land}
      decline={params.decline}
      sheet={params.sheet}
      options={params.options}
      option={params.option}
      thread={params.thread}
      compose={params.compose}
      hold={params.hold}
      attach={params.attach}
    />
  )
}

function Project(props: {
  readonly projectId: ProjectId
  readonly focus: string | undefined
  readonly land: string | undefined
  readonly decline: string | undefined
  readonly sheet: string | undefined
  readonly options: string | undefined
  readonly option: string | undefined
  readonly thread: string | undefined
  readonly compose: string | undefined
  readonly hold: string | undefined
  readonly attach: string | undefined
}) {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const open = useOpenMessage()
  // While this screen is in front, its own notifications stay quiet: what they'd say arrives here anyway.
  useViewingProject(props.projectId)
  // What it showed last this session, at once, until the live connection's snapshot replaces it.
  const state = useProject(props.projectId)
  const connection = Option.getOrElse(
    AsyncResult.value(useAtomValue(projectConnectionAtom(props.projectId))),
    () => "connecting" as const
  )
  const retry = useAtomSet(reconnectProjectsFn)
  const summaries = Option.getOrUndefined(AsyncResult.value(useAtomValue(projectsAtom)))
  const project = state?.project ?? summaries?.find((s) => s.project.id === props.projectId)?.project
  const send = useAction(sendMessageFn)
  const attachments = useStagedAttachments(samplesFor(props.attach))
  const requestId = useRequestId()
  // A reply typed into a notification that didn't send waits here, with the request id it was sent with.
  const chat = { _tag: "Chat", projectId: props.projectId } as const
  const draft = Option.getOrUndefined(Option.flatten(AsyncResult.value(useAtomValue(draftAtom(draftKey(chat))))))
  const clearDraft = useAtomSet(clearDraftFn)
  useEffect(() => {
    if (draft?.requestId) requestId.adopt(draft.text, draft.requestId)
  }, [draft])
  const setLanding = useAtomSet(landingAtom)

  useEffect(() => {
    const messageId = Option.getOrUndefined(decodeMessageId(props.focus))
    if (!messageId) return
    open({ projectId: props.projectId, messageId })
    router.setParams({ focus: undefined })
  }, [props.focus, props.projectId, open, router])

  // `?land=<messageId>`: scroll Chat to it and highlight it, as after Back from the expanded view.
  useEffect(() => {
    const messageId = Option.getOrUndefined(decodeMessageId(props.land))
    if (!messageId) return
    setLanding(Option.some({ projectId: props.projectId, messageId, highlight: true, at: Date.now() }))
    router.setParams({ land: undefined })
  }, [props.land, props.projectId, router, setLanding])

  // `?decline=<messageId>`: the "Why not?" sheet for that access request, once the project has it.
  const setDecline = useAtomSet(declineAtom)
  useEffect(() => {
    const messageId = Option.getOrUndefined(decodeMessageId(props.decline))
    const message = messageId ? state?.messages.find((m) => m.id === messageId) : undefined
    if (message?._tag !== "Access") return
    setDecline(Option.some(message))
    router.setParams({ decline: undefined })
  }, [props.decline, state, router, setDecline])

  // `?options=<messageId>&option=<n>`: that question's option previews full screen, at option n (from 0).
  const openOptions = useOpenOptions()
  useEffect(() => {
    const messageId = Option.getOrUndefined(decodeMessageId(props.options))
    const message = messageId ? state?.messages.find((m) => m.id === messageId) : undefined
    if (message?._tag !== "Question") return
    openOptions(message, Number(props.option ?? 0) || 0)
    router.setParams({ options: undefined, option: undefined })
  }, [props.options, props.option, state, router, openOptions])

  // A message's thread, over Chat: from its folded line, Reply, a swipe, a notification about a reply, `?thread=`.
  const threadOpen = Option.getOrUndefined(useAtomValue(threadOpenAtom))
  const setThread = useAtomSet(threadOpenAtom)
  const thread = threadOpen?.projectId === props.projectId ? threadOpen : undefined
  useEffect(() => {
    const messageId = Option.getOrUndefined(decodeMessageId(props.thread))
    if (!messageId) return
    setThread(Option.some({ projectId: props.projectId, messageId, compose: props.compose === "1", at: Date.now() }))
    router.setParams({ thread: undefined, compose: undefined })
  }, [props.thread, props.compose, props.projectId, router, setThread])
  const setHoldRequest = useAtomSet(holdRequestAtom)
  useEffect(() => {
    const messageId = Option.getOrUndefined(decodeMessageId(props.hold))
    if (!messageId) return
    setHoldRequest(Option.some(messageId))
    router.setParams({ hold: undefined })
  }, [props.hold, router, setHoldRequest])
  // Leaving the project closes its thread and any held message.
  const setHeld = useAtomSet(heldAtom)
  useFocusEffect(
    useCallback(
      () => () => {
        setHeld(Option.none())
        setThread((open) => (Option.isSome(open) && open.value.projectId === props.projectId ? Option.none() : open))
      },
      [setHeld, setThread, props.projectId]
    )
  )

  const [settings, setSettings] = useState(false)
  const [settingsStart, setSettingsStart] = useState<SettingsStart>("index")
  const openNotifications = useOpenAppNotifications()
  useEffect(() => {
    const start = settingsStarts[props.sheet ?? ""]
    if (start) {
      setSettingsStart(start)
      setSettings(true)
    } else if (props.sheet === "notifications") openNotifications(props.projectId)
    else return
    router.setParams({ sheet: undefined })
  }, [props.sheet, props.projectId, router, openNotifications])
  // The bell, once one of its apps has asked to notify them.
  const notifies = state?.messages.some((m) => m._tag === "Access" && m.request._tag === "Notifications") === true
  // A modal sheet shows over whatever is in front, so it closes when this screen stops being it (a link or a
  // notification opening another screen).
  const setNotificationsSheet = useAtomSet(appNotificationsSheetAtom)
  useFocusEffect(
    useCallback(
      () => () => {
        setSettings(false)
        // Only this project's: the screen a link opens over this one may have just opened its own.
        setNotificationsSheet((shown) => (Option.contains(shown, props.projectId) ? Option.none() : shown))
      },
      [setNotificationsSheet, props.projectId]
    )
  )

  const typing = useKeyboardShown()
  const summary = summaries?.find((s) => s.project.id === props.projectId)
  const pausedBy = pausedByLimit(state, summary)
  // Amber on the settings button near the week's end, or while a limit they set holds the project.
  const attention = useUsageAttention(props.projectId, pausedBy)

  const top = insets.top + 4
  // The header has no border; messages scrolling up fade out under it, so a line never sits flush against it.
  // Chat starts just below the fade, so its first message isn't dimmed at rest.
  const fade = 28
  const headerBottom = top + header + edge
  // The composer sits this far above the home indicator, and 10 pt above the keyboard, riding it as it moves.
  const composerBottom = Math.max(insets.bottom, 12) + 2
  const keyboardOffset = composerBottom - 10

  const status = state?.status
  const labels = useMemo(() => (status ? labelsOf(status) : undefined), [status])

  return (
    <View style={{ flex: 1, backgroundColor: color.bg }}>
      {state ? (
        <View style={{ flex: 1 }}>
          <ChatTab
            state={state}
            topInset={headerBottom + fade}
            bottomInset={24}
            keyboardOffset={keyboardOffset}
            labels={labels}
          />
          <KeyboardStickyView
            offset={{ opened: keyboardOffset }}
            style={{ paddingHorizontal: 16, paddingBottom: composerBottom, paddingTop: 10 }}
          >
            <WaitingLine connection={connection} onRetry={() => retry()} />
            <ChatComposer
              busy={send.busy}
              draft={draft?.text}
              attachments={attachments}
              onSend={(text, sent, attached) =>
                send.run(
                  {
                    projectId: props.projectId,
                    text,
                    // The same text with other attachments is another message.
                    requestId: requestId.for(attached.length === 0 ? text : `${text}\n${attached.join(",")}`),
                    ...(attached.length === 0 ? {} : { attachments: attached })
                  },
                  {
                    onSuccess: () => {
                      requestId.done()
                      if (draft) clearDraft(chat)
                      sent()
                    }
                  }
                )
              }
            />
          </KeyboardStickyView>
        </View>
      ) : null}
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          paddingTop: top,
          paddingHorizontal: gutter,
          backgroundColor: color.bg
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, height: 48, marginLeft: -2 }}>
          <IconButton
            icon="back"
            size={38}
            label="Back"
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
          />
          <Identity project={project} state={state} summary={summary} />
          {typing ? (
            // While they type, the keyboard's way down takes the place of the bell and the settings button.
            <IconButton
              icon="keyboardDown"
              size={38}
              label="Hide the keyboard"
              onPressIn={hideKeyboard}
              onPress={hideKeyboard}
            />
          ) : (
            <>
              {notifies ? (
                <IconButton
                  icon="bell"
                  size={38}
                  label="Notifications"
                  onPress={() => {
                    Keyboard.dismiss()
                    openNotifications(props.projectId)
                  }}
                />
              ) : null}
              {project ? (
                <IconButton
                  icon="gear"
                  size={38}
                  tone={attention ? "attention" : "plain"}
                  label="Settings"
                  accessibilityHint={attention ? "Usage needs a look" : undefined}
                  onPress={() => {
                    Keyboard.dismiss()
                    setSettings(true)
                  }}
                />
              ) : null}
            </>
          )}
        </View>
        <View style={{ height: edge }} />
        {state ? null : (
          <View style={{ marginTop: gap }}>
            <WaitingCard connection={connection} title={project?.title} onRetry={() => retry()} />
          </View>
        )}
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: -fade,
            height: fade,
            experimental_backgroundImage: `linear-gradient(${color.bg} 12%, rgba(10,10,12,0))`
          }}
        />
      </View>
      <ProjectSettingsSheet
        projectId={props.projectId}
        title={project?.title ?? ""}
        project={project}
        open={settings}
        start={settingsStart}
        onClose={() => {
          setSettings(false)
          setSettingsStart("index")
        }}
      />
      <AppNotificationsSheet projectId={props.projectId} title={project?.title ?? ""} />
      {state && thread ? (
        <LayerBoundary closes={threadOpenAtom}>
          <ThreadView
            key={thread.messageId}
            state={state}
            open={thread}
            label={labelOf(state.messages, thread.messageId, labels)}
            onClose={() => setThread(Option.none())}
          />
        </LayerBoundary>
      ) : null}
      <HoldMenu projectId={props.projectId} />
    </View>
  )
}

/** The limit they set that holds the project now, from the live state, else Home's row. */
const pausedByLimit = (state: ProjectState | undefined, summary: ProjectSummary | undefined) => {
  const until = state ? state.status.pausedUntil : summary?.pausedUntil
  if (until === undefined || !DateTime.isGreaterThan(until, DateTime.nowUnsafe())) return undefined
  return state ? state.status.pausedBy : summary?.pausedBy
}

/**
 * The title and one line under it (`subtitleOf`): the agent's, else Dream's state line (`headerLine`), from the live
 * state, else Home's row until the snapshot arrives. Its own component, so the elapsed time ticking each second
 * redraws only this. Tapping it renames the project, as Home's hold menu does.
 */
function Identity(props: {
  readonly project: ProjectRecord | undefined
  readonly state: ProjectState | undefined
  readonly summary: ProjectSummary | undefined
}) {
  const { project, state, summary } = props
  const activity = state ? state.activity : summary?.activity
  const now = useTickingNow(activity?.state === "working" || state?.working === true)
  const missing = usePlanMissing(project?.harness)
  const presence = presenceOf({
    activity,
    working: state?.working ?? false,
    pausedUntil: state ? state.status.pausedUntil : summary?.pausedUntil,
    planMissing: missing,
    pausedBy: state ? state.status.pausedBy : summary?.pausedBy,
    now
  })
  const line = project
    ? headerLine(presence, {
        now,
        harness: project.harness,
        openAsks: state ? state.messages.filter(needsThem).length : (summary?.openAsks ?? 0),
        messages: state?.messages ?? []
      })
    : undefined
  const subtitle = project ? subtitleOf({ presence, project: state, state: line, now }) : undefined
  const size = titleSize(project?.title)
  const title = (
    <Text
      numberOfLines={1}
      // A long name is set a size smaller before it's cut, so more of it shows beside the buttons at the right.
      // (iOS's adjustsFontSizeToFit shrank it well past its minimum scale, below the state line, in the Simulator.)
      style={{
        fontSize: size,
        fontWeight: "700",
        letterSpacing: size === 20 ? -0.7 : -0.5,
        lineHeight: 22,
        color: color.t1
      }}
    >
      {project?.title ?? ""}
    </Text>
  )
  const under = subtitle ? (
    <SubtitleText subtitle={subtitle} />
  ) : project?.kind ? (
    <Text style={{ fontSize: subtitleSize, color: color.t3, marginTop: 1 }}>{project.kind}</Text>
  ) : null
  if (!project)
    return (
      <View style={{ flex: 1 }}>
        {title}
        {under}
      </View>
    )
  return (
    <RenameButton project={project} label={subtitle ? `${project.title}, ${spoken(subtitle)}` : project.title}>
      {title}
      {under}
    </RenameButton>
  )
}

function RenameButton(props: {
  readonly project: ProjectRecord
  readonly label: string
  readonly children: ReactNode
}) {
  const { rename } = useProjectActions(props.project)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint="Renames the project"
      onPress={rename}
      style={({ pressed }) => ({ flex: 1, opacity: pressed ? 0.6 : 1 })}
    >
      {props.children}
    </Pressable>
  )
}

/** The subtitle as VoiceOver reads it. */
const spoken = (subtitle: Subtitle) => (subtitle._tag === "Line" ? subtitle.text : spokenLine(subtitle.line))

const spokenLine = (line: StateLine) => `${line.lead}${line.rest ? `, ${line.rest}` : ""}`

/** The line under the name, cut to one line. */
function SubtitleText(props: { readonly subtitle: Subtitle }) {
  const { subtitle } = props
  if (subtitle._tag === "State")
    return <StateLineText line={subtitle.line} style={{ fontSize: subtitleSize, marginTop: 1 }} />
  return (
    <Text
      numberOfLines={1}
      maxFontSizeMultiplier={bigTextScale}
      style={{ fontSize: subtitleSize, marginTop: 1, color: subtitle.need ? color.need : color.t2 }}
    >
      {subtitle.text}
    </Text>
  )
}

/** The header title's size: 20 pt, or 17 pt for a name longer than about what fits at 20 beside the buttons. */
const titleSize = (title: string | undefined) => ([...(title ?? "")].length > 24 ? 17 : 20)
