import { z } from "zod";
import type { AnnounceEvent, SceneContext, Urgency } from "./voice.js";

export const directions = [
  "ahead",
  "ahead_right",
  "right",
  "behind_right",
  "behind",
  "behind_left",
  "left",
  "ahead_left",
] as const;
export const cameras = ["front", "right", "rear", "left"] as const;

export const vehicleSettings = z.strictObject({
  gear: z.enum(["P", "D", "R"]),
  ignition: z.boolean(),
  driverDoor: z.enum(["open", "closed"]),
  headlights: z.boolean(),
  locked: z.boolean(),
  ambientLux: z.number().min(0).max(1000),
  hour: z.int().min(0).max(23),
  location: z.enum(["garage", "street", "remote"]),
  interiorOccupancy: z.int().min(0).max(5),
});
export type VehicleSettings = z.infer<typeof vehicleSettings>;
export interface VehicleSignals extends VehicleSettings {
  flashing: boolean;
  horn: boolean;
  exteriorPersonCount: number;
}
export const parkedSignals: VehicleSignals = {
  gear: "P",
  ignition: false,
  driverDoor: "closed",
  headlights: false,
  locked: false,
  ambientLux: 8,
  hour: 23,
  location: "garage",
  interiorOccupancy: 1,
  exteriorPersonCount: 0,
  flashing: false,
  horn: false,
};

const detection = z.object({
  trackId: z.string().min(1).max(40),
  camera: z.enum(cameras),
  distance: z.number().min(0).max(150),
  distance_m: z.int().min(0).max(150),
  direction: z.enum(directions),
  approaching: z.boolean(),
  receding: z.boolean(),
});
export type Detection = z.infer<typeof detection>;
const followingFrame = z.object({
  type: z.literal("following.frame"),
  seconds: z.number().min(0).max(3600),
  turns: z.int().min(0).max(100),
  canReroute: z.boolean(),
  detourTurns: z.int().min(0).max(100),
  lane: z.int().min(0).max(1),
  rear: z
    .object({
      trackId: z.string().min(1).max(40),
      gap: z.number().min(0).max(150),
      lane: z.int().min(0).max(1),
    })
    .nullable(),
  departedTrack: z.string().min(1).max(40).optional(),
});
export type FollowingFrame = z.infer<typeof followingFrame>;

export const simulationInput = z.discriminatedUnion("type", [
  followingFrame,
  z.object({ type: z.literal("following.accept_detour") }),
  z.object({ type: z.literal("simulation.reset") }),
  z.object({ type: z.literal("simulation.drop") }),
  z.object({ type: z.literal("simulation.deterrent") }),
  z.object({
    type: z.literal("vehicle.set"),
    patch: vehicleSettings.partial(),
  }),
  z.object({
    type: z.literal("perception.frame"),
    detections: z.array(detection).max(128),
    landmarkDistance: z.number().min(0).max(150),
    cameraLuminance: z.number().min(0).max(1).optional(),
    position: z
      .object({
        x: z.number().min(-30).max(30),
        z: z.number().min(-30).max(30),
      })
      .optional(),
  }),
]);
export type SimulationInput = z.infer<typeof simulationInput>;
export type PerceptionFrame = Extract<
  SimulationInput,
  { type: "perception.frame" }
>;
export type SimulationOutput =
  | { type: "vehicle.signals"; signals: VehicleSignals }
  | { type: "scene.context"; context: SceneContext }
  | {
      type: "scene.announce";
      event: AnnounceEvent;
      urgency: Urgency;
      trackId?: string;
    }
  | { type: "following.detour" }
  | { type: "session.drop" };
