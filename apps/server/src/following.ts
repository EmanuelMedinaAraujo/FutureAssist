import type { FollowingFrame, SimulationOutput } from "@night-companion/shared";

const MIN_TURNS = 3;
const MIN_SECONDS = 120;
const MIN_STEADY_SECONDS = 4;
const MAX_SAMPLE_INTERVAL = 2;
const MAX_GAP_VARIATION = 6;
const LANE_RESPONSE_SECONDS = 5;

type RearTrack = NonNullable<FollowingFrame["rear"]>;

function observeTrack(frame: FollowingFrame, rear: RearTrack) {
  return {
    id: rear.trackId,
    start: frame.seconds,
    initialTurns: frame.turns,
    stableSince: frame.seconds,
    minGap: rear.gap,
    maxGap: rear.gap,
    mirrored: false,
    pendingLane: undefined as { lane: number; until: number } | undefined,
  };
}

export function createFollowing(send: (message: SimulationOutput) => void) {
  let track: ReturnType<typeof observeTrack> | undefined;
  let previous: FollowingFrame | undefined;
  let warned: string | undefined;
  let detour: "available" | "accepted" | "escalated" | undefined;

  function acceptDetour() {
    if (detour !== "available" || !previous?.canReroute) return;
    detour = "accepted";
    send({ type: "following.detour" });
    send({
      type: "scene.context",
      context: { navigation: "staffed_petrol_station" },
    });
  }

  return {
    reset() {
      track = previous = warned = detour = undefined;
    },
    acceptDetour,
    transcript(text: string) {
      if (
        /^(?:yes[, ]+)?(?:please )?(?:take|use) the detour(?:[, ]+please)?[.!]?$/i.test(
          text.trim(),
        )
      )
        acceptDetour();
    },
    observe(frame: FollowingFrame) {
      const prior = previous;
      if (
        prior &&
        (frame.seconds <= prior.seconds || frame.turns < prior.turns)
      )
        return;
      previous = frame;
      const rear = frame.rear;
      if (
        warned &&
        frame.departedTrack === warned &&
        rear?.trackId !== warned
      ) {
        send({
          type: "scene.announce",
          urgency: "low",
          trackId: warned,
          event: { type: "following_vehicle_departed" },
        });
        warned = detour = undefined;
      }
      if (!rear || rear.gap < 8 || rear.gap > 55) {
        track = undefined;
        return;
      }
      if (
        !track ||
        track.id !== rear.trackId ||
        !prior ||
        frame.seconds - prior.seconds > MAX_SAMPLE_INTERVAL
      ) {
        track = observeTrack(frame, rear);
        return;
      }

      if (frame.lane !== prior.lane) {
        track.pendingLane =
          rear.lane === frame.lane
            ? undefined
            : {
                lane: frame.lane,
                until: frame.seconds + LANE_RESPONSE_SECONDS,
              };
      }
      if (track.pendingLane) {
        if (frame.seconds > track.pendingLane.until)
          track.pendingLane = undefined;
        else if (
          rear.lane === track.pendingLane.lane &&
          prior.rear?.lane !== rear.lane
        ) {
          track.mirrored = true;
          track.pendingLane = undefined;
        }
      }

      track.minGap = Math.min(track.minGap, rear.gap);
      track.maxGap = Math.max(track.maxGap, rear.gap);
      if (track.maxGap - track.minGap > MAX_GAP_VARIATION) {
        track.stableSince = frame.seconds;
        track.minGap = track.maxGap = rear.gap;
      }
      const turns = frame.turns - track.initialTurns;
      const sustained =
        turns >= MIN_TURNS || frame.seconds - track.start >= MIN_SECONDS;
      const steady = frame.seconds - track.stableSince >= MIN_STEADY_SECONDS;
      if (
        warned === track.id &&
        detour === "accepted" &&
        frame.detourTurns >= 1 &&
        steady
      ) {
        detour = "escalated";
        send({
          type: "scene.announce",
          urgency: "high",
          trackId: track.id,
          event: {
            type: "following_vehicle",
            turns,
            gap_m: Math.round(rear.gap),
            action: "offer_help",
          },
        });
      } else if (
        !warned &&
        frame.canReroute &&
        sustained &&
        steady &&
        track.mirrored
      ) {
        warned = track.id;
        detour = "available";
        send({
          type: "scene.announce",
          urgency: "medium",
          trackId: track.id,
          event: {
            type: "following_vehicle",
            turns,
            gap_m: Math.round(rear.gap),
            action: "lit_detour",
          },
        });
      }
    },
  };
}
