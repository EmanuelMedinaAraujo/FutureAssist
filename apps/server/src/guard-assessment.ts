import type { GuardAssessment, VehicleSignals } from "@night-companion/shared";

const THRESHOLD = 76;
const clamp = (value: number) => Math.max(0, Math.min(1, value));

export function assessArrival(
  signals: VehicleSignals,
  luminance: number,
): GuardAssessment {
  const { ambientLux, hour, location, exteriorPersonCount, interiorOccupancy } =
    signals;
  const late = hour >= 20 || hour < 6;
  const factors = [
    {
      label: "Ambient light",
      value: `${ambientLux} lx`,
      weight: 25,
      fraction: clamp(1 - ambientLux / 60),
    },
    {
      label: "Camera light",
      value: `${Math.round(luminance * 100)}%`,
      weight: 20,
      fraction: clamp(1 - luminance / 0.45),
    },
    {
      label: "Local time",
      value: `${String(hour).padStart(2, "0")}:00`,
      weight: 15,
      fraction: Number(late),
    },
    {
      label: "Setting",
      value: { garage: "Garage", remote: "Remote", street: "Street" }[location],
      weight: 15,
      fraction: location === "street" ? 0 : 1,
    },
    {
      label: "People outside",
      value: String(exteriorPersonCount),
      weight: 10,
      fraction: clamp(1 - exteriorPersonCount / 3),
    },
    {
      label: "People inside",
      value: String(interiorOccupancy),
      weight: 15,
      fraction: Number(interiorOccupancy === 1),
    },
  ].map(({ fraction, weight, ...factor }) => ({
    ...factor,
    weight,
    points: Math.round(fraction * weight),
  }));
  return {
    score: factors.reduce((sum, factor) => sum + factor.points, 0),
    threshold: THRESHOLD,
    factors,
  };
}
