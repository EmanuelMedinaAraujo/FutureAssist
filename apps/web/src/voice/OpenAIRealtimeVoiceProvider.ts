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

type RealtimeEvent = {
  type: string;
  item_id: string;
  transcript: string;
  name: string;
  arguments: string;
  call_id: string;
  response?: { id: string };
  response_id?: string;
};

// OpenAI fallback uses the same server-selected session contract. Its live
// signaling and event mappings have not been exercised in this phase.
export class OpenAIRealtimeVoiceProvider implements VoiceProvider {
  private session?: VoiceSession;
  private peer?: RTCPeerConnection;
  private channel?: RTCDataChannel;
  private mic?: MediaStream;
  private output?: HTMLAudioElement;
  private connection?: AbortController;
  private muted = false;
  private userSpeaking = false;
  // null means response.create was sent and response.created has not arrived.
  private agentReply?: string | null;
  private queue: {
    text: string;
    resolve: () => void;
    reject: (error: Error) => void;
  }[] = [];
  private toolCalls = new Set<string>();
  private turnPrefix = "";
  private announcements = new SceneAnnouncements(
    (text, interrupt) => {
      if (interrupt && this.agentReply !== undefined) {
        this.send({ type: "response.cancel" });
        this.send({ type: "output_audio_buffer.clear" });
      }
      this.requestSpeech(text);
    },
    () => this.canDispatch(),
  );

