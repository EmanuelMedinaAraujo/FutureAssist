import {
  type ActionStatus,
  type AnnounceEvent,
  agentConfig,
  formatActionResult,
  makeGeminiLiveSetup,
  type Urgency,
  type VehicleAction,
  type VoiceProvider,
  type VoiceSession,
  type VoiceState,
} from "@night-companion/shared";
import {
  type GeminiLiveAudio,
  type MicFrame,
  WorkletGeminiLiveAudio,
} from "./GeminiLiveAudio";
import { SceneAnnouncements } from "./SceneAnnouncements";

const LIVE_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
const USER_PAUSE_MS = 550;
const TRANSCRIPTION_GRACE_MS = 100;
const REPLY_START_TIMEOUT_MS = 3000;
const STARTUP_TIMEOUT_MS = 12_000;
const MIN_SPEECH_RMS = 0.015;
const MAX_PENDING_AUDIO_BYTES = 64_000;
const textDecoder = new TextDecoder();

type Transcription = { text?: string; finished?: boolean };
type LiveFunctionCall = { id: string; name: string; args?: unknown };
type LiveMessage = {
  setupComplete?: object;
  error?: object;
  voiceActivity?: { type: "ACTIVITY_START" | "ACTIVITY_END" };
  toolCall?: { functionCalls: LiveFunctionCall[] };
  toolCallCancellation?: { ids: string[] };
  serverContent?: {
    inputTranscription?: Transcription;
    interimInputTranscription?: Transcription;
    outputTranscription?: Transcription;
    modelTurn?: {
      parts: { inlineData?: { data: string; mimeType: string } }[];
    };
    interrupted?: boolean;
    generationComplete?: boolean;
    turnComplete?: boolean;
    waitingForInput?: boolean;
  };
};
type QueuedTurn = {
  text: string;
  reply?: { resolve: () => void; reject: (error: Error) => void };
};

function microphoneBase64(pcm: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(pcm)));
}

function argumentsAreObject(args: unknown): args is Record<string, unknown> {
  return typeof args === "object" && args !== null && !Array.isArray(args);
}

export class GeminiLiveVoiceProvider implements VoiceProvider {
  private session?: VoiceSession;
  private socket?: WebSocket;
  private audio?: GeminiLiveAudio;
  private abortStartup?: (error: Error) => void;
  private state?: VoiceState;
  private muted = false;
  private ready = false;
  private queue: QueuedTurn[] = [];
  private pauseTimer?: ReturnType<typeof setTimeout>;
  private replyTimer?: ReturnType<typeof setTimeout>;
  private transcriptTimer?: ReturnType<typeof setTimeout>;
  private speakingUser = false;
  private hasVoiceActivity = false;
  private generating = false;
  private replacingReply = false;
  private userText = "";
  private agentText = "";
  private turnPrefix = crypto.randomUUID();
  private turnNumber = 0;
  private handledTools = new Set<string>();
  private pendingTools = new Set<string>();
  private announcements = new SceneAnnouncements(
    (text, interrupt) => {
      if (interrupt) this.audio?.flush();
      this.dispatch(text, true);
      if (interrupt && this.generating) {
        this.replacingReply = true;
        // Keep what she had begun to say, such as a warning that a
        // turn-away now corrects, in the subtitles and the call history.
        const said = this.agentText.trim();
        this.agentText = "";
        if (said)
          this.session?.onEvent({
            type: "agentTranscript",
            turnId: this.nextTurn(),
            text: `${said.replace(/[.!?…]+$/, "")}…`,
          });
      }
    },
    () => this.canDispatch(),
  );

  constructor(
    private readonly openSocket: (url: string) => WebSocket = (url) =>
      new WebSocket(url),
    private readonly createAudio: (onDrain: () => void) => GeminiLiveAudio = (
      onDrain,
    ) => new WorkletGeminiLiveAudio(onDrain),
  ) {}

