import { randomUUID } from "node:crypto";
import {
  type AnnounceEvent,
  type EndReason,
  isCompanionActive,
  type PerceptionFrame,
  type PhoneHandoverExitStatus,
  type SafetyHooks,
  type ServerMessage,
  type SessionOutcome,
  type SessionSnapshot,
  type SessionState,
  type VehicleSignals,
  type VoiceStateMessage,
  type WalkLocation,
} from "@night-companion/shared";
import profile from "./demo-profile.json" with { type: "json" };
import { assessArrival } from "./guard-assessment.js";
import {
  CLASSIFY_TIMEOUT_MS,
  type EndClassifier,
  type OfferClassifier,
} from "./semantic-phrase.js";
import { normalizeTranscript } from "./transcript-matcher.js";

const SILENCE_INTERVAL_MS = 25_000;
const LOCATION_INTERVAL_MS = 2_000;
const END_TRANSCRIPT_MAX_AGE_MS = 12_000;
const END_TRANSCRIPT_WAIT_MS = 1200;

export type LiveIntent = "accept" | "decline" | "arrived" | "unclear";
type LiveTurn = {
  current: () => boolean;
  nearElevator: () => boolean;
  interpret: (context: "offer" | "arrival") => Promise<LiveIntent>;
};

const stay = "(?:stay(?: with me| on the line)?|keep me company)";
const filler = "(?:mara|thanks|thx|thank you|please|really|um|uh)";
const reassurance = "i am (?:all right|alright|fine|okay|ok|good)";
const no =
  "(?:no|nope|nah|not now|not tonight|no need|i will be fine|that is okay|that is ok)";
const yes = "(?:yes|yeah|yep|sure|okay|ok)";
const company = "(?:(?:some|the) )?company";
const positive = [
  `(?:that|(?:having )?${company}) would be (?:really )?(?:nice|great|lovely|wonderful|good|perfect|helpful|kind)`,
  `i would (?:like|love|appreciate) (?:that|${company})`,
].join("|");
const declineTail = `(?: (?:${filler}|${reassurance}))*$`;
const acceptTail = `(?: ${filler})*$`;
const decline = new RegExp(
  `^(?:please )?(?:${no}|${reassurance})${declineTail}`,
);
const accept = new RegExp(
  `^(?:${yes}(?:(?: ${filler})* (?:${stay}|${positive}))?|(?:please )?${stay}|why not|please do|${positive})${acceptTail}`,
);
const negation = new RegExp(
  `^(?:(?:${yes}|${no}) (?:but )?)?(?:please )?(?:(?:do not|don t) ${stay}|i (?:do not|don t) want (?:(?:any )?company|you to ${stay}))${declineTail}`,
);
const correction = new RegExp(
  `^${no}(?: ${filler})* (?:wait|actually|on second thought) (?:please )?${stay}${acceptTail}`,
);

export function offerResponse(text: string): boolean | undefined {
  const spoken = normalizeTranscript(text).replace(/^(?:(?:mara|um|uh) )+/, "");
  if (correction.test(spoken)) return true;
  if (negation.test(spoken) || decline.test(spoken)) return false;
  if (accept.test(spoken)) return true;
}

function confirmsEnd(text: string, reason: EndReason, endPhrase: string) {
  const spoken = normalizeTranscript(text)
    .replace(/^(?:(?:mara|okay|ok|yes|yeah|please|well) )+/, "")
    .replace(/(?: (?:mara|please|thanks|thank you|now|goodbye|bye))+$/, "");
  if (reason === "safe_arrival") {
    const phrase = normalizeTranscript(endPhrase);
    if (normalizeTranscript(text) === phrase) return true;
    const arrival = spoken
      .replace(/^(?:(?:mara|thanks|thank you) )+/, "")
      .replace(/(?: (?:(?:have a )?good night|goodnight))+$/, "");
    const destination =
      "(?:the )?(?:elevator|lift|exit|stairs|stairwell|lobby|entrance|door|doors)";
    const arrived =
      "(?:i am (?:at|by|in|inside)|i (?:have )?(?:arrived at|reached|got to|made it to))";
    return new RegExp(
      `^(?:${arrived} ${destination}|i am (?:here|safe|inside)|i made it(?: to ${destination})?)$`,
    ).test(arrival);
  }
  if (/^(?:goodbye|bye)$/.test(spoken)) return true;
  return /^(?:(?:can|could|will|would) you |(?:you can|you may|i want to|i would like to|let us) )?(?:(?:end|stop|close) (?:the |this |our )?call|hang up)$/.test(
    spoken.replace(/^(?:goodbye|bye|i am (?:fine|okay|ok|safe)) (?:and )?/, ""),
  );
}

