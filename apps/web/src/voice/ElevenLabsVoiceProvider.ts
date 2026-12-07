import { Conversation } from "@elevenlabs/client";
import {
  type ActionStatus,
  type AnnounceEvent,
  agentConfig,
  formatActionResult,
  type Urgency,
  type VehicleAction,
  type VoiceProvider,
  type VoiceSession,
  type VoiceState,
} from "@night-companion/shared";
import { SceneAnnouncements } from "./SceneAnnouncements";

const USER_PAUSE_MS = 550;
const REPLY_START_TIMEOUT_MS = 2500;

export class ElevenLabsVoiceProvider implements VoiceProvider {
  private conversation?: Conversation;
  private session?: VoiceSession;
  private state?: VoiceState;
  private muted = false;
  private pauseTimer?: ReturnType<typeof setTimeout>;
  private replyTimer?: ReturnType<typeof setTimeout>;
  private queue: {
    text: string;
    resolve: () => void;
    reject: (error: Error) => void;
  }[] = [];
  private injected = new Set<string>();
  private announcements = new SceneAnnouncements(
    (text) => this.dispatch(text),
    () => this.canDispatch(),
  );

  async connect(session: VoiceSession) {
    const { credentials, onEvent } = session;
    if (credentials.provider !== "elevenlabs")
      throw new Error("ElevenLabs credentials required.");
    if (this.session) throw new Error("A voice session is already running.");
    this.session = session;
    this.emitState("connecting");
    const current = () => this.session === session;
    const callIds = new Map<string, string>();
    const results = new Map<string, Promise<string>>();
    const agentTurns = new Map<string, string>();
    const turnPrefix = crypto.randomUUID();
    let turn = 0;
    let lastAgentTurn: string | undefined;
    const nextTurn = () => `${turnPrefix}:${++turn}`;

    try {
      const conversation = await Conversation.startSession({
        connectionType: "webrtc",
        conversationToken: credentials.conversationToken,
        dynamicVariables: credentials.dynamicVariables,
        stripAudioTags: true,
        onConversationCreated: (conversation) => {
          if (current() && this.muted) conversation.setMicMuted(true);
        },
        clientTools: Object.fromEntries(
          agentConfig.tools.map(({ name }) => {
            const wireName = credentials.toolNames?.[name] ?? name;
            return [
              wireName,
              (args: Record<string, unknown>) => {
                if (!current()) return JSON.stringify({ status: "denied" });
                const id = callIds.get(wireName) ?? nextTurn();
                const previous = results.get(id);
                if (previous) return previous;
                const call = { id, name, args };
                onEvent({ type: "toolCall", call });
                const result = session.handleTool(call);
                results.set(id, result);
                return result;
              },
            ];
          }),
        ),
        onIncomingEvent: (event) => {
          if (current() && event.type === "client_tool_call") {
            const { tool_name, tool_call_id } = event.client_tool_call;
            callIds.set(tool_name, tool_call_id);
          }
        },
        onDisconnect: ({ reason }) => {
          if (!current()) return;
          if (reason === "error")
            onEvent({
              type: "error",
              message: "Mara’s connection was lost.",
              recoverable: true,
            });
          this.finish(reason);
        },
        onError: () => {
          if (current())
            onEvent({
              type: "error",
              message: "Mara’s voice connection had a problem.",
              recoverable: true,
            });
        },
        onStatusChange: ({ status }) => {
          if (current() && status === "connecting")
            this.emitState("connecting");
        },
        onModeChange: ({ mode }) => {
          if (!current() || !this.conversation) return;
          this.emitState(mode);
          if (mode === "speaking") this.clearReplyTimer();
          else this.flush();
        },
        onVadScore: ({ vadScore }) => {
          if (current() && !this.muted && vadScore >= 0.55)
            this.waitForUserPause();
        },
        onMessage: ({ role, message, event_id }) => {
          if (!current()) return;
          if (role === "user") {
            // The SDK currently forwards only user_transcript here. Also suppress
            // any matching injected turn in case the transport echoes one.
            if (this.injected.has(message.trim())) return;
            this.waitForUserPause();
            const turnId =
              event_id === undefined
                ? nextTurn()
                : `${turnPrefix}:user:${event_id}`;
            onEvent({
              type: "userTranscript",
              turnId,
              text: message,
              final: true,
              source: "microphone",
            });
          } else if (role === "agent") {
            const turnId = nextTurn();
            lastAgentTurn = turnId;
            agentTurns.set(message, turnId);
            onEvent({ type: "agentTranscript", turnId, text: message });
          }
        },
        onAgentResponseCorrection: ({
          original_agent_response,
          corrected_agent_response,
        }) => {
          const turnId =
            agentTurns.get(original_agent_response) ?? lastAgentTurn;
          if (current() && turnId)
            onEvent({
              type: "agentTranscript",
              turnId,
              text: corrected_agent_response,
              correction: true,
            });
        },
      });
      if (!current()) {
        await conversation.endSession();
        return;
      }
      this.conversation = conversation;
      conversation.setMicMuted(this.muted);
      if (this.state === "connecting") this.emitState("listening");
      this.flush();
    } catch (error) {
      if (current()) this.finish("connection_error");
      throw error;
    }
  }

