"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Buzzer } from "../lib/buzzer";
import {
  initialAlarmState,
  step,
  type AlarmState,
  type RuleConfig,
} from "../lib/alarmRule";
import { isGesture, resolveClasses } from "../lib/classes";

type Prediction = {
  label: string;
  index: number;
  confidence: number;
  scores: Record<string, number>;
  inference_ms: number;
};

type Health = { ready: boolean; labels: string[]; error: string | null };

type LogKind = "alarm" | "clear" | "info" | "error";
type LogEntry = { id: number; at: string; kind: LogKind; text: string };

/** The square the model is trained on. */
const CAPTURE_SIZE = 224;
/** Gap between frames. ~3 frames/sec keeps CPU use modest and stays responsive. */
const FRAME_INTERVAL_MS = 300;
const MAX_LOG = 60;

function clockTime(date = new Date()): string {
  return date.toLocaleTimeString([], { hour12: false });
}

function elapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  const minutes = String(Math.floor(total / 60)).padStart(2, "0");
  const seconds = String(total % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

export default function DistressWatch() {
  const [health, setHealth] = useState<Health | null>(null);
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [alarm, setAlarm] = useState(false);
  const [alarmSince, setAlarmSince] = useState<number | null>(null);
  const [alarmFor, setAlarmFor] = useState(0);
  const [prediction, setPrediction] = useState<Prediction | null>(null);
  const [streaks, setStreaks] = useState({ sos: 0, thumb: 0 });
  const [threshold, setThreshold] = useState(0.95);
  const [hold, setHold] = useState(4);
  const [mirror, setMirror] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [now, setNow] = useState<string>("");
  const [announcement, setAnnouncement] = useState("");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const buzzerRef = useRef<Buzzer | null>(null);
  const logId = useRef(0);

  // Mirrors of tunables and state, so the capture loop never goes stale.
  const ruleState = useRef<AlarmState>(initialAlarmState);
  const thresholdRef = useRef(threshold);
  const holdRef = useRef(hold);
  const mirrorRef = useRef(mirror);

  const labels = useMemo(() => health?.labels ?? [], [health]);
  const roles = useMemo(() => resolveClasses(labels), [labels]);
  const sosLabel = roles.sos;
  const thumbLabel = roles.thumb;
  const sosLabelRef = useRef(sosLabel);
  const thumbLabelRef = useRef(thumbLabel);

  useEffect(() => {
    thresholdRef.current = threshold;
    holdRef.current = hold;
    mirrorRef.current = mirror;
    sosLabelRef.current = sosLabel;
    thumbLabelRef.current = thumbLabel;
  }, [threshold, hold, mirror, sosLabel, thumbLabel]);

  const logEvent = useCallback((kind: LogKind, text: string) => {
    setLog((entries) =>
      [{ id: logId.current++, at: clockTime(), kind, text }, ...entries].slice(0, MAX_LOG),
    );
  }, []);

  /* --- model availability ------------------------------------------------ */

  const checkHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      const data: Health = await res.json();
      setHealth(data);
      return data.ready;
    } catch {
      setHealth({
        ready: false,
        labels: [],
        error: "Cannot reach the model server.",
      });
      return false;
    }
  }, []);

  // Check once on mount, then retry every few seconds until the server answers.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;

    const poll = async () => {
      if (stopped) return;
      const ready = await checkHealth();
      if (!stopped && !ready) timer = setTimeout(poll, 4000);
    };

    timer = setTimeout(poll, 0);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [checkHealth]);

  /* --- clocks ------------------------------------------------------------ */

  useEffect(() => {
    const tick = () => setNow(clockTime());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);

  // `alarmFor` is reset where the alarm is raised, so this only has to tick.
  useEffect(() => {
    if (alarmSince === null) return;
    const timer = setInterval(() => setAlarmFor(Date.now() - alarmSince), 250);
    return () => clearInterval(timer);
  }, [alarmSince]);

  /* --- the rule ---------------------------------------------------------- */

  const evaluate = useCallback(
    (pred: Prediction) => {
      const config: RuleConfig = {
        sosLabel: sosLabelRef.current,
        thumbLabel: thumbLabelRef.current,
        threshold: thresholdRef.current,
        hold: holdRef.current,
      };

      const { state, event } = step(
        ruleState.current,
        { label: pred.label, confidence: pred.confidence },
        config,
      );
      ruleState.current = state;
      setStreaks({ sos: state.sosStreak, thumb: state.thumbStreak });

      if (event === "raise") {
        buzzerRef.current?.start();
        setAlarm(true);
        setAlarmSince(Date.now());
        setAlarmFor(0);
        logEvent("alarm", `SOS held for ${config.hold} frames — buzzer on`);
        setAnnouncement("SOS detected. Show a thumbs up to clear the buzzer.");
      } else if (event === "clear") {
        buzzerRef.current?.stop();
        setAlarm(false);
        setAlarmSince(null);
        logEvent("clear", `Thumbs up held for ${config.hold} frames — buzzer off`);
        setAnnouncement("Thumbs up recognised. The buzzer is off.");
      }
    },
    [logEvent],
  );

  /* --- capture ----------------------------------------------------------- */

  const captureFrame = useCallback((): string | null => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.readyState < 2) return null;

    const { videoWidth: vw, videoHeight: vh } = video;
    if (!vw || !vh) return null;

    // Center-crop to a square, matching the model's 1:1 input.
    const side = Math.min(vw, vh);
    const sx = (vw - side) / 2;
    const sy = (vh - side) / 2;

    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.save();
    if (mirrorRef.current) {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, sx, sy, side, side, 0, 0, canvas.width, canvas.height);
    ctx.restore();

    return canvas.toDataURL("image/jpeg", 0.85);
  }, []);

  useEffect(() => {
    if (!running) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      if (stopped) return;
      const frame = captureFrame();
      if (frame) {
        try {
          const res = await fetch("/api/predict", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ image: frame }),
          });
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data?.detail ?? `Inference failed (${res.status})`);
          }
          if (!stopped) {
            setPrediction(data as Prediction);
            setNotice(null);
            evaluate(data as Prediction);
          }
        } catch (error) {
          if (!stopped) {
            setNotice(
              error instanceof Error ? error.message : "Could not classify the frame.",
            );
          }
        }
      }
      if (!stopped) timer = setTimeout(tick, FRAME_INTERVAL_MS);
    };

    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [running, captureFrame, evaluate]);

  /* --- session control --------------------------------------------------- */

  const startMonitoring = useCallback(async () => {
    setNotice(null);
    setStarting(true);
    try {
      if (!buzzerRef.current) buzzerRef.current = new Buzzer();
      // Must happen inside the click handler for browser autoplay rules.
      await buzzerRef.current.prime();

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play();
      }

      ruleState.current = initialAlarmState;
      setStreaks({ sos: 0, thumb: 0 });
      setRunning(true);
      logEvent("info", "Monitoring started");
    } catch (error) {
      const message =
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "Camera access was blocked. Allow the camera for this site, then start again."
          : error instanceof DOMException && error.name === "NotFoundError"
            ? "No camera found. Connect one and start again."
            : error instanceof Error
              ? error.message
              : "Could not start the camera.";
      setNotice(message);
      logEvent("error", message);
    } finally {
      setStarting(false);
    }
  }, [logEvent]);

  const stopMonitoring = useCallback(() => {
    const wasAlarming = ruleState.current.alarming;

    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;

    buzzerRef.current?.stop();
    ruleState.current = initialAlarmState;

    setAlarm(false);
    setAlarmSince(null);
    setStreaks({ sos: 0, thumb: 0 });
    setPrediction(null);
    setRunning(false);
    logEvent(
      wasAlarming ? "error" : "info",
      wasAlarming ? "Monitoring stopped — buzzer silenced by operator" : "Monitoring stopped",
    );
  }, [logEvent]);

  useEffect(
    () => () => {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      void buzzerRef.current?.dispose();
    },
    [],
  );

  /* --- derived view ------------------------------------------------------ */

  const stage = alarm ? "alarm" : running ? "armed" : "idle";
  const stateName = alarm ? "SOS detected" : running ? "Watching" : "Standby";
  const topIsGesture = prediction ? isGesture(prediction.label, roles) : false;
  const topIsConfident = prediction ? prediction.confidence >= threshold : false;

  // With a background class the app can say nothing is there, rather than
  // just "no SOS". Without one, it falls back to the weaker wording.
  const watchingNote =
    streaks.sos > 0
      ? `Possible SOS — holding ${streaks.sos} of ${hold}`
      : roles.neutral && topIsConfident && !topIsGesture
        ? "Nothing in frame."
        : "No distress signal in frame.";

  const stateNote = alarm
    ? `Sounding for ${elapsed(alarmFor)}`
    : running
      ? watchingNote
      : "Start monitoring to watch for an SOS.";

  const modelReady = health?.ready === true;

  return (
    <main className="console">
      <div className="strip">
        <h1 className="strip-title">
          Distress watch <span>— camera 1</span>
        </h1>
        <div className="strip-meta">
          <span className="lamp" data-on={modelReady}>
            {modelReady ? "model ready" : "model offline"}
          </span>
          <span>{prediction ? `${prediction.inference_ms.toFixed(0)} ms` : "— ms"}</span>
          <span>{now || "--:--:--"}</span>
        </div>
      </div>

      <p className="sr-only" role="status" aria-live="assertive">
        {announcement}
      </p>

      {notice ? (
        <p className="notice" role="alert">
          {notice}
        </p>
      ) : null}

      {!modelReady && health?.error ? (
        <p className="notice">
          The model server is not answering. Start it with{" "}
          <code>cd backend &amp;&amp; .venv/bin/python main.py</code>, then this panel will
          connect on its own.
        </p>
      ) : null}

      <div className="deck">
        <section className="stage">
          <div className="frame" data-state={stage}>
            <video
              ref={videoRef}
              className="feed"
              data-mirror={mirror}
              playsInline
              muted
            />
            {running ? <div className="crop-guide" aria-hidden="true" /> : null}

            {!running ? (
              <div className="stage-empty">
                <strong>Camera off</strong>
                <span>
                  The feed stays on this machine — frames go only to your local model
                  server.
                </span>
              </div>
            ) : null}

            {alarm ? (
              <div className="takeover">
                <strong className="takeover-head">Show a thumbs up to clear</strong>
                <span className="takeover-sub">
                  The buzzer keeps sounding until the camera sees one.
                </span>
              </div>
            ) : null}
          </div>
          <canvas
            ref={canvasRef}
            width={CAPTURE_SIZE}
            height={CAPTURE_SIZE}
            style={{ display: "none" }}
          />
        </section>

        <aside className="rail">
          <div className="bay">
            <div className="state" data-state={stage}>
              <span className="state-name">{stateName}</span>
              <span className="state-note">{stateNote}</span>
            </div>
          </div>

          <div className="bay">
            <h2 className="bay-label">What the model sees</h2>

            {roles.ordered.map(({ label, role }) => {
              const score = prediction?.scores[label] ?? 0;
              const holding =
                role === "sos" && !alarm
                  ? streaks.sos
                  : role === "clear" && alarm
                    ? streaks.thumb
                    : 0;

              return (
                <div className="meter" data-role={role} key={label}>
                  <span>{label}</span>
                  <span className="meter-value">{(score * 100).toFixed(1)}%</span>
                  <div className="meter-track">
                    <div className="meter-fill" style={{ width: `${score * 100}%` }} />
                  </div>
                  {holding > 0 ? (
                    <span className="meter-hold">
                      holding {holding}/{hold}
                    </span>
                  ) : null}
                </div>
              );
            })}

            {modelReady && !roles.neutral ? (
              <p className="field-hint">
                No background class — every frame is scored as one of these two.
              </p>
            ) : null}
          </div>

          <div className="bay">
            <h2 className="bay-label">Controls</h2>
            {running ? (
              <button type="button" className="btn" onClick={stopMonitoring}>
                Stop monitoring
              </button>
            ) : (
              <button
                type="button"
                className="btn"
                data-variant="primary"
                onClick={() => void startMonitoring()}
                disabled={starting || !modelReady}
              >
                {starting ? "Starting…" : "Start monitoring"}
              </button>
            )}

            <div className="field">
              <label className="field-head" htmlFor="threshold">
                <span>Confidence needed</span>
                <output>{Math.round(threshold * 100)}%</output>
              </label>
              <input
                id="threshold"
                type="range"
                min={50}
                max={99}
                step={1}
                value={Math.round(threshold * 100)}
                onChange={(event) => setThreshold(Number(event.target.value) / 100)}
              />
            </div>

            <div className="field">
              <label className="field-head" htmlFor="hold">
                <span>Frames to hold</span>
                <output>{hold}</output>
              </label>
              <input
                id="hold"
                type="range"
                min={1}
                max={10}
                step={1}
                value={hold}
                onChange={(event) => setHold(Number(event.target.value))}
              />
              <p className="field-hint">
                A gesture must stay on screen this many frames before it counts, about{" "}
                {((hold * FRAME_INTERVAL_MS) / 1000).toFixed(1)}s.
              </p>
            </div>

            <label className="toggle">
              <input
                type="checkbox"
                checked={mirror}
                onChange={(event) => setMirror(event.target.checked)}
              />
              <span>Mirror frames, as Teachable Machine recorded them</span>
            </label>
          </div>
        </aside>
      </div>

      <section className="log">
        <div className="log-head">
          <span>Event log</span>
          <span>{log.length ? `${log.length} events` : ""}</span>
        </div>
        <div className="log-body">
          {log.length === 0 ? (
            <p className="log-empty">
              No events yet. Start monitoring, then raise an SOS to test the buzzer.
            </p>
          ) : (
            log.map((entry) => (
              <p className="log-row" key={entry.id} data-kind={entry.kind}>
                <time>{entry.at}</time>
                <span>{entry.text}</span>
              </p>
            ))
          )}
        </div>
      </section>
    </main>
  );
}
