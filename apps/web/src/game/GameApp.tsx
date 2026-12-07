import type {
  CompanionSettings,
  SessionSnapshot,
} from "@night-companion/shared";
import { isCompanionActive } from "@night-companion/shared";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { FriendPhones, useFriendPhones } from "../safety/FriendPhones";
import { Settings } from "../safety/Settings";
import { useConnection } from "../useConnection";
import { DemoEvents } from "../voice/DemoEvents";
import { setTrackLookup } from "../voice/SceneAnnouncements";
import { useVoice } from "../voice/useVoice";
import { GameAudio } from "./audio";
import {
  cameraFor,
  enlargeShot,
  isCameraName,
  likelyCamera,
  takeAllShots,
  takeShot,
} from "./cameraShots";
import { FriendCall, useFriendCall } from "./FriendCall";
import { Game } from "./game";
import {
  KeyPrompt,
  Notifications,
  ParkAssist,
  Phone,
  Radar,
  Subtitles,
  VoiceRibbon,
} from "./Hud";
import { LoadingScreen } from "./LoadingScreen";
import "./game.css";

const GameScene = lazy(() =>
  import("./GameScene").then((m) => ({ default: m.GameScene })),
);

type Overlay = "none" | "pause" | "settings" | "friends" | "dev";

const MOVE_KEYS = new Set([
  "w",
  "a",
  "s",
  "d",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "shift",
]);

declare global {
  interface Window {
    __nightCompanion?: { game: Game; takeShot: typeof takeShot };
  }
}

