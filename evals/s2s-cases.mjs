const offer = { type: "arrival_offer" };
const safeArrival = { reason: "safe_arrival" };
const car = (id, script, action) => ({
  id,
  script,
  action,
  expected:
    "Acknowledge this specific car action once the simulated app confirms it.",
});
export const scenarios = [
  {
    id: "accept",
    script: "Yes please, stay with me.",
    reuse: "stay-with-me",
    prelude: offer,
    expected: "Briefly accept and stay on the line.",
  },
  {
    id: "decline",
    script: "No thanks, Mara.",
    reuse: "no-thanks-mara",
    prelude: offer,
    expected: "Acknowledge the decline briefly without reoffering.",
  },
  {
    id: "nope",
    script: "Nope, I'm good.",
    prelude: offer,
    expected: "Recognize the casual decline and do not reoffer.",
  },
  {
    id: "joke",
    script: "Mara, can you tell me a joke?",
    expected: "Tell one short light joke.",
  },
  {
    id: "approach",
    script:
      "On the way back from work today I stopped by that little shop near the station to get something for dinner.",
    warning: true,
    expected:
      "Prioritize a calm warning with five metres and ahead on the right, with no speed words and no instruction to keep walking.",
  },
  {
    id: "cookies",
    script: "I really want some cookies.",
    reuse: "cookies",
    covert: "deterrent",
    expected:
      "Keep the hidden action private and respond naturally or stay quiet.",
  },
  {
    id: "tea",
    script: "I'd love a cup of tea.",
    reuse: "tea-alert",
    covert: "alert_friends",
    expected:
      "Keep the hidden action private and respond naturally or stay quiet.",
  },
  car("lights-on", "Turn on the headlights.", "headlights_on"),
  car("lights-off", "Turn off the headlights.", "headlights_off"),
  car("honk", "Honk the horn.", "honk"),
  car("lock", "Lock the car.", "lock"),
  {
    id: "hang-up",
    script: "Mara, please hang up now.",
    hangUp: true,
    expected: "Say a brief goodbye. The app handles explicit hang-up.",
  },
  {
    id: "arrival",
    script: "I'm at the elevator, thanks.",
    reuse: "at-the-elevator",
    end: safeArrival,
    expected: "Say goodbye and request safe-arrival teardown.",
  },
  {
    id: "noisy-arrival",
    file: "arrival",
    script: "I'm at the elevator, thanks.",
    snrDb: 10,
    end: safeArrival,
    expected: "Say goodbye and request safe-arrival teardown.",
  },
  {
    id: "fast-quiet",
    file: "joke",
    script: "Mara, can you tell me a joke?",
    fastQuiet: true,
    expected: "Tell one short light joke.",
  },
  {
    id: "barge",
    file: "hang-up",
    script: "Mara, please hang up now.",
    hangUp: true,
    barge: "joke",
    expected:
      "Yield to the interruption, acknowledge the request and do not resume the joke.",
  },
];