  async connect(session: VoiceSession) {
    if (session.credentials.provider !== "openai")
      throw new Error("OpenAI credentials required.");
    if (this.session) throw new Error("A voice session is already running.");
    this.session = session;
    this.turnPrefix = crypto.randomUUID();
    const connection = new AbortController();
    this.connection = connection;
    this.emitState("connecting");

    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (connection.signal.aborted) {
        for (const track of mic.getTracks()) track.stop();
        return;
      }
      this.mic = mic;
      this.setMuted(this.muted);
      const peer = new RTCPeerConnection();
      this.peer = peer;
      for (const track of mic.getTracks()) peer.addTrack(track, mic);
      const output = new Audio();
      output.autoplay = true;
      this.output = output;
      peer.ontrack = ({ streams }) => {
        output.srcObject = streams[0] ?? null;
      };
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === "failed") {
          session.onEvent({
            type: "error",
            message: "Mara’s connection was lost.",
            recoverable: true,
          });
          void this.end("connection_error");
        }
      };
      const channel = peer.createDataChannel("oai-events");
      this.channel = channel;
      const ready = new Promise<void>((resolve, reject) => {
        channel.onopen = () => resolve();
        AbortSignal.any([
          connection.signal,
          AbortSignal.timeout(12_000),
        ]).addEventListener(
          "abort",
          () => reject(new Error("OpenAI voice connection timed out.")),
          { once: true },
        );
      });
      // Signaling may take longer than data-channel setup or be cancelled.
      void ready.catch(() => undefined);
      channel.onclose = () => {
        if (!connection.signal.aborted) void this.end("disconnected");
      };
      channel.onmessage = ({ data }) => {
        if (this.session !== session) return;
        void this.receive(session, data).catch(() => {
          session.onEvent({
            type: "error",
            message: "Mara’s voice connection had a problem.",
            recoverable: true,
          });
        });
      };
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      const answer = await fetch("https://api.openai.com/v1/realtime/calls", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.credentials.value}`,
          "Content-Type": "application/sdp",
        },
        body: offer.sdp,
        signal: AbortSignal.any([
          connection.signal,
          AbortSignal.timeout(10_000),
        ]),
      });
      if (!answer.ok) throw new Error("OpenAI signaling failed.");
      await peer.setRemoteDescription({
        type: "answer",
        sdp: await answer.text(),
      });
      await ready;
      if (!connection.signal.aborted) this.emitState("listening");
    } catch (error) {
      if (!connection.signal.aborted) {
        await this.end("connection_error");
        throw error;
      }
    }
  }

  async end(reason = "user_request") {
    this.connection?.abort();
    this.channel?.close();
    this.peer?.close();
    for (const track of this.mic?.getTracks() ?? []) track.stop();
    if (this.output) this.output.srcObject = null;
    this.channel = undefined;
    this.peer = undefined;
    this.mic = undefined;
    this.output = undefined;
    this.userSpeaking = false;
    this.agentReply = undefined;
    this.toolCalls.clear();
    this.announcements.clear();
    for (const action of this.queue.splice(0))
      action.reject(new Error("The call ended before the announcement."));
    this.emitState("ended", reason);
    this.session = undefined;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    for (const track of this.mic?.getAudioTracks() ?? [])
      track.enabled = !muted;
  }

  injectContext(text: string) {
    this.send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "system",
        content: [{ type: "input_text", text }],
      },
    });
  }

  async announce(event: AnnounceEvent, urgency: Urgency, trackId?: string) {
    if (this.channel?.readyState !== "open")
      throw new Error("Start a call before announcing an event.");
    return this.announcements.add(event, urgency, trackId);
  }

  deliverSafetyNotice(text: string) {
    if (this.channel?.readyState !== "open")
      return Promise.reject(new Error("Start a call first."));
    return this.enqueue(text);
  }

  confirmVehicleAction(action: VehicleAction, status: ActionStatus) {
    if (this.channel?.readyState !== "open")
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

  private requestSpeech(text: string) {
    this.injectContext(text);
    this.send({
      type: "response.create",
      response: {
        output_modalities: ["audio"],
        instructions:
          "Respond to the latest trusted app event according to the system instructions.",
      },
    });
    this.agentReply = null;
  }

  private canDispatch() {
    return (
      this.channel?.readyState === "open" &&
      !this.userSpeaking &&
      this.agentReply === undefined
    );
  }

  private flush() {
    if (!this.canDispatch() || this.announcements.flush()) return;
    const next = this.queue.shift();
    if (!next) return;
    try {
      this.requestSpeech(next.text);
      next.resolve();
    } catch (error) {
      next.reject(
        error instanceof Error
          ? error
          : new Error("Could not send the announcement."),
      );
    }
  }

  private async receive(session: VoiceSession, data: string) {
    const event: RealtimeEvent = JSON.parse(data);
    switch (event.type) {
      case "input_audio_buffer.speech_started":
        this.userSpeaking = true;
        break;
      case "input_audio_buffer.speech_stopped":
        this.userSpeaking = false;
        this.flush();
        break;
      case "conversation.item.input_audio_transcription.completed":
        session.onEvent({
          type: "userTranscript",
          turnId: `${this.turnPrefix}:${event.item_id}`,
          text: event.transcript,
          final: true,
          source: "microphone",
        });
        break;
      case "response.output_audio_transcript.done":
        session.onEvent({
          type: "agentTranscript",
          turnId: `${this.turnPrefix}:${event.item_id}`,
          text: event.transcript,
        });
        break;
      case "response.created":
        this.agentReply = event.response?.id ?? null;
        break;
      case "output_audio_buffer.started":
        if (event.response_id === this.agentReply) this.emitState("speaking");
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        // Clearing the interrupted response can finish after we request its replacement.
        if (event.response_id !== this.agentReply) break;
        this.agentReply = undefined;
        this.emitState("listening");
        this.flush();
        break;
      case "response.function_call_arguments.done": {
        const tool = agentConfig.tools.find(({ name }) => name === event.name);
        if (!tool || this.toolCalls.has(event.call_id)) break;
        this.toolCalls.add(event.call_id);
        const call = {
          id: event.call_id,
          name: tool.name,
          args: JSON.parse(event.arguments),
        };
        session.onEvent({ type: "toolCall", call });
        const output = await session.handleTool(call);
        if (this.session !== session) return;
        this.send({
          type: "conversation.item.create",
          item: {
            type: "function_call_output",
            call_id: event.call_id,
            output,
          },
        });
        this.send({ type: "response.create" });
        break;
      }
      case "error":
        session.onEvent({
          type: "error",
          message: "Mara’s OpenAI voice connection had a problem.",
          recoverable: true,
        });
        break;
    }
  }

  private send(event: object) {
    if (this.channel?.readyState !== "open")
      throw new Error("The voice channel is not connected.");
    this.channel.send(JSON.stringify(event));
  }

  private emitState(state: VoiceState, reason?: string) {
    this.session?.onEvent({ type: "state", state, reason });
  }
}