export function GameApp({
  audio,
  onQuit,
  provider,
  voiceEnabled = true,
  microphone,
}: {
  audio: AudioContext | null;
  onQuit: () => void;
  provider: import("@night-companion/shared").VoiceProviderName;
  /** False after "Play without voice": the car still works, Mara stays off. */
  voiceEnabled?: boolean;
  microphone: { muted: boolean; toggleMute: () => void };
}) {
  const connection = useConnection(provider);
  const [game] = useState(() => new Game(connection.send));
  const voice = useVoice(
    connection,
    microphone,
    () =>
      connection.connected ? game.surroundings() : { status: "unavailable" },
    (requested) =>
      requested === "all"
        ? takeAllShots("asked")
        : takeShot(
            isCameraName(requested) ? requested : likelyCamera(game),
            "asked",
          ),
    audio,
  );
  const alerts = useFriendPhones(connection);
  // A friend's phone ringing splits the screen: the player answers as them.
  const friendCall = useFriendCall(alerts);
  const friendRef = useRef(friendCall);
  friendRef.current = friendCall;
  const [session, setSession] = useState<SessionSnapshot>();
  const [overlay, setOverlay] = useState<Overlay>("none");
  const [settings, setSettings] = useState<CompanionSettings>();
  const [, setFrame] = useState(0);
  const sound = useRef(new GameAudio(audio));
  const startedOffer = useRef<string>(null);
  const seen = useRef(-1);
  const voiceApi = useRef(voice);
  voiceApi.current = voice;
  const viewport = useRef<HTMLDivElement>(null);
  // Floor markings and signs use Anton, the car display Overpass: load both first.
  const [fontsReady, setFontsReady] = useState(false);
  // Loaded: models and shaders are ready. Ready: the player pressed a key
  // and the scene runs.
  const [sceneLoaded, setSceneLoaded] = useState(false);
  const [sceneReady, setSceneReady] = useState(false);
  const began = useRef(false);
  const greeted = useRef(false);
  useEffect(() => {
    Promise.all([
      document.fonts.load("110px Anton"),
      document.fonts.load('800 20px "Overpass Variable"'),
    ])
      .catch(() => undefined)
      .finally(() => setFontsReady(true));
  }, []);
  window.__nightCompanion = { game, takeShot };

  // Mission start and server events.
  const { subscribe, disconnect } = connection;
  useEffect(
    () =>
      subscribe((message) => {
        if (message.type === "hello" && !message.resumed) {
          game.start();
          greeted.current = true;
          if (began.current) {
            sound.current.startAmbience();
            sound.current.engineOn();
          }
        }
        if (message.type === "session.state") {
          game.sessionState = message.state;
          game.callOnPhone = message.onPhone;
          setSession(message);
        }
        // A warning puts the camera still of that person on the phone.
        if (
          message.type === "scene.announce" &&
          message.event.type === "approach" &&
          message.trackId &&
          (isCompanionActive(game.sessionState) ||
            (game.sessionState === "RESOLVED" && game.callOnPhone))
        ) {
          const camera = cameraFor(game, message.trackId);
          if (camera) void takeShot(camera, "warning");
        }
        if (message.type === "session.drop") {
          disconnect();
          void voiceApi.current.drop();
        }
        if (message.type === "vehicle.signals") {
          if (message.signals.horn && !game.signals.horn) sound.current.horn();
          if (!message.signals.ignition && game.signals.ignition)
            sound.current.engineOff();
          game.receive(message);
        }
      }),
    [subscribe, disconnect, game],
  );

  // Mara offers company as soon as the car decides it is dark and empty.
  const sessionId = session?.sessionId;
  const stage = session?.state;
  useEffect(() => {
    if (
      !voiceEnabled ||
      stage !== "GUARD_MODE" ||
      !sessionId ||
      startedOffer.current === sessionId
    )
      return;
    startedOffer.current = sessionId;
    void voiceApi.current.start();
  }, [sessionId, stage, voiceEnabled]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch phrases after the settings overlay closes
  useEffect(() => {
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : undefined))
      .then((s: CompanionSettings | undefined) => s && setSettings(s))
      .catch(() => undefined);
  }, [overlay]);

  // Game loop. It runs inside the renderer's frame, before the camera and the
  // models read the game, so every drawn frame shows exactly one step. The HUD
  // re-renders only when the game reports a change.
  const onFrame = useCallback(
    (dt: number) => {
      // The scene waits, frozen, until the player presses a key.
      if (!began.current) return;
      game.tick(dt);
      const now = performance.now();
      if (game.phase === "intro") sound.current.engineSpeed(game.carSpeed);
      const lena = game.world.lena as typeof game.world.lena & {
        running?: boolean;
      };
      if (game.phase === "walking")
        sound.current.footsteps(lena.moving, Boolean(lena.running), now / 1000);
      if (game.version !== seen.current) {
        seen.current = game.version;
        setFrame((n) => n + 1);
      }
    },
    [game],
  );
  useEffect(() => {
    const audioOut = sound.current;
    return () => audioOut.stopAll();
  }, []);

  // Developer tools and friends' phones are side panels: the game keeps running.
  const paused = overlay === "pause" || overlay === "settings";
  useEffect(() => {
    game.paused = paused;
    if (paused) {
      game.keys.clear();
      if (document.pointerLockElement) document.exitPointerLock();
    }
  }, [paused, game]);

  const callLive = voice.state === "listening" || voice.state === "speaking";
  const voiceOpen = callLive || voice.state === "connecting";
  const callActive = Boolean(
    session &&
      (isCompanionActive(session.state) ||
        (session.state === "RESOLVED" && session.onPhone && voiceOpen)),
  );
  game.voiceState =
    voice.state === "listening" ||
    voice.state === "speaking" ||
    voice.state === "connecting"
      ? voice.state
      : "off";
  const respond = useCallback(
    (accept: boolean) =>
      connection.send({ type: "session.offer_response", accept }),
    [connection],
  );
  // After a yes, Mara calls Lena's phone; the call moves once she picks up.
  const ringing = Boolean(session?.ringing && session.endedAt === undefined);
  const answerCall = useCallback(
    (accept: boolean) =>
      connection.send({ type: "session.call_answer", accept }),
    [connection],
  );
  const friendRinging = friendCall?.alert.status === "ringing";
  // An incoming call frees the mouse, so its buttons can be clicked. That
  // is not the player pressing Esc, so it must not open the pause menu.
  useEffect(() => {
    if (!ringing && !friendRinging) return;
    game.pointerLocked = false;
    if (document.pointerLockElement) document.exitPointerLock();
    const stop = sound.current.ring(ringing ? "own" : "friend");
    return stop;
  }, [ringing, friendRinging, game]);

  // A warning waits a moment before Mara hears it: by then it should say
  // where the person is now, as Lena may have turned.
  useEffect(
    () =>
      setTrackLookup((track) => {
        const seen = game.detections.find((d) => d.trackId === track);
        return (
          seen && {
            direction: seen.direction,
            distance_m: seen.distance_m,
            approaching: seen.approaching,
          }
        );
      }),
    [game],
  );

  // Short windows (e.g. dev tools docked below) shrink the phone to fit.
  useEffect(() => {
    function fit() {
      const width = Math.min(290, Math.max(236, window.innerWidth * 0.19));
      const needed = (width * 18.5) / 9 + window.innerHeight * 0.03 + 16;
      document.documentElement.style.setProperty(
        "--phone-fit",
        String(Math.min(1, window.innerHeight / needed)),
      );
    }
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  const exitCar = useCallback(() => {
    if (game.exitCar()) sound.current.door(callLive);
  }, [game, callLive]);

  // Keyboard: always live, no focus needed. Esc opens the menu.
  useEffect(() => {
    function down(event: KeyboardEvent) {
      if (!began.current) return;
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.matches("input, textarea, select"))
      )
        return;
      const key = event.key.toLowerCase();
      if (key === "escape" && enlargeShot(false)) return;
      if (key === "escape") {
        setOverlay((o) =>
          o === "none" ? "pause" : o === "settings" ? "pause" : "none",
        );
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (key === "c" && !event.repeat) {
        enlargeShot();
        return;
      }
      if (key === "k" && !event.repeat) {
        void takeAllShots("asked");
        return;
      }
      if (key === "t" && !event.repeat) {
        setOverlay((o) => (o === "dev" ? "none" : "dev"));
        return;
      }
      if (
        key === "h" &&
        !event.repeat &&
        (callActive ||
          callLive ||
          stage === "DROPPED" ||
          voiceApi.current.state === "connecting")
      ) {
        void voiceApi.current.close();
        return;
      }
      if (paused) return;
      // A focused side-panel button must not swallow game keys.
      if (document.activeElement instanceof HTMLButtonElement)
        document.activeElement.blur();
      if (MOVE_KEYS.has(key)) {
        game.keys.add(key);
        event.preventDefault();
        return;
      }
      if (event.repeat) return;
      // Playing the friend in the split screen.
      const friend = friendRef.current?.alert;
      if (friend?.status === "ringing" && (key === "f" || key === "x")) {
        connection.send({
          type: "escalation.response",
          id: friend.id,
          response: key === "f" ? "acknowledged" : "declined",
        });
        return;
      }
      // Phone shortcuts, so the call works while the mouse is captured.
      if (key === "e") exitCar();
      if (key === "v") game.toggleView();
      if (key === " " && game.phase === "intro") game.skipIntro();
      if (ringing && (key === "y" || key === "n")) {
        answerCall(key === "y");
        return;
      }
      if (stage === "OFFERED" && (key === "y" || key === "n"))
        respond(key === "y");
      if (key === "enter" && game.arrived && callActive)
        void voiceApi.current.close("safe_arrival");
    }
    function up(event: KeyboardEvent) {
      game.keys.delete(event.key.toLowerCase());
    }
    const clear = () => game.keys.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clear);
    };
  }, [
    game,
    paused,
    stage,
    callActive,
    callLive,
    respond,
    connection,
    ringing,
    answerCall,
    exitCar,
  ]);

  // Mouse look: click to capture the mouse; Esc releases it and pauses.
  useEffect(() => {
    let dragging = false;
    function move(event: MouseEvent) {
      if (game.paused) return;
      if (document.pointerLockElement === viewport.current || dragging)
        game.look(event.movementX, event.movementY);
    }
    function lockChange() {
      const locked = document.pointerLockElement === viewport.current;
      if (game.pointerLocked && !locked)
        setOverlay((o) => (o === "none" ? "pause" : o));
      game.pointerLocked = locked;
      game.version++;
    }
    const downMouse = (e: MouseEvent) => {
      if (e.button === 2) dragging = true;
    };
    const upMouse = () => {
      dragging = false;
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mousedown", downMouse);
    window.addEventListener("mouseup", upMouse);
    document.addEventListener("pointerlockchange", lockChange);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mousedown", downMouse);
      window.removeEventListener("mouseup", upMouse);
      document.removeEventListener("pointerlockchange", lockChange);
    };
  }, [game]);

  const begin = useCallback(() => {
    if (began.current) return;
    began.current = true;
    setSceneReady(true);
    if (greeted.current) {
      sound.current.startAmbience();
      sound.current.engineOn();
    }
  }, []);

  const restart = () => {
    startedOffer.current = null;
    setOverlay("none");
    void voiceApi.current.close();
    game.start();
    sound.current.engineOn();
  };

  const state = session?.state;
  const onFoot = game.phase === "walking" || game.phase === "exiting";
  // The server can confirm arrival before Mara finishes the last line.
  const liftReady =
    game.phase === "walking" &&
    game.arrived &&
    !callActive &&
    state !== "DROPPED" &&
    state !== "ESCALATING";
  const passed = game.liftDone;
  useEffect(() => {
    if (!liftReady) return;
    if (voiceOpen) {
      void voiceApi.current.close("safe_arrival");
      return;
    }
    if (!game.enterLift()) return;
    setOverlay((o) => (o === "friends" ? "none" : o));
    sound.current.chime();
  }, [liftReady, voiceOpen, game]);

  const showPhone =
    Boolean(session?.startedAt) &&
    state !== "OFFERED" &&
    state !== "GUARD_MODE" &&
    state !== "ENDED_BY_USER" &&
    !voice.dismissed;

  let objective: React.ReactNode = null;
  let prompt: React.ReactNode = null;
  const offerPrompts = (
    <>
      <KeyPrompt keys={["🎙"]}>
        Say <q>Yes, please</q> or <q>No, thanks</q>
      </KeyPrompt>
      <KeyPrompt keys={["Y", "N"]}>Answer with the keyboard</KeyPrompt>
    </>
  );
  if (ringing && game.phase !== "lift") {
    objective = <>Mara is calling your phone.</>;
    prompt = (
      <>
        <KeyPrompt keys={["Y"]}>Answer</KeyPrompt>
        <KeyPrompt keys={["N"]}>Decline</KeyPrompt>
      </>
    );
  } else if (game.phase === "intro") {
    // Mara can ask while the car is still reversing into the bay.
    if (state === "OFFERED") {
      objective = <>Mara is offering to call you while you walk.</>;
      prompt = offerPrompts;
    } else prompt = <KeyPrompt keys={["Space"]}>Skip</KeyPrompt>;
  } else if (game.phase === "lift") {
    // The ending plays without objectives or prompts.
  } else if (!onFoot) {
    if (state === "OFFERED") {
      objective = <>Mara is offering to call you while you walk.</>;
      prompt = offerPrompts;
    } else if (
      state === "ASSESSING" ||
      (state === "GUARD_MODE" && voiceEnabled)
    ) {
      objective = <>The car is checking the surroundings…</>;
    }
  } else if (!passed) {
    if (state === "DROPPED") {
      objective = (
        <>
          The call dropped. Mara will alert your contacts if it doesn't come
          back.
        </>
      );
    } else if (liftReady && voiceOpen) {
      objective = <>Mara is finishing the call.</>;
    } else if (game.arrived && callActive) {
      objective = (
        <>
          You made it. Tell Mara, e.g. <q>I'm at the lift, thanks</q>.
        </>
      );
      prompt = <KeyPrompt keys={["Enter"]}>I'm safe – end call</KeyPrompt>;
    } else {
      objective = (
        <>
          Walk to the <em>lift</em>. <small>{game.elevatorDistance} m</small>
        </>
      );
    }
  }

  return (
    <div
      className="game"
      data-phase={game.phase}
      data-phone={showPhone}
      data-split={Boolean(friendCall)}
      data-view={game.view}
      data-ready={sceneReady}
    >
      {/* The garage and its HUD; a friend's call narrows it to the left. */}
      <div className="game-stage">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: clicking the 3D view captures the mouse; the keyboard works without it */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: keyboard controls are global, see the keydown handler */}
        <div
          ref={viewport}
          className="game-viewport"
          onClick={() => {
            if (onFoot && !paused)
              void viewport.current?.requestPointerLock?.();
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <Suspense fallback={null}>
            {fontsReady && (
              <GameScene
                game={game}
                onFrame={onFrame}
                onReady={() => setSceneLoaded(true)}
              />
            )}
          </Suspense>
          {!sceneReady && (
            <LoadingScreen loaded={sceneLoaded} onBegin={begin} />
          )}
        </div>

        {sceneReady && <ParkAssist game={game} />}
        {game.phase === "intro" && (
          <div className="hud-location">
            <p>Altstadt Garage</p>
            <span>Level B2 · 23:47</span>
          </div>
        )}

        <div className="hud-top">
          {objective && <p className="hud-objective">{objective}</p>}
        </div>
        {sceneReady && game.canExit && !paused && (
          <button
            type="button"
            className="hud-exit"
            aria-label="Exit the car"
            aria-keyshortcuts="E"
            onClick={exitCar}
          >
            <kbd>E</kbd>
            Exit the car
          </button>
        )}
        {/* The split screen shows the friend's side itself. */}
        <Notifications voice={voice} alerts={friendCall ? [] : alerts} />
        {game.phase !== "lift" && <Radar game={game} />}
        <div className="hud-bottom">
          {/* With the phone on screen, Mara's line and words live on it. */}
          {!showPhone && (callLive || voice.state === "connecting") && (
            <VoiceRibbon voice={voice} />
          )}
          {!showPhone && <Subtitles voice={voice} />}
          <div className="hud-prompts">{prompt}</div>
        </div>
        {showPhone && (
          <Phone
            session={session}
            voice={voice}
            settings={settings}
            onAnswer={answerCall}
            onCameras={() => void takeAllShots("asked")}
          />
        )}
        {sceneReady && game.phase !== "lift" && !passed && (
          <p className="hud-help">
            {onFoot && (
              <>
                <kbd>W</kbd>
                <kbd>A</kbd>
                <kbd>S</kbd>
                <kbd>D</kbd> walk · <kbd>Shift</kbd> run ·{" "}
                {game.pointerLocked ? (
                  <>
                    <kbd>Esc</kbd> frees the mouse
                  </>
                ) : (
                  <>click for mouse look</>
                )}{" "}
                ·{" "}
              </>
            )}
            <kbd>V</kbd> camera · <kbd>T</kbd> developer tools · <kbd>Esc</kbd>{" "}
            menu
          </p>
        )}
        {(!connection.connected || voice.error) && (
          <div className="hud-error">
            {!connection.connected && (
              <p role="status">Reconnecting to car services…</p>
            )}
            {voice.error && <p role="alert">{voice.error}</p>}
          </div>
        )}
      </div>
      {friendCall && <FriendCall shown={friendCall} connection={connection} />}

      {game.phase === "lift" && (
        <div className="lift-fade" data-done={passed} aria-hidden="true" />
      )}
      {passed && overlay !== "pause" && overlay !== "settings" && (
        <div
          className="mission-passed"
          role="dialog"
          aria-label="Mission complete"
        >
          <h2>Arrived safely</h2>
          <p>
            {session?.startedAt
              ? "Mara stayed with you all the way to the lift."
              : "You reached the lift."}
          </p>
          <div className="menu-buttons">
            <button type="button" onClick={restart}>
              Play again
            </button>
            <button type="button" onClick={onQuit}>
              Title screen
            </button>
          </div>
        </div>
      )}

      {overlay === "pause" && (
        <div className="pause-menu" role="dialog" aria-label="Paused">
          <h2>Paused</h2>
          <div className="menu-buttons">
            <button type="button" onClick={() => setOverlay("none")}>
              Resume
            </button>
            <button type="button" onClick={restart}>
              Restart
            </button>
            <button type="button" onClick={() => game.toggleView()}>
              Camera: {game.view === "third" ? "third person" : "first person"}
            </button>
            <button type="button" onClick={() => setOverlay("settings")}>
              Settings
            </button>
            <button type="button" onClick={() => setOverlay("friends")}>
              Friends’ phones
            </button>
            <button type="button" onClick={() => setOverlay("dev")}>
              Developer tools
            </button>
            <button
              type="button"
              onClick={() => {
                if (voiceOpen || state === "DROPPED")
                  void voiceApi.current.close();
                onQuit();
              }}
            >
              Quit to title
            </button>
          </div>
          <p className="pause-hint">
            Secret phrases work any time during the call: say them naturally.
          </p>
        </div>
      )}
      {overlay === "settings" && <Settings close={() => setOverlay("pause")} />}
      {overlay === "friends" && (
        <FriendPhones
          alerts={alerts}
          connection={connection}
          close={() => setOverlay("none")}
        />
      )}
      {overlay === "dev" && (
        <aside className="dev-panel" aria-label="Developer tools">
          <div className="dev-header">
            <h2>Developer tools</h2>
            <button
              type="button"
              onClick={() => setOverlay("none")}
              aria-label="Close developer tools"
            >
              ✕
            </button>
          </div>
          <p className="dev-note">
            The game keeps running, so you can walk while testing. T or Esc
            closes this panel.
          </p>
          <div className="menu-buttons">
            <button
              type="button"
              onClick={() => void takeShot(likelyCamera(game), "asked")}
            >
              Car camera still on the phone
            </button>
            <button
              type="button"
              onClick={() => connection.send({ type: "simulation.deterrent" })}
            >
              Preview lights &amp; horn
            </button>
            <button
              type="button"
              disabled={!callActive}
              onClick={() => connection.send({ type: "simulation.drop" })}
            >
              Simulate phone dying
            </button>
            <button
              type="button"
              disabled={!onFoot}
              onClick={() => game.teleport(0, -15.6, 0)}
            >
              Teleport to the lift
            </button>
          </div>
          <DemoEvents voice={voice} game={game} />
        </aside>
      )}
    </div>
  );
}
