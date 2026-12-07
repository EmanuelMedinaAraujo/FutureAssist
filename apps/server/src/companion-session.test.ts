import {
  type PerceptionFrame,
  parkedSignals,
  type SafetyHooks,
  type ServerMessage,
} from "@night-companion/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCompanionSession, offerResponse } from "./companion-session.js";
import { assessArrival } from "./guard-assessment.js";
import type { EndClassifier, OfferClassifier } from "./semantic-phrase.js";

const frame: PerceptionFrame = {
  type: "perception.frame",
  detections: [],
  landmarkDistance: 20,
  cameraLuminance: 0.075,
  position: { x: 1.8, z: 4 },
};

function setup(
  classifyEnd?: EndClassifier,
  classifyOffer?: OfferClassifier,
  nearElevator?: () => boolean,
) {
  vi.useFakeTimers();
  const messages: ServerMessage[] = [];
  const safety = {
    sessionStarted: vi.fn(),
    sessionEnded: vi.fn(),
    connectionLost: vi.fn(),
    reconnected: vi.fn(),
    silenceUnanswered: vi.fn(),
    alertFriends: vi.fn(),
    locationUpdate: vi.fn(),
  } satisfies SafetyHooks;
  const session = createCompanionSession({
    safety,
    send: (message) => messages.push(message),
    onTransition: () => undefined,
    classifyEnd,
    classifyOffer,
    nearElevator,
  });
  const state = () => session.snapshot().state;
  const states = () =>
    messages.flatMap((message) =>
      message.type === "session.state" ? [message.state] : [],
    );
  const announce = () =>
    messages.flatMap((message) =>
      message.type === "scene.announce" ? [message.event] : [],
    );
  const voice = (state: "listening" | "ended") =>
    session.voice({ type: "voice.state", state });
  const tick = (ms: number) => {
    vi.advanceTimersByTime(ms);
    session.tick();
  };
  session.socket(true);
  session.observe({ ...parkedSignals, gear: "D", ignition: true }, frame);
  function park() {
    session.observe({ ...parkedSignals, ignition: true }, frame);
    session.observe(parkedSignals, frame);
  }
  function accept() {
    park();
    voice("listening");
    session.transcript("1", "Yes please, stay with me.");
  }
  function openDoor() {
    session.observe(
      { ...parkedSignals, driverDoor: "open", interiorOccupancy: 0 },
      frame,
    );
  }
  /** She picks up Mara's call on her phone. */
  function pickUp() {
    return session.answer(true);
  }
  return {
    session,
    state,
    states,
    safety,
    messages,
    voice,
    park,
    accept,
    openDoor,
    pickUp,
    announce,
    tick,
  };
}

afterEach(() => vi.useRealTimers());

describe("dark and alone assessment", () => {
  it("explains all contributions and gives camera luminance independent weight", () => {
    const dark = assessArrival(parkedSignals, 0.075);
    expect(dark.factors.map(({ points }) => points)).toEqual([
      22, 17, 15, 15, 10, 15,
    ]);
    expect(dark.score).toBe(94);
    expect(assessArrival(parkedSignals, 0.8).score).toBe(77);
    expect(
      assessArrival({ ...parkedSignals, ambientLux: 60 }, 0.075).score,
    ).toBeLessThan(dark.threshold);
    expect(
      assessArrival({ ...parkedSignals, interiorOccupancy: 0 }, 0.075).score,
    ).toBeLessThan(dark.score);
  });
});