  async connect(session: VoiceSession) {
    const { credentials } = session;
    if (credentials.provider !== "gemini")
      throw new Error("Gemini Live credentials required.");
    if (this.session) throw new Error("A voice session is already running.");
    this.session = session;
    this.emitState("connecting");
    const current = () => this.session === session;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const audio = this.createAudio(() => {
        if (current()) this.settle();
      });
      this.audio = audio;
      const url = new URL(LIVE_URL);
      url.searchParams.set("access_token", credentials.token);
      const socket = this.openSocket(url.href);
      this.socket = socket;
      socket.binaryType = "arraybuffer";
      await new Promise<void>((resolve, reject) => {
        this.abortStartup = reject;
        timeout = setTimeout(
          () => reject(new Error("Gemini Live setup timed out.")),
          STARTUP_TIMEOUT_MS,
        );
        socket.onopen = () => {
          try {
            this.send({ setup: makeGeminiLiveSetup(credentials) });
          } catch {
            reject(new Error("Could not send Gemini Live setup."));
          }
        };
        socket.onmessage = ({ data }) => {
          try {
            const message = JSON.parse(
              typeof data === "string" ? data : textDecoder.decode(data),
            ) as LiveMessage;
            if (message.error)
              throw new Error("Gemini Live returned an error.");
            if (message.setupComplete) {
              void audio
                .start((frame) => {
                  if (current()) this.onMicrophone(frame);
                })
                .then(resolve, reject);
            } else {
              this.onMessage(message);
            }
          } catch {
            this.connectionLost("invalid_message");
          }
        };
        socket.onerror = () => this.connectionLost("transport_error");
        socket.onclose = () => this.connectionLost("disconnected");
      });
      if (!current()) return;
      this.abortStartup = undefined;
      this.ready = true;
      this.emitState("listening");
      this.flushQueue();
    } catch {
      if (current()) {
        await this.end("connection_error").catch(() => undefined);
        throw new Error("Could not connect to Gemini Live.");
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  async end(reason = "user_request") {
    if (!this.session) return;
    this.ready = false;
    this.abortStartup?.(new Error("Gemini Live session closed."));
    this.abortStartup = undefined;
    this.clearReplyTimer();
    clearTimeout(this.pauseTimer);
    this.pauseTimer = undefined;
    clearTimeout(this.transcriptTimer);
    this.transcriptTimer = undefined;
    this.announcements.clear();
    for (const { reply } of this.queue.splice(0))
      reply?.reject(new Error("The call ended before the announcement."));
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      if (socket.readyState < WebSocket.CLOSING) socket.close(1000);
    }
    const audio = this.audio;
    this.audio = undefined;
    this.handledTools.clear();
    this.pendingTools.clear();
    this.speakingUser = this.generating = this.replacingReply = false;
    this.hasVoiceActivity = false;
    this.userText = this.agentText = "";
    this.emitState("ended", reason);
    this.session = undefined;
    await audio?.close();
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.audio?.setMuted(muted);
    if (muted && this.ready) {
      try {
        this.send({ realtimeInput: { audioStreamEnd: true } });
      } catch {
        this.connectionLost("transport_error");
      }
    }
  }

  injectContext(text: string) {
    if (!this.session) return;
    this.queue.push({ text });
    this.flushQueue();
  }

  async announce(event: AnnounceEvent, urgency: Urgency, trackId?: string) {
    if (!this.ready) throw new Error("Start a call first.");
    return this.announcements.add(event, urgency, trackId);
  }

  showImage(dataUrl: string) {
    const data = /^data:image\/jpeg;base64,(.+)$/.exec(dataUrl)?.[1];
    if (!this.ready || !data) return;
    try {
      this.send({ realtimeInput: { video: { mimeType: "image/jpeg", data } } });
    } catch {
      this.connectionLost("transport_error");
    }
  }

  deliverSafetyNotice(text: string) {
    return this.enqueueReply(text);
  }

  confirmVehicleAction(action: VehicleAction, status: ActionStatus) {
    return this.enqueueReply(formatActionResult(action, status));
  }

  private send(message: object) {
    if (this.socket?.readyState !== WebSocket.OPEN)
      throw new Error("Gemini Live is disconnected.");
    this.socket.send(JSON.stringify(message));
  }

  private enqueueReply(text: string) {
    if (!this.session) return Promise.reject(new Error("Start a call first."));
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ text, reply: { resolve, reject } });
      this.flushQueue();
    });
  }

  private dispatch(text: string, turnComplete: boolean) {
    this.send({
      clientContent: {
        turns: [{ role: "user", parts: [{ text }] }],
        turnComplete,
      },
    });
    if (turnComplete) this.expectReply();
  }

  private expectReply() {
    this.clearReplyTimer();
    this.replyTimer = setTimeout(() => {
      this.replyTimer = undefined;
      if (this.replacingReply) this.replacingReply = this.generating = false;
      this.flushQueue();
    }, REPLY_START_TIMEOUT_MS);
  }

  private clearReplyTimer() {
    clearTimeout(this.replyTimer);
    this.replyTimer = undefined;
  }

  private canDispatch() {
    return (
      this.ready &&
      !this.speakingUser &&
      !this.pauseTimer &&
      !this.transcriptTimer &&
      !this.replyTimer &&
      !this.generating &&
      !this.audio?.playing
    );
  }

  private flushQueue() {
    while (this.canDispatch()) {
      // Apply earlier context before asking the model to speak.
      if (
        (this.queue[0]?.reply || !this.queue.length) &&
        this.announcements.flush()
      )
        return;
      const next = this.queue.shift();
      if (!next) return;
      try {
        this.dispatch(next.text, Boolean(next.reply));
        next.reply?.resolve();
      } catch {
        next.reply?.reject(new Error("Could not send the announcement."));
        this.connectionLost("transport_error");
      }
    }
  }

  private onMicrophone({ pcm, rms }: MicFrame) {
    if (!this.ready || this.muted || !this.socket) return;
    if (rms >= MIN_SPEECH_RMS) this.waitForPause();
    // Drop frames during network backpressure instead of replaying old mic audio.
    if (this.socket.bufferedAmount > MAX_PENDING_AUDIO_BYTES) return;
    try {
      this.send({
        realtimeInput: {
          audio: {
            data: microphoneBase64(pcm),
            mimeType: "audio/pcm;rate=16000",
          },
        },
      });
    } catch {
      this.connectionLost("transport_error");
    }
  }

  private waitForPause() {
    clearTimeout(this.pauseTimer);
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = undefined;
      this.flushQueue();
    }, USER_PAUSE_MS);
  }

  private scheduleFinalTranscript(delay: number) {
    clearTimeout(this.transcriptTimer);
    this.transcriptTimer = setTimeout(() => {
      this.transcriptTimer = undefined;
      if (!this.speakingUser) this.finalizeUserTranscript();
      this.flushQueue();
    }, delay);
  }

  private finalizeUserTranscript() {
    clearTimeout(this.transcriptTimer);
    this.transcriptTimer = undefined;
    const text = this.userText.trim();
    this.userText = "";
    if (!text) return;
    this.session?.onEvent({
      type: "userTranscript",
      turnId: this.nextTurn(),
      text,
      final: true,
      source: "microphone",
    });
  }

  private onMessage(message: LiveMessage) {
    if (message.voiceActivity?.type === "ACTIVITY_START") {
      this.hasVoiceActivity = true;
      if (!this.speakingUser) this.finalizeUserTranscript();
      this.speakingUser = true;
    } else if (message.voiceActivity?.type === "ACTIVITY_END") {
      this.hasVoiceActivity = true;
      this.speakingUser = false;
      if (!this.generating && !this.replyTimer) this.expectReply();
      this.scheduleFinalTranscript(TRANSCRIPTION_GRACE_MS);
    }

    const content = message.serverContent;
    if (content?.interimInputTranscription?.text) this.waitForPause();
    const input = content?.inputTranscription;
    if (input?.text) this.userText += input.text;
    if (input?.finished) this.finalizeUserTranscript();
    else if (input?.text && !this.speakingUser)
      this.scheduleFinalTranscript(
        this.hasVoiceActivity ? TRANSCRIPTION_GRACE_MS : USER_PAUSE_MS,
      );

    for (const id of message.toolCallCancellation?.ids ?? [])
      this.pendingTools.delete(id);
    // A forced clientContent turn interrupts generation. The old turn can
    // still deliver audio and a completion before the warning starts.
    if (this.replacingReply) {
      if (content?.turnComplete || content?.waitingForInput)
        this.replacingReply = this.generating = false;
      return;
    }
    for (const tool of message.toolCall?.functionCalls ?? []) {
      this.beginReply();
      void this.handleTool(tool);
    }

    for (const { inlineData } of content?.modelTurn?.parts ?? []) {
      if (
        !inlineData ||
        !/^audio\/pcm(?:;\s*rate=24000)?$/.test(inlineData.mimeType)
      )
        continue;
      this.beginReply();
      this.audio?.play(inlineData.data);
    }
    if (content?.outputTranscription?.text) {
      this.beginReply();
      this.agentText += content.outputTranscription.text;
    }
    if (
      content?.generationComplete ||
      content?.interrupted ||
      content?.turnComplete
    ) {
      const text = this.agentText.trim();
      this.agentText = "";
      if (text)
        this.session?.onEvent({
          type: "agentTranscript",
          turnId: this.nextTurn(),
          text,
        });
    }
    if (content?.interrupted) this.audio?.flush();
    if (content?.turnComplete || content?.waitingForInput) {
      this.generating = false;
      this.clearReplyTimer();
    }
    this.settle();
  }

  private beginReply() {
    this.generating = true;
    this.clearReplyTimer();
  }

  private async handleTool({ id, name, args }: LiveFunctionCall) {
    const session = this.session;
    if (!session || this.handledTools.has(id)) return;
    this.handledTools.add(id);
    this.pendingTools.add(id);
    const tool = agentConfig.tools.find((candidate) => candidate.name === name);
    let response: { result: string } | { error: string };
    try {
      if (!tool || !argumentsAreObject(args ?? {}))
        throw new Error("Invalid tool request");
      const call = {
        id,
        name: tool.name,
        args: (args ?? {}) as Record<string, unknown>,
      };
      session.onEvent({ type: "toolCall", call });
      response = { result: await session.handleTool(call) };
    } catch {
      response = { error: "Tool request denied." };
    }
    if (this.session !== session || !this.pendingTools.delete(id)) return;
    try {
      this.send({
        toolResponse: { functionResponses: [{ id, name, response }] },
      });
    } catch {
      this.connectionLost("transport_error");
    }
  }

  private settle() {
    if (!this.ready) return;
    if (this.audio?.playing) this.emitState("speaking");
    else if (!this.generating) this.emitState("listening");
    this.flushQueue();
  }

  private nextTurn() {
    return `${this.turnPrefix}:${++this.turnNumber}`;
  }

  private emitState(state: VoiceState, reason?: string) {
    if (state === this.state) return;
    this.state = state;
    this.session?.onEvent({ type: "state", state, reason });
  }

  private connectionLost(reason: string) {
    if (!this.session) return;
    this.session.onEvent({
      type: "error",
      message: "Mara’s Gemini Live connection was lost.",
      recoverable: true,
    });
    void this.end(reason).catch(() => undefined);
  }
}
