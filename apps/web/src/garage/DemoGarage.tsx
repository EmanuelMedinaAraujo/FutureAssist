import {
  type Direction,
  directions,
  isCompanionActive,
  type VehicleSettings,
} from "@night-companion/shared";
import { useState } from "react";
import { scenarios } from "./player";
import type { GarageControls } from "./useGarage";

const hours = Array.from({ length: 24 }, (_, hour) => hour);

export function DemoGarage({ garage }: { garage: GarageControls }) {
  const { player, update, send } = garage,
    s = player.signals;
  const [direction, setDirection] = useState<Direction>("behind_left"),
    [speed, setSpeed] = useState(1.6);
  const set = (patch: Partial<VehicleSettings>) =>
    send({ type: "vehicle.set", patch });
  const free = player.mode === "free";
  return (
    <div className="garage-controls">
      <section>
        <h3>Scenario player</h3>
        <label className="select-line">
          Timeline
          <select
            aria-label="Timeline"
            value={free ? "free" : player.scenario.id}
            onChange={(e) =>
              update(() => {
                if (e.target.value === "free") player.enterFreeWalk();
                else player.reset(e.target.value, "scenario");
              })
            }
          >
            {scenarios.map((x) => (
              <option key={x.id} value={x.id}>
                {x.id} · {x.title}
              </option>
            ))}
            <option value="free">Free walk · WASD</option>
          </select>
        </label>
        <div className="play-controls">
          <button type="button" onClick={() => update(() => player.toggle())}>
            {player.playing ? "Pause" : "Play"}
          </button>
          <button
            type="button"
            onClick={() =>
              update(() => {
                player.reset();
                if (!free) player.toggle();
              })
            }
          >
            Restart
          </button>
          <label>
            Speed{" "}
            <select
              aria-label="Playback speed"
              value={player.speed}
              onChange={(e) =>
                update(() => {
                  player.speed = Number(e.target.value);
                })
              }
            >
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
          </label>
        </div>
        {!free && (
          <div className="timeline-progress">
            <progress value={player.time} max={player.scenario.duration} />
            <span>
              {Math.floor(player.time)} / {player.scenario.duration} s
            </span>
          </div>
        )}
        {free && (
          <p>Close controls and focus the garage view to walk with WASD.</p>
        )}
        {player.scenario.id === "S3" && !free && (
          <button
            type="button"
            onClick={() => send({ type: "simulation.deterrent" })}
          >
            Preview lights &amp; horn
          </button>
        )}
        <button
          type="button"
          disabled={!isCompanionActive(player.sessionState)}
          onClick={() => send({ type: "simulation.drop" })}
        >
          Simulate phone dying
        </button>
        {player.latestEvent && (
          <p role="status" className="latest-event">
            {player.latestEvent}
          </p>
        )}
      </section>
      <section>
        <h3>Vehicle signals</h3>
        <div className="signal-grid">
          <label>
            Gear
            <select
              value={s.gear}
              onChange={(e) =>
                set({ gear: e.target.value as VehicleSettings["gear"] })
              }
            >
              {["P", "D", "R"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            Location
            <select
              value={s.location}
              onChange={(e) =>
                set({ location: e.target.value as VehicleSettings["location"] })
              }
            >
              {["garage", "street", "remote"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            Hour
            <select
              value={s.hour}
              onChange={(e) => set({ hour: Number(e.target.value) })}
            >
              {hours.map((n) => (
                <option key={n} value={n}>
                  {String(n).padStart(2, "0")}:00
                </option>
              ))}
            </select>
          </label>
          <label>
            Inside
            <select
              value={s.interiorOccupancy}
              onChange={(e) =>
                set({ interiorOccupancy: Number(e.target.value) })
              }
            >
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="lux-range">
          Ambient light{" "}
          <input
            type="range"
            min="0"
            max="200"
            value={s.ambientLux}
            onChange={(e) => set({ ambientLux: Number(e.target.value) })}
          />
          {s.ambientLux} lx
        </label>
        <div className="checks">
          {(["ignition", "headlights", "locked", "driverDoor"] as const).map(
            (field, i) => (
              <label key={field}>
                <input
                  type="checkbox"
                  checked={
                    field === "driverDoor" ? s.driverDoor === "open" : s[field]
                  }
                  onChange={(e) =>
                    set(
                      field === "driverDoor"
                        ? { driverDoor: e.target.checked ? "open" : "closed" }
                        : { [field]: e.target.checked },
                    )
                  }
                />
                {["Ignition", "Headlights", "Locked", "Door open"][i]}
              </label>
            ),
          )}
        </div>
        {(s.horn || s.flashing) && (
          <p role="status">
            {[s.horn && "Horn active", s.flashing && "Lights flashing"]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
      </section>
      <section>
        <h3>Spawn pedestrian</h3>
        <div className="signal-grid">
          <label>
            Direction
            <select
              value={direction}
              onChange={(e) => setDirection(e.target.value as Direction)}
            >
              {directions.map((d) => (
                <option value={d} key={d}>
                  {d.replace("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <label>
            Walk speed
            <select
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
            >
              {[0.8, 1.6, 2.4, 3.2].map((n) => (
                <option key={n} value={n}>
                  {n} m/s
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          type="button"
          onClick={() => update(() => player.spawn(direction, speed))}
          disabled={player.world.people.length >= 24}
        >
          Add pedestrian
        </button>
      </section>
      <section>
        <h3>Live perception</h3>
        {player.detections.length ? (
          <ul className="detection-list">
            {player.detections.map((d) => (
              <li key={d.trackId + d.camera}>
                <b>
                  {d.trackId} · {d.camera}
                </b>
                <span>
                  {d.distance_m} m · {d.direction.replace("_", " ")}
                  {d.approaching ? " ↗" : d.receding ? " ↘" : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No people in camera range.</p>
        )}
      </section>
      <h3>Voice events</h3>
    </div>
  );
}