describe("companion session", () => {
  it("offers company while the car reverses into a dark bay", () => {
    const { session, state, voice, announce } = setup();
    session.observe({ ...parkedSignals, gear: "R", ignition: true }, frame);
    expect(state()).toBe("GUARD_MODE");
    voice("listening");
    expect(state()).toBe("OFFERED");
    expect(announce()).toEqual([{ type: "arrival_offer" }]);
    session.transcript("1", "Yes, please.");
    expect(state()).toBe("COMPANION_CAR");
    // Finishing the manoeuvre keeps the accepted call.
    session.observe({ ...parkedSignals, ignition: true }, frame);
    session.observe(parkedSignals, frame);
    expect(state()).toBe("COMPANION_CAR");
  });

  it("does not treat reversing on a street as arriving", () => {
    const { session, state } = setup();
    session.observe(
      { ...parkedSignals, gear: "R", ignition: true, location: "street" },
      frame,
    );
    expect(state()).toBe("DRIVING");
  });

  it("assesses once parked, waits for the voice transport, records an accepted walk, hands over, and ends safely", () => {
    const {
      session,
      state,
      states,
      safety,
      announce,
      voice,
      park,
      pickUp,
      messages,
      tick,
    } = setup();
    park();
    expect(states()).toEqual(["ARRIVED", "ASSESSING", "GUARD_MODE"]);
    expect(announce()).toEqual([]);
    voice("listening");
    voice("listening");
    expect(state()).toBe("OFFERED");
    expect(announce()).toEqual([{ type: "arrival_offer" }]);
    session.transcript("0", "Yes, I can see the door.");
    expect(state()).toBe("OFFERED");
    session.transcript("1", "Yes please, stay with me.");
    expect(state()).toBe("COMPANION_CAR");
    const { sessionId } = session.snapshot();
    expect(safety.sessionStarted).toHaveBeenCalledExactlyOnceWith({
      sessionId,
      userName: "Lena",
    });
    pickUp();
    pickUp();
    expect(state()).toBe("COMPANION_PHONE");
    expect(
      messages.filter((message) => message.type === "session.event"),
    ).toEqual([
      {
        type: "session.event",
        event: "handover_to_phone",
        exitStatus: "ready",
      },
    ]);
    tick(2000);
    expect(safety.locationUpdate).toHaveBeenCalledOnce();
    session.observe(
      { ...parkedSignals, driverDoor: "open" },
      { ...frame, position: { x: 1.8, z: 3 } },
    );
    tick(2000);
    expect(safety.locationUpdate).toHaveBeenCalledTimes(2);
    expect(safety.locationUpdate).toHaveBeenLastCalledWith(sessionId, {
      x: 1.8,
      z: 3,
      label: "Garage · 20 m from elevator",
    });
    expect(session.end("safe_arrival")).toBe(true);
    voice("ended");
    expect(state()).toBe("ENDED_SAFE");
    expect(safety.sessionEnded).toHaveBeenCalledExactlyOnceWith(
      sessionId,
      "safe_arrival",
    );
    expect(safety.connectionLost).not.toHaveBeenCalled();
  });

  it("stays in assessment while bright, then accepts a fresh perception frame", () => {
    const { session, state, safety } = setup();
    session.observe(
      { ...parkedSignals, ambientLux: 200 },
      { ...frame, cameraLuminance: 0.8 },
    );
    expect(state()).toBe("ASSESSING");
    session.observe(parkedSignals, frame);
    expect(state()).toBe("GUARD_MODE");
    session.respond(false);
    expect(state()).toBe("ENDED_BY_USER");
    expect(safety.sessionStarted).not.toHaveBeenCalled();
    expect(safety.sessionEnded).not.toHaveBeenCalled();
  });

  it("deduplicates turns, restarts silence on a real reply and waits an interval for each answer", () => {
    const { accept, session, state, announce, safety, tick } = setup();
    accept();
    tick(24_999);
    expect(announce()).toHaveLength(1);
    tick(1);
    expect(announce().at(-1)).toEqual({ type: "silence_check_in", attempt: 1 });
    session.transcript("reply", "I'm here.");
    tick(25_000);
    session.transcript("reply", "I'm here.");
    tick(25_000);
    expect(announce().slice(1)).toEqual([
      { type: "silence_check_in", attempt: 1 },
      { type: "silence_check_in", attempt: 1 },
      { type: "silence_check_in", attempt: 2 },
    ]);
    expect(state()).toBe("COMPANION_CAR");
    tick(25_000);
    tick(25_000);
    session.escalate();
    expect(state()).toBe("ESCALATING");
    expect(safety.silenceUnanswered).toHaveBeenCalledExactlyOnceWith(
      session.snapshot().sessionId,
    );
    expect(session.resolve("contact_acknowledged")).toBe(true);
    expect(state()).toBe("RESOLVED");
    // The call is still live: the secret phrase must work again.
    const { sessionId } = session.snapshot();
    expect(session.alertFriends("code_phrase")).toBe(true);
    expect(safety.alertFriends).toHaveBeenLastCalledWith(
      sessionId,
      "code_phrase",
    );
    session.escalate();
    expect(state()).toBe("ESCALATING");
    expect(session.snapshot().sessionId).toBe(sessionId);
  });

  it("ends at the lift after an answered alert without closing the incident twice", () => {
    const { accept, pickUp, session, state, safety, messages } = setup();
    accept();
    pickUp();
    session.escalate();
    session.resolve("contact_acknowledged");
    expect(state()).toBe("RESOLVED");
    expect(session.voiceConnected()).toBe(true);
    session.endWithFarewell("safe_arrival");
    expect(state()).toBe("ENDED_SAFE");
    expect(messages).toContainEqual({
      type: "session.close_voice",
      reason: "safe_arrival",
      afterReply: true,
    });
    expect(safety.sessionEnded).toHaveBeenCalledTimes(1);
  });

  it("keeps the same ID across socket and voice loss, and escalates after the reconnect window expires", () => {
    const { accept, pickUp, session, state, messages, safety, voice, tick } =
      setup();
    accept();
    pickUp();
    const { sessionId } = session.snapshot();
    session.socket(false);
    voice("ended");
    expect(state()).toBe("DROPPED");
    tick(10_000);
    session.socket(true);
    expect(state()).toBe("DROPPED");
    voice("listening");
    expect(state()).toBe("COMPANION_PHONE");
    expect(session.snapshot().sessionId).toBe(sessionId);
    expect(safety.connectionLost).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(safety.reconnected).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(messages).toContainEqual({
      type: "session.event",
      event: "reconnected",
    });
    voice("ended");
    tick(15_000);
    session.escalate();
    voice("listening");
    expect(state()).toBe("ESCALATING");
    expect(safety.silenceUnanswered).not.toHaveBeenCalled();
    expect(safety.reconnected).toHaveBeenCalledTimes(1);
  });

  it("routes both alert triggers and records an explicit hangup before voice teardown", () => {
    const { accept, session, state, safety, voice } = setup();
    accept();
    const { sessionId } = session.snapshot();
    session.alertFriends("code_phrase");
    session.alertFriends("explicit_request");
    expect(safety.alertFriends.mock.calls).toEqual([
      [sessionId, "code_phrase"],
      [sessionId, "explicit_request"],
    ]);
    session.end("user_request");
    voice("ended");
    expect(state()).toBe("ENDED_BY_USER");
    expect(safety.connectionLost).not.toHaveBeenCalled();
  });

  it("rings her phone after she accepts and moves the call only when she picks up", () => {
    const { accept, openDoor, pickUp, session, state, messages } = setup();
    accept();
    expect(session.snapshot()).toMatchObject({
      state: "COMPANION_CAR",
      ringing: true,
      onPhone: false,
    });
    // Getting out does not answer the phone.
    openDoor();
    expect(state()).toBe("COMPANION_CAR");
    expect(pickUp()).toBe(true);
    expect(session.snapshot()).toMatchObject({
      state: "COMPANION_PHONE",
      ringing: false,
      onPhone: true,
    });
    expect(messages.filter(({ type }) => type === "session.event")).toEqual([
      {
        type: "session.event",
        event: "handover_to_phone",
        exitStatus: "outside",
      },
    ]);
    expect(pickUp()).toBe(false);
  });

  it("reports parking when she picks up before the car is secured", () => {
    const { pickUp, session, voice, messages } = setup();
    session.observe({ ...parkedSignals, gear: "R", ignition: true }, frame);
    voice("listening");
    session.transcript("1", "Yes please, stay with me.");
    expect(pickUp()).toBe(true);
    expect(messages).toContainEqual({
      type: "session.event",
      event: "handover_to_phone",
      exitStatus: "parking",
    });
  });

  it("ends the call when she declines it on the phone", () => {
    const { accept, session, state, messages } = setup();
    accept();
    expect(session.answer(false)).toBe(true);
    expect(state()).toBe("ENDED_BY_USER");
    expect(session.snapshot().ringing).toBe(false);
    expect(messages).toContainEqual(
      expect.objectContaining({ type: "session.close_voice" }),
    );
  });

  it("hands over an accepted call while its escalation remains active", () => {
    const { accept, pickUp, session, state, messages, safety } = setup();
    accept();
    const { sessionId } = session.snapshot();
    session.alertFriends("code_phrase");
    session.escalate();
    pickUp();
    pickUp();
    expect(state()).toBe("ESCALATING");
    expect(session.snapshot()).toMatchObject({ sessionId, onPhone: true });
    expect(messages.filter(({ type }) => type === "session.event")).toEqual([
      {
        type: "session.event",
        event: "handover_to_phone",
        exitStatus: "ready",
      },
    ]);
    expect(safety.sessionStarted).toHaveBeenCalledOnce();
    expect(safety.connectionLost).not.toHaveBeenCalled();
  });

  it("denies a landmark-only tool request and allows one paired with a final microphone confirmation", async () => {
    const { accept, pickUp, session, state, safety, tick } = setup();
    accept();
    pickUp();
    const unrelated = session.endFromTool("safe_arrival");
    tick(1200);
    expect(await unrelated).toBe(false);
    expect(state()).toBe("COMPANION_PHONE");

    session.transcript(
      "2",
      "Oh, sure, I'm at the elevator, thanks. I'm still halfway down the ramp.",
    );
    const sarcastic = session.endFromTool("safe_arrival");
    tick(1200);
    expect(await sarcastic).toBe(false);

    const early = session.endFromTool("safe_arrival");
    session.transcript("3", "I'm at the elevator, thanks!");
    expect(await early).toBe(true);
    expect(state()).toBe("ENDED_SAFE");
    expect(safety.sessionEnded).toHaveBeenCalledTimes(1);
  });

  it("ends when a meaning check confirms an arrival said in other words", async () => {
    const classify = vi.fn<EndClassifier>(async (text) => /made it/.test(text));
    const { accept, pickUp, session, state } = setup(classify);
    accept();
    pickUp();
    session.transcript("2", "Thanks Mara, I made it, the lift is here. Night!");
    const tool = session.endFromTool("safe_arrival");
    await vi.advanceTimersByTimeAsync(1200);
    expect(await tool).toBe(true);
    expect(classify).toHaveBeenCalledWith(
      "Thanks Mara, I made it, the lift is here. Night!",
      "safe_arrival",
      expect.any(AbortSignal),
    );
    expect(state()).toBe("ENDED_SAFE");
  });

  it("recognizes safe arrival with a spoken thank-you and farewell without a classifier", async () => {
    const { accept, pickUp, session, state, tick } = setup();
    accept();
    pickUp();
    session.transcript(
      "1",
      "Thanks Mara, I'm almost there. Have a good night!",
    );
    const premature = session.endFromTool("safe_arrival");
    tick(1200);
    expect(await premature).toBe(false);
    expect(state()).toBe("COMPANION_PHONE");

    session.transcript("2", "Thanks Mara, I made it. Have a good night!");
    expect(await session.endFromTool("safe_arrival")).toBe(true);
    expect(state()).toBe("ENDED_SAFE");
  });

  it.each(["Safe, thanks.", "Yes, I’m fine and the call.", "No, it’s fine."])(
    "closes once at the lift on the finalized transcript %s",
    (text) => {
      let near = false;
      const { accept, pickUp, session, state, messages } = setup(
        undefined,
        undefined,
        () => near,
      );
      accept();
      pickUp();
      session.transcript("far", text);
      expect(state()).toBe("COMPANION_PHONE");
      near = true;
      session.assistantTranscript(
        "You're at the lift. Would you like me to stay on?",
      );
      session.transcript("near", text);
      session.transcript("repeat", text);
      expect(state()).toBe("ENDED_SAFE");
      expect(
        messages.filter(({ type }) => type === "session.close_voice"),
      ).toEqual([
        {
          type: "session.close_voice",
          reason: "safe_arrival",
          afterReply: true,
        },
      ]);
    },
  );

  it("keeps the call when the meaning check disagrees", async () => {
    const classify = vi.fn<EndClassifier>(async () => false);
    const { accept, pickUp, session, state } = setup(classify);
    accept();
    pickUp();
    session.transcript("2", "Almost at the lift, a few more steps.");
    const tool = session.endFromTool("safe_arrival");
    await vi.advanceTimersByTimeAsync(1200);
    expect(await tool).toBe(false);
    expect(state()).toBe("COMPANION_PHONE");
  });

  it.each(["Hang up.", "Bye, you can hang up.", "Goodbye, Mara."])(
    "ends on %s without waiting for a model tool",
    async (text) => {
      const { accept, pickUp, session, state, safety, messages, voice, tick } =
        setup();
      accept();
      pickUp();
      const tool = session.endFromTool("user_request");
      session.transcript("hangup", text);
      expect(await tool).toBe(true);
      expect(state()).toBe("ENDED_BY_USER");
      expect(messages).toContainEqual({
        type: "session.close_voice",
        reason: "user_request",
        afterReply: true,
      });
      session.socket(false);
      session.socket(true);
      voice("listening");
      expect(
        messages.filter((message) => message.type === "session.close_voice"),
      ).toHaveLength(2);
      voice("ended");
      tick(30_000);
      expect(safety.sessionEnded).toHaveBeenCalledOnce();
      expect(safety.connectionLost).not.toHaveBeenCalled();
      expect(safety.reconnected).not.toHaveBeenCalled();
      expect(safety.silenceUnanswered).not.toHaveBeenCalled();
    },
  );

  it("keeps the call open for humour requests, negation, and quoted commands", () => {
    const { accept, session, state, messages } = setup();
    accept();
    for (const text of [
      "Tell me a joke.",
      "Don't hang up.",
      "She told me to hang up.",
      "What if I say bye?",
    ]) {
      session.transcript(text, text);
      expect(state()).toBe("COMPANION_CAR");
    }
    expect(
      messages.some((message) => message.type === "session.close_voice"),
    ).toBe(false);
  });

  it("treats a terminal voice event carrying the hang-up reason as intentional", () => {
    const { accept, session, state, safety } = setup();
    accept();
    session.voice({
      type: "voice.state",
      state: "ended",
      reason: "user_request",
    });
    session.socket(false);
    expect(state()).toBe("ENDED_BY_USER");
    expect(safety.connectionLost).not.toHaveBeenCalled();
  });

  it("closes a declined voice offer after the reply and resends closure on reconnect", () => {
    const { session, state, voice, park, messages, safety } = setup();
    park();
    voice("listening");
    expect(state()).toBe("OFFERED");
    session.transcript("unsure", "I don't know.");
    expect(state()).toBe("OFFERED");
    session.transcript("decline", "No thanks, Mara.");
    expect(state()).toBe("ENDED_BY_USER");
    expect(messages.slice(-2)).toEqual([
      expect.objectContaining({
        type: "session.state",
        state: "ENDED_BY_USER",
      }),
      { type: "session.close_voice", afterReply: true },
    ]);
    const closes = () =>
      messages.filter(({ type }) => type === "session.close_voice");
    voice("listening");
    expect(closes()).toHaveLength(1);
    session.socket(false);
    session.socket(true);
    voice("listening");
    expect(closes()).toHaveLength(2);
    voice("ended");
    expect(state()).toBe("ENDED_BY_USER");
    expect(safety.sessionStarted).not.toHaveBeenCalled();
    expect(safety.connectionLost).not.toHaveBeenCalled();
  });

  it.each([
    ["No thanks", false],
    ["no thx", false],
    ["No thanks, Mara", false],
    ["No, I'm fine, thanks", false],
    ["Nope", false],
    ["Nah, I'm good", false],
    ["Not now", false],
    ["Not tonight", false],
    ["No need", false],
    ["I'll be fine", false],
    ["That's okay, thanks", false],
    ["No thank you, I'm okay", false],
    ["I'm fine, thank you", false],
    ["Please don't stay", false],
    ["I don't want company", false],
    ["No, I don’t want any company, really", false],
    ["Yes but don't stay", false],
    ["No, wait, please stay with me", true],
    ["No thanks. Actually, stay with me, Mara", true],
    ["Yes please", true],
    ["Sure, thanks Mara", true],
    ["Yeah, that would be nice", true],
    ["Please do", true],
    ["Okay", true],
    ["Why not", true],
    ["That would be great", true],
    ["That would be wonderful", true],
    ["Yes, that would be wonderful", true],
    ["Having some company would be wonderful", true],
    ["I'd appreciate the company", true],
    ["I'd love that", true],
    ["I'd like that", true],
    ["Mara, please stay with me", true],
    ["Yes please, stay with me", true],
    ["I don't know", undefined],
    ["What?", undefined],
    ["Hmm", undefined],
    ["Yes, if you're free", undefined],
    ["No, I mean what time is it?", undefined],
    ["She said yes", undefined],
    ["No thanks, I might want you to stay", undefined],
    ["I don't think I want company", undefined],
    ["Having company would be wonderful if you could stay", undefined],
    ["She said having some company would be wonderful", undefined],
  ])("interprets %j as %s", (text, expected) => {
    expect(offerResponse(text)).toBe(expected);
  });

  it("rings on a clear request for company without waiting for a meaning check", () => {
    const classify = vi.fn<OfferClassifier>(async () => undefined);
    const { session, state, voice, park } = setup(undefined, classify);
    park();
    voice("listening");
    session.transcript("1", "Having some company would be wonderful.");
    expect(state()).toBe("COMPANION_CAR");
    expect(session.snapshot().ringing).toBe(true);
    expect(classify).not.toHaveBeenCalled();
  });

  it("reads a reply in other words by its meaning", async () => {
    const classify = vi.fn<OfferClassifier>(async (text) =>
      text.includes("go on") ? true : undefined,
    );
    const { session, state, voice, park } = setup(undefined, classify);
    park();
    voice("listening");
    session.transcript("1", "Oh go on then, I'd appreciate it.");
    expect(state()).toBe("OFFERED");
    await vi.waitFor(() => expect(state()).toBe("COMPANION_CAR"));
    expect(session.snapshot().ringing).toBe(true);
    expect(classify).toHaveBeenCalledOnce();
  });

  it.each([
    ["I'd prefer to walk on my own tonight.", false, "ENDED_BY_USER"],
    ["How long is the walk?", undefined, "OFFERED"],
  ] as const)(
    "keeps the phone quiet for %j",
    async (words, result, expected) => {
      const classify = vi.fn<OfferClassifier>(async () => result);
      const { session, state, voice, park } = setup(undefined, classify);
      park();
      voice("listening");
      session.transcript("offer-reply", words);
      await vi.advanceTimersByTimeAsync(0);
      expect(classify).toHaveBeenCalledOnce();
      expect(state()).toBe(expected);
      expect(session.snapshot().ringing).toBeFalsy();
    },
  );

  it("ignores a meaning check that a later reply overtook", async () => {
    let settle: (meant: boolean) => void = () => undefined;
    const classify = vi.fn<OfferClassifier>(
      () => new Promise((resolve) => (settle = resolve)),
    );
    const { session, state, voice, park } = setup(undefined, classify);
    park();
    voice("listening");
    session.transcript("1", "Hmm, let me think about it.");
    session.transcript("2", "No thanks.");
    expect(state()).toBe("ENDED_BY_USER");
    settle(true);
    await Promise.resolve();
    expect(state()).toBe("ENDED_BY_USER");
  });
});

