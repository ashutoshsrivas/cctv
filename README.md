# Distress watch

Watches a webcam for an **SOS** hand signal using your Teachable Machine model.
When it sees one it sounds a buzzer, and the buzzer keeps sounding until the
camera sees a **thumbs up**.

```
Start Distress Watch.command   double-click this
converted_keras/               your exported model (keras_model.h5 + labels.txt)
backend/                       Python + FastAPI inference server
web/                           Next.js app: webcam capture, buzzer, console UI
run.sh                         starts both, for the terminal
logs/                          launcher logs (ignored by git)
```

## Run it

Double-click **Start Distress Watch.command** in Finder.

A Terminal window opens and reports what it is doing. On a machine that has
never run this before it installs everything first, which takes a few minutes;
after that it starts in a few seconds. When the app is ready it opens in your
browser on its own. Click **Start monitoring** and allow the camera.

Keep that Terminal window open while you use the app. Press Ctrl-C, or close
the window, to stop both servers.

The launcher:

- finds a Python between 3.9 and 3.13, installing one with Homebrew if there
  is none, and does the same for Node.js 20+
- creates `backend/.venv` and installs the Python packages, redoing this only
  when `requirements.txt` changes
- installs the web packages when `package-lock.json` is newer than them
- rebuilds the app when something under `web/app` has changed
- picks free ports, so it never disturbs anything already using 3000 or 8000,
  and tells you which ports it chose
- reopens the existing window's app if you double-click it twice

If something goes wrong, the Terminal window stays open with the error, and
the full output is in `logs/backend.log` and `logs/web.log`.

### From the terminal instead

```bash
./run.sh
```

Then open <http://localhost:3000>. Unlike the launcher, this uses fixed ports
and the development server.

To run the two halves separately:

```bash
backend/.venv/bin/python backend/main.py   # http://127.0.0.1:8000
npm --prefix web run dev                   # http://localhost:3000
```

## First-time setup

Already done in this checkout, but to rebuild from scratch:

```bash
python3.13 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt
npm --prefix web install
```

TensorFlow needs Python 3.13 or older; 3.14+ has no wheels yet.

## How it works

The browser grabs a frame roughly 3 times a second, centre-crops it to the
square the model was trained on, and posts it as a JPEG data URL to
`/api/predict`. That Next.js route proxies to the Python server, which applies
Teachable Machine's preprocessing (224x224, pixels scaled to `[-1, 1]`) and
returns the class scores.

The decision rule lives in [`web/app/lib/alarmRule.ts`](web/app/lib/alarmRule.ts)
as a pure function, so it can be tested without a browser:

- A frame counts only if the top class is above the **confidence** threshold.
- A gesture must hold for **N consecutive frames** before it acts. This stops a
  single stray frame from triggering or silencing the buzzer.
- SOS raises the alarm. Once raised, **only a thumbs up lowers it** — further
  SOS frames change nothing.

```bash
npm --prefix web test
```

The buzzer is a two-tone Web Audio oscillator
([`web/app/lib/buzzer.ts`](web/app/lib/buzzer.ts)), so there is no sound file to
ship. The audio context is created from your click on **Start monitoring**,
which is what browser autoplay rules require.

## Tuning it

Two controls in the app, both live:

- **Confidence needed** (default 95%) — how sure the model must be.
- **Frames to hold** (default 4, about 1.2s) — how long a gesture must persist.

**Mirror frames** is on by default because Teachable Machine records its samples
mirrored. If detection seems backwards, turn it off.

The status line under the state name reports what the model is seeing: *Nothing
in frame.* when the background class is on top, *Possible SOS — holding 2 of 4*
while a gesture is building, and *Sounding for 00:12* once the alarm is up.

## Add a background class

The model as exported has two classes and no "nothing happening" class, so
softmax always splits 100% between `thumbs up` and `sos` — an empty room still
gets classified as one of them, often with high confidence. A blank grey frame
scores 98.6% `thumbs up`, which means an empty scene can clear the alarm on its
own. The confidence threshold and hold count limit this, but they cannot fix it.

The fix is a third class. In Teachable Machine, add a class trained on your
empty scene — `background`, `nothing`, `neutral`, `idle`, `none` and `empty` are
all recognised, as is any name you like — then export over `converted_keras/`
and restart the backend. Reload the page so it picks up the new class list.

**No code change is needed.** The app reads `labels.txt` at startup and works
out which class plays which part
([`web/app/lib/classes.ts`](web/app/lib/classes.ts)):

- Classes are matched on wording, so renaming `sos` to `help me` still works.
- Every class that is neither the SOS nor the thumbs up counts as "no gesture".
  It breaks a gesture streak instead of acting on it, so a confident background
  reading can never clear a sounding alarm.
- A meter appears for each class, and the status reads **Nothing in frame.**
  when the background class is on top.
- More than three classes is fine; the extras all count as "no gesture".

Until a background class exists, the app says so under the meters.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Model status and the labels it loaded |
| `POST` | `/predict` | `{"image": "data:image/jpeg;base64,..."}` |
| `POST` | `/predict/file` | multipart upload, handy for `curl` |

```bash
curl -F file=@frame.jpg http://127.0.0.1:8000/predict/file
```

Set `INFERENCE_URL` if the Python server is not on `http://127.0.0.1:8000`.

## Notes

- Frames never leave your machine; they go only to the local Python process.
- `converted_keras/keras_model.h5` was exported by Keras 2.4, which Keras 3
  cannot read. The backend loads it with `tf-keras` and falls back to a patched
  Keras 3 loader. See [`backend/model_loader.py`](backend/model_loader.py).
- **Stop monitoring** ends the session and silences the buzzer. It is an
  operator override and is recorded in the event log; within a running session
  the thumbs up is the only way to clear an alarm.