type Options = {
  safety: SafetyHooks;
  send: (message: ServerMessage) => void;
  onTransition: () => void;
  onStarted?: (id: string) => void;
  onOfferResponse?: (accept: boolean | undefined, text?: string) => void;
  userName?: () => string;
  endPhrase?: () => string;
  /** Recognises an ending said in other words, when the patterns miss it. */
  classifyEnd?: EndClassifier;
  /** Reads a reply to the offer said in other words, when the patterns miss it. */
  classifyOffer?: OfferClassifier;
  nearElevator?: () => boolean;
};

export function createCompanionSession({
  safety,
  send,
  onTransition,
  onStarted,
  onOfferResponse,
  userName = () => profile.user_name,
  endPhrase = () => profile.end_phrase_hint,
  classifyEnd,
  classifyOffer,
  nearElevator = () => false,
}: Options) {
  const fresh = (): SessionSnapshot => ({
    sessionId: randomUUID(),
    state: "DRIVING",
    onPhone: false,
  });
  let session = fresh();
  let signals: VehicleSignals | undefined;
  let frame: PerceptionFrame | undefined;
  let socketReady = false;
  let voiceReady = false;
  let closing:
    | { afterReply: boolean; sent: boolean; reason?: EndReason }
    | undefined;
  let checkIns = 0;
  let silenceAt = Infinity;
  let locationAt = Infinity;
  let lastLocation: WalkLocation | undefined;
  let previousState: "COMPANION_CAR" | "COMPANION_PHONE" = "COMPANION_CAR";
  const seenTurns = new Set<string>();
  let lastUser: { text: string; at: number } | undefined;
  let lastAgent: { text: string; at: number } | undefined;
  const waitingForEndTranscript = new Set<() => void>();
  /** Counts replies to the offer, so a late meaning check never wins. */
  let offerReplies = 0;

  const publish = () => send({ type: "session.state", ...session });
  function transition(state: SessionState) {
    if (session.state === state) return;
    session = { ...session, state };
    publish();
    onTransition();
  }

  function announce(event: AnnounceEvent) {
    send({ type: "scene.announce", urgency: "low", event });
  }

  function offer() {
    if (session.state !== "GUARD_MODE" || !voiceReady || !socketReady) return;
    offerReplies++;
    transition("OFFERED");
    announce({ type: "arrival_offer" });
  }

  function resetSilence(now = Date.now()) {
    checkIns = 0;
    silenceAt = now + SILENCE_INTERVAL_MS;
  }

  function reportLocation(now: number) {
    if (frame?.position) {
      const label =
        frame.landmarkDistance <= 1
          ? "Elevator"
          : `Garage · ${Math.round(frame.landmarkDistance)} m from elevator`;
      const location = { ...frame.position, label };
      if (
        lastLocation?.x !== location.x ||
        lastLocation.z !== location.z ||
        lastLocation.label !== label
      ) {
        lastLocation = location;
        safety.locationUpdate(session.sessionId, location);
      }
    }
    locationAt = now + LOCATION_INTERVAL_MS;
  }

  function start() {
    if (session.startedAt !== undefined) return;
    session.startedAt = Date.now();
    safety.sessionStarted({
      sessionId: session.sessionId,
      userName: userName(),
    });
    onStarted?.(session.sessionId);
    reportLocation(Date.now());
  }

  function publishVoiceClosure() {
    if (!socketReady || !closing || closing.sent) return;
    closing.sent = true;
    const { afterReply, reason } = closing;
    send({
      type: "session.close_voice",
      afterReply,
      ...(reason && { reason }),
    });
  }

  function respond(accept: boolean | undefined, text?: string) {
    if (
      session.state !== "OFFERED" &&
      !(session.state === "GUARD_MODE" && accept === false)
    )
      return;
    onOfferResponse?.(accept, text);
    if (accept === undefined) return;
    if (!accept) {
      session.endedAt = Date.now();
      transition("ENDED_BY_USER");
      closing = { afterReply: text !== undefined, sent: false };
      publishVoiceClosure();
      return;
    }
    if (!socketReady || !voiceReady) return;
    start();
    // Mara now calls her phone; the call moves there once she picks up.
    session.ringing = true;
    transition("COMPANION_CAR");
    resetSilence();
  }

  /** Her words after the offer: the patterns first, then their meaning. */
  function replyToOffer(text: string) {
    const reply = ++offerReplies;
    const plain = offerResponse(text);
    if (plain !== undefined || !classifyOffer) return respond(plain, text);
    const sessionId = session.sessionId;
    void classifyOffer(text, AbortSignal.timeout(CLASSIFY_TIMEOUT_MS + 500))
      .catch(() => undefined)
      .then((meant) => {
        if (
          session.state === "OFFERED" &&
          session.sessionId === sessionId &&
          reply === offerReplies
        )
          respond(meant, text);
      });
  }

  function phoneExitStatus(): PhoneHandoverExitStatus {
    if (signals?.interiorOccupancy === 0) return "outside";
    if (signals?.gear === "P" && !signals.ignition) return "ready";
    return "parking";
  }

  /** She picks up Mara's call on her phone, or turns it down. */
  function answer(accept: boolean) {
    const followingUp =
      session.state === "ESCALATING" || session.state === "RESOLVED";
    if (
      !session.ringing ||
      session.onPhone ||
      !(session.state === "COMPANION_CAR" || (followingUp && voiceReady))
    )
      return false;
    session.ringing = false;
    if (!accept) {
      closing = { reason: "user_request", afterReply: false, sent: false };
      end("user_request");
      publishVoiceClosure();
      return true;
    }
    session.onPhone = true;
    if (followingUp) publish();
    else transition("COMPANION_PHONE");
    resetSilence();
    send({
      type: "session.event",
      event: "handover_to_phone",
      exitStatus: phoneExitStatus(),
    });
    return true;
  }

  function observe(
    next: VehicleSignals,
    nextFrame: PerceptionFrame | undefined,
  ) {
    signals = { ...next };
    frame = nextFrame;
    if (!["DRIVING", "ARRIVED", "ASSESSING"].includes(session.state)) return;
    // Reversing into a bay counts as arriving: Mara can offer company while
    // the car parks instead of only after the engine is off.
    const parking = next.gear === "R" && next.location !== "street";
    if (next.gear !== "P" && !parking) {
      transition("DRIVING");
      return;
    }
    if (session.state === "DRIVING") transition("ARRIVED");
    if ((next.ignition && !parking) || next.interiorOccupancy !== 1 || !frame)
      return;
    transition("ASSESSING");
    const assessment = assessArrival(
      next,
      frame.cameraLuminance ?? next.ambientLux / 160,
    );
    const changed =
      JSON.stringify(assessment) !== JSON.stringify(session.guard);
    session.guard = assessment;
    if (session.guard.score >= session.guard.threshold) {
      transition("GUARD_MODE");
      offer();
    } else if (changed) publish();
  }

  function drop() {
    if (
      session.state !== "COMPANION_CAR" &&
      session.state !== "COMPANION_PHONE"
    )
      return;
    previousState = session.state;
    reportLocation(Date.now());
    transition("DROPPED");
    safety.connectionLost(session.sessionId);
  }

  function reconnect(now: number) {
    if (session.state !== "DROPPED" || !socketReady || !voiceReady) return;
    safety.reconnected(session.sessionId);
    transition(previousState);
    resetSilence(now);
    reportLocation(now);
    send({ type: "session.event", event: "reconnected" });
  }

  function finish(state: SessionState, reason: SessionOutcome) {
    session.endedAt = Date.now();
    session.ringing = false;
    transition(state);
    safety.sessionEnded(session.sessionId, reason);
  }

  function end(reason: EndReason) {
    if (session.state === "ESCALATING") {
      finish("RESOLVED", reason);
      return true;
    }
    if (session.state === "RESOLVED") {
      transition(reason === "safe_arrival" ? "ENDED_SAFE" : "ENDED_BY_USER");
      return true;
    }
    if (isCompanionActive(session.state) || session.state === "DROPPED") {
      finish(
        reason === "safe_arrival" ? "ENDED_SAFE" : "ENDED_BY_USER",
        reason,
      );
      return true;
    }
    if (session.state === "OFFERED" || session.state === "GUARD_MODE") {
      session.endedAt = Date.now();
      transition("ENDED_BY_USER");
      return true;
    }
    return socketReady && voiceReady;
  }

  function endWithFarewell(reason: EndReason) {
    if (closing) return closing.reason === reason;
    if (!socketReady || !voiceReady || !end(reason)) return false;
    closing = { reason, afterReply: true, sent: false };
    publishVoiceClosure();
    return true;
  }

  function arrivalConfirmed(text: string, near: boolean) {
    if (normalizeTranscript(text) === normalizeTranscript(endPhrase()))
      return true;
    if (!near) return false;
    const arrival = /\b(?:good\s*night|good\s*bye)\b/iu.test(text)
      ? text.replace(/\bthe\s+lyft\b/giu, "the lift")
      : text;
    const plain = normalizeTranscript(text);
    return (
      confirmsEnd(arrival, "safe_arrival", endPhrase()) ||
      /^(?:safe(?: thanks| thank you)?|(?:yes )?i am (?:fine|okay|ok) and the call)$/u.test(
        plain,
      ) ||
      Boolean(
        lastAgent &&
          Date.now() - lastAgent.at <= END_TRANSCRIPT_MAX_AGE_MS &&
          /\b(?:would you like me to|want me to) stay (?:on|with you)\b/iu.test(
            lastAgent.text,
          ) &&
          /^no(?: thanks| thank you| it is fine| i am fine)?$/u.test(plain),
      )
    );
  }

  function interpretLiveTurn(text: string, turn: LiveTurn) {
    if (!voiceReady || closing || !turn.current()) return;
    const state = session.state;
    const sessionId = session.sessionId;
    if (confirmsEnd(text, "user_request", endPhrase()))
      return endWithFarewell("user_request");
    const offerPending = state === "OFFERED";
    if (offerPending) {
      const plain = offerResponse(
        text.replace(/^\s*(?:actually|on second thought)[,\s]+/iu, ""),
      );
      if (plain !== undefined) return respond(plain, text);
    }
    const walking =
      session.onPhone &&
      (isCompanionActive(state) ||
        state === "RESOLVED" ||
        state === "ESCALATING");
    const near = walking && turn.nearElevator();
    if (walking && arrivalConfirmed(text, near))
      return endWithFarewell("safe_arrival");
    if (!offerPending && !near) return;
    const spoken = normalizeTranscript(text);
    // Keep an ambiguous correction, quotation, or a future or negated
    // arrival out of the model-authorized path.
    if (
      /\b(?:not|never|unless|if|almost|soon|later|said|maybe)\b/u.test(
        spoken,
      ) ||
      /^["“]/u.test(text.trim())
    )
      return;
    const reply = ++offerReplies;
    void turn
      .interpret(offerPending ? "offer" : "arrival")
      .then((intent) => {
        if (
          !turn.current() ||
          !voiceReady ||
          closing ||
          state !== session.state ||
          sessionId !== session.sessionId ||
          reply !== offerReplies
        )
          return;
        if (offerPending && (intent === "accept" || intent === "decline"))
          respond(intent === "accept", text);
        if (walking && intent === "arrived" && turn.nearElevator())
          endWithFarewell("safe_arrival");
      })
      .catch(() => undefined);
  }

  return {
    publish,
    snapshot: () => session,
    observe,
    respond,
    answer,
    phoneExitStatus,
    drop,
    voiceConnected: () => socketReady && voiceReady,
    end,
    endWithFarewell,
    assistantTranscript(text: string) {
      if (text.trim()) lastAgent = { text, at: Date.now() };
    },
    reset() {
      if (session.startedAt !== undefined && session.endedAt === undefined)
        end("user_request");
      if (
        [
          "ESCALATING",
          "RESOLVED",
          "ENDED_SAFE",
          "ENDED_BY_USER",
          "GUARD_MODE",
          "OFFERED",
        ].includes(session.state)
      )
        send({ type: "session.close_voice" });
      session = fresh();
      closing = undefined;
      signals = frame = lastLocation = undefined;
      locationAt = silenceAt = Infinity;
      seenTurns.clear();
      lastUser = lastAgent = undefined;
      for (const finish of waitingForEndTranscript) finish();
      publish();
      onTransition();
    },
    socket(ready: boolean) {
      socketReady = ready;
      // The next socket must report whether its voice transport is alive.
      voiceReady = false;
      if (!ready) {
        if (closing) closing.sent = false;
        drop();
      }
    },
    voice(message: VoiceStateMessage) {
      voiceReady =
        message.state === "listening" || message.state === "speaking";
      if (message.state === "ended") {
        if (
          message.reason === "user_request" ||
          message.reason === "safe_arrival"
        )
          end(message.reason);
        else drop();
        if (session.state === "OFFERED") transition("GUARD_MODE");
      }
      if (voiceReady) {
        publishVoiceClosure();
        reconnect(Date.now());
        offer();
      }
    },
    endFromTool(reason: EndReason) {
      const sessionId = session.sessionId;
      const authorized = () =>
        lastUser &&
        Date.now() - lastUser.at <= END_TRANSCRIPT_MAX_AGE_MS &&
        confirmsEnd(lastUser.text, reason, endPhrase());
      const finishEnd = () => endWithFarewell(reason);
      if (authorized()) return Promise.resolve(finishEnd());
      // The patterns missed it: ask whether her words mean the same.
      async function inOtherWords() {
        const said = lastUser;
        if (
          !classifyEnd ||
          !said ||
          Date.now() - said.at > END_TRANSCRIPT_MAX_AGE_MS
        )
          return false;
        const meant = await classifyEnd(
          said.text,
          reason,
          AbortSignal.timeout(CLASSIFY_TIMEOUT_MS + 500),
        ).catch(() => false);
        return meant && session.sessionId === sessionId && finishEnd();
      }
      // A provider can invoke a tool before it commits the same speech turn.
      return new Promise<boolean>((resolve) => {
        function finish() {
          clearTimeout(timer);
          waitingForEndTranscript.delete(finish);
          if (session.sessionId !== sessionId) return resolve(false);
          if (authorized()) return resolve(finishEnd());
          void inOtherWords().then(resolve);
        }
        const timer = setTimeout(finish, END_TRANSCRIPT_WAIT_MS);
        waitingForEndTranscript.add(finish);
      });
    },
    transcript(turnId: string, text: string, live?: LiveTurn) {
      if (!text.trim() || seenTurns.has(turnId)) return;
      seenTurns.add(turnId);
      if (seenTurns.size > 256) {
        const oldest = seenTurns.values().next();
        if (!oldest.done) seenTurns.delete(oldest.value);
      }
      lastUser = { text, at: Date.now() };
      if (live) {
        if (isCompanionActive(session.state)) resetSilence();
        return interpretLiveTurn(text, live);
      }
      if (
        !closing &&
        voiceReady &&
        confirmsEnd(text, "user_request", endPhrase())
      ) {
        endWithFarewell("user_request");
      } else if (
        !closing &&
        voiceReady &&
        session.onPhone &&
        (isCompanionActive(session.state) ||
          ["ESCALATING", "RESOLVED"].includes(session.state)) &&
        arrivalConfirmed(text, nearElevator())
      ) {
        endWithFarewell("safe_arrival");
      } else if (isCompanionActive(session.state)) resetSilence();
      else if (session.state === "OFFERED") replyToOffer(text);
      for (const finish of waitingForEndTranscript) finish();
    },
    alertFriends(
      trigger: "code_phrase" | "explicit_request",
      firstName?: string,
    ) {
      if (!socketReady || !voiceReady) return false;
      if (session.state === "RESOLVED") {
        // An earlier alert was answered, but the call is still live: the
        // secret phrase must work again, so the walk reopens.
        session.endedAt = undefined;
        session.startedAt = undefined;
      } else if (session.endedAt !== undefined) return false;
      start();
      reportLocation(Date.now());
      if (firstName === undefined)
        safety.alertFriends(session.sessionId, trigger);
      else safety.alertFriends(session.sessionId, trigger, firstName);
      return true;
    },
    /**
     * A warning or its correction is conversation: the silence check-in
     * starts counting again, so it never crowds out what Mara just said.
     */
    noticed() {
      if (isCompanionActive(session.state)) resetSilence();
    },
    escalate() {
      if (session.startedAt !== undefined && session.endedAt === undefined)
        transition("ESCALATING");
    },
    resolve(reason: "contact_acknowledged" | "unanswered") {
      if (session.state !== "ESCALATING") return false;
      finish("RESOLVED", reason);
      return true;
    },
    tick(now = Date.now()) {
      if (session.state === "ESCALATING") {
        if (now >= locationAt) reportLocation(now);
        return;
      }
      if (!isCompanionActive(session.state)) return;
      if (now >= locationAt) reportLocation(now);
      if (now < silenceAt || !voiceReady) return;
      if (checkIns === 2) {
        silenceAt = Infinity;
        reportLocation(now);
        safety.silenceUnanswered(session.sessionId);
      } else {
        const attempt = checkIns === 0 ? 1 : 2;
        checkIns = attempt;
        announce({ type: "silence_check_in", attempt });
        silenceAt = now + SILENCE_INTERVAL_MS;
      }
    },
  };
}
