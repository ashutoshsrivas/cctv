"""
FastAPI inference server for the Teachable Machine gesture model.

Endpoints
---------
GET  /health        -> model status and label list
POST /predict       -> JSON {"image": "data:image/jpeg;base64,..."} (or bare base64)
POST /predict/file  -> multipart/form-data with a `file` field

FastAPI treats a request as form data as soon as an endpoint declares a `File`
parameter, so the JSON and multipart variants have to be separate routes.
"""

from __future__ import annotations

import base64
import binascii
import io
import os
import re
import time
from contextlib import asynccontextmanager
from typing import Dict, List

import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel

from model_loader import load_model, preprocess

DATA_URL_RE = re.compile(r"^data:image/[a-zA-Z0-9.+-]+;base64,")
MAX_IMAGE_BYTES = 8 * 1024 * 1024  # a webcam JPEG frame is far smaller than this

state: Dict[str, object] = {"model": None, "labels": [], "error": None}


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        model, labels = load_model()
        state["model"] = model
        state["labels"] = labels
        print(f"[model] loaded with labels: {labels}", flush=True)
    except Exception as exc:  # noqa: BLE001 - surfaced through /health
        state["error"] = str(exc)
        print(f"[model] FAILED to load: {exc}", flush=True)
    yield


app = FastAPI(title="Gesture Alarm Inference", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:3001",
    ],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


class PredictRequest(BaseModel):
    image: str


class Prediction(BaseModel):
    label: str
    index: int
    confidence: float
    scores: Dict[str, float]
    inference_ms: float


def _decode_base64_image(payload: str) -> Image.Image:
    cleaned = DATA_URL_RE.sub("", payload.strip())
    try:
        raw = base64.b64decode(cleaned, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Image is not valid base64") from exc
    return _open_image(raw)


def _open_image(raw: bytes) -> Image.Image:
    if not raw:
        raise HTTPException(status_code=400, detail="Empty image payload")
    if len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image too large")
    try:
        return Image.open(io.BytesIO(raw))
    except UnidentifiedImageError as exc:
        raise HTTPException(status_code=400, detail="Could not decode image") from exc


def _classify(image: Image.Image) -> Prediction:
    model = state["model"]
    if model is None:
        raise HTTPException(
            status_code=503,
            detail=f"Model unavailable: {state.get('error') or 'still loading'}",
        )
    labels: List[str] = state["labels"]  # type: ignore[assignment]

    started = time.perf_counter()
    batch = preprocess(image)
    raw = model.predict(batch, verbose=0)[0]
    elapsed_ms = (time.perf_counter() - started) * 1000.0

    probs = np.asarray(raw, dtype=np.float64)
    total = float(probs.sum())
    if total > 0:
        probs = probs / total  # guard against a non-normalised head

    top = int(np.argmax(probs))
    return Prediction(
        label=labels[top] if top < len(labels) else str(top),
        index=top,
        confidence=float(probs[top]),
        scores={
            (labels[i] if i < len(labels) else str(i)): float(p)
            for i, p in enumerate(probs)
        },
        inference_ms=round(elapsed_ms, 2),
    )


@app.get("/health")
def health() -> Dict[str, object]:
    return {
        "ready": state["model"] is not None,
        "labels": state["labels"],
        "error": state["error"],
    }


@app.post("/predict", response_model=Prediction)
async def predict(body: PredictRequest) -> Prediction:
    """Classify one frame sent as a base64 string (what the web app uses)."""
    if not body.image.strip():
        raise HTTPException(status_code=400, detail="`image` is empty")
    return _classify(_decode_base64_image(body.image))


@app.post("/predict/file", response_model=Prediction)
async def predict_file(file: UploadFile = File(...)) -> Prediction:
    """Classify one frame sent as a file upload (handy for curl testing)."""
    return _classify(_open_image(await file.read()))


if __name__ == "__main__":
    import uvicorn

    # The launcher picks a free port and passes it in; 8000 is the default.
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "8000")))