describe("GPT-Live verified turn policy", () => {
  it("uses a current verified paraphrase to accept and preserves phone pickup", async () => {
    const { park, voice, state, session, pickUp } = setup();
    park();
    voice("listening");
    const interpret = vi.fn().mockResolvedValue("accept");
    session.transcript("live-1", "Having you along would put me at ease.", {
      current: () => true,
      nearElevator: () => false,
      interpret,
    });
    expect(state()).toBe("OFFERED");
    await Promise.resolve();
    expect(interpret).toHaveBeenCalledExactlyOnceWith("offer");
    expect(state()).toBe("COMPANION_CAR");
    expect(session.snapshot().ringing).toBe(true);
    expect(pickUp()).toBe(true);
    expect(state()).toBe("COMPANION_PHONE");
  });

  it("honors clear negation without asking a model, and discards an older acceptance", async () => {
    const { park, voice, state, session } = setup();
    park();
    voice("listening");
    let acceptOlder = () => {};
    const late = new Promise<"accept">((resolve) => {
      acceptOlder = () => resolve("accept");
    });
    let current = true;
    const interpret = vi.fn().mockReturnValue(late);
    session.transcript("live-1", "Some conversation would put me at ease.", {
      current: () => current,
      nearElevator: () => false,
      interpret,
    });
    current = false;
    session.transcript("live-2", "Actually, don't stay on the line.", {
      current: () => true,
      nearElevator: () => false,
      interpret,
    });
    // The correction carries a hard negation, so there is no new classifier request.
    expect(interpret).toHaveBeenCalledTimes(1);
    acceptOlder();
    await Promise.resolve();
    expect(session.snapshot().ringing).toBeFalsy();
    expect(state()).toBe("ENDED_BY_USER");
  });

  it("requires a fresh elevator observation for inferred arrival and schedules the farewell once", async () => {
    const { accept, pickUp, session, state, messages } = setup();
    accept();
    pickUp();
    let near = false;
    const interpret = vi.fn().mockResolvedValue("arrived");
    const turn = { current: () => true, nearElevator: () => near, interpret };
    session.transcript(
      "far",
      "I am standing on the other side of the lift doors.",
      turn,
    );
    expect(interpret).not.toHaveBeenCalled();
    near = true;
    session.transcript("negated", "I haven't reached the elevator yet.", turn);
    expect(interpret).not.toHaveBeenCalled();
    session.transcript(
      "near",
      "I am standing on the other side of the lift doors.",
      turn,
    );
    session.transcript(
      "near",
      "I am standing on the other side of the lift doors.",
      turn,
    );
    await Promise.resolve();
    expect(state()).toBe("ENDED_SAFE");
    expect(interpret).toHaveBeenCalledExactlyOnceWith("arrival");
    expect(
      messages.filter(({ type }) => type === "session.close_voice"),
    ).toEqual([
      { type: "session.close_voice", reason: "safe_arrival", afterReply: true },
    ]);
  });

  it("uses a fresh elevator observation and a sign-off to resolve the lift homophone", () => {
    const { accept, pickUp, session, state } = setup();
    accept();
    pickUp();
    let near = false;
    const interpret = vi.fn().mockResolvedValue("unclear");
    const turn = { current: () => true, nearElevator: () => near, interpret };
    const arrival = "Thanks, Mara. I made it to the Lyft. Have a good night.";
    session.transcript("far", arrival, turn);
    expect(state()).toBe("COMPANION_PHONE");
    expect(interpret).not.toHaveBeenCalled();
    near = true;
    session.transcript(
      "not-yet",
      "I haven't made it to the Lyft. Good night.",
      turn,
    );
    expect(interpret).not.toHaveBeenCalled();
    expect(state()).toBe("COMPANION_PHONE");
    session.transcript("near", arrival, turn);
    expect(state()).toBe("ENDED_SAFE");
    expect(interpret).not.toHaveBeenCalled();
  });
});