  async end(reason = "user_request") {
    const conversation = this.conversation;
    this.finish(reason);
    await conversation?.endSession();
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.conversation?.setMicMuted(muted);
  }

  injectContext(text: string) {
    if (!this.conversation)
      throw new Error("Start a call before sending context.");
    this.injected.add(text.trim());
    this.conversation.sendContextualUpdate(text);
  }

  async announce(event: AnnounceEvent, urgency: Urgency, trackId?: string) {
    if (!this.conversation)
      throw new Error("Start a call before announcing an event.");
    return this.announcements.add(event, urgency, trackId);
  }

  deliverSafetyNotice(text: string) {
    if (!this.conversation)
      return Promise.reject(new Error("Start a call first."));
    return this.enqueue(text);
  }

  confirmVehicleAction(action: VehicleAction, status: ActionStatus) {
    if (!this.conversation)
      return Promise.reject(
        new Error("The call ended before the action result."),
      );
    return this.enqueue(formatActionResult(action, status));
  }

  private enqueue(text: string) {
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ text, resolve, reject });
      this.flush();
    });
  }

  private waitForUserPause() {
    clearTimeout(this.pauseTimer);
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = undefined;
      this.flush();
    }, USER_PAUSE_MS);
  }

  private clearReplyTimer() {
    clearTimeout(this.replyTimer);
    this.replyTimer = undefined;
  }

  private dispatch(text: string) {
    if (!this.conversation)
      throw new Error("The call ended before the announcement.");
    this.injected.add(text.trim());
    this.clearReplyTimer();
    this.replyTimer = setTimeout(() => {
      this.replyTimer = undefined;
      this.flush();
    }, REPLY_START_TIMEOUT_MS);
    this.conversation.sendUserMessage(text);
  }

  private canDispatch() {
    return Boolean(
      this.conversation &&
        this.state === "listening" &&
        !this.pauseTimer &&
        !this.replyTimer,
    );
  }

  private flush() {
    if (!this.canDispatch() || this.announcements.flush()) return;
    const next = this.queue.shift();
    if (!next) return;
    try {
      this.dispatch(next.text);
      next.resolve();
    } catch (error) {
      next.reject(
        error instanceof Error
          ? error
          : new Error("Could not send the announcement."),
      );
    }
  }

  private emitState(state: VoiceState, reason?: string) {
    if (state === this.state) return;
    this.state = state;
    this.session?.onEvent({ type: "state", state, reason });
  }

  private finish(reason: string) {
    clearTimeout(this.pauseTimer);
    this.pauseTimer = undefined;
    this.clearReplyTimer();
    this.announcements.clear();
    for (const pending of this.queue.splice(0))
      pending.reject(new Error("The call ended before the announcement."));
    this.injected.clear();
    this.conversation = undefined;
    this.emitState("ended", reason);
    this.session = undefined;
  }
}
