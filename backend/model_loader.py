"""
Loads a Teachable Machine exported Keras model (keras_model.h5 + labels.txt)
and applies the exact preprocessing Teachable Machine uses.

The export in `converted_keras/` was written by Keras 2.4. Keras 3 cannot
deserialise it: Teachable Machine's `DepthwiseConv2D` layers carry a `groups`
argument that Keras 3 rejects, and its nested Sequential head uses a named
input that Keras 3's Sequential rebuild mishandles. `tf-keras` (the maintained
Keras 2 package) reads the file as-is, so that is the primary path. A patched
Keras 3 loader is kept as a fallback in case `tf-keras` is unavailable.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, List, Tuple

import numpy as np
from PIL import Image, ImageOps

# Keep TF quiet; this model is small and CPU inference is fast enough.
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
os.environ.setdefault("CUDA_VISIBLE_DEVICES", "-1")

ROOT = Path(__file__).resolve().parent.parent
MODEL_DIR = Path(os.environ.get("MODEL_DIR", ROOT / "converted_keras"))
MODEL_PATH = MODEL_DIR / "keras_model.h5"
LABELS_PATH = MODEL_DIR / "labels.txt"

# Teachable Machine image models always use 224x224 RGB inputs.
INPUT_SIZE = (224, 224)
RESAMPLE = Image.Resampling.LANCZOS


def load_labels() -> List[str]:
    """Parse labels.txt lines of the form `0 thumbs up` -> `thumbs up`."""
    labels: List[str] = []
    for raw in LABELS_PATH.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line:
            continue
        parts = line.split(" ", 1)
        labels.append(parts[1].strip() if len(parts) == 2 and parts[0].isdigit() else line)
    return labels


def _load_with_tf_keras() -> Any:
    import tf_keras

    return tf_keras.models.load_model(str(MODEL_PATH), compile=False)


def _load_with_keras3() -> Any:
    """Fallback: patch away the legacy `groups` kwarg and retry on Keras 3."""
    import keras

    class PatchedDepthwiseConv2D(keras.layers.DepthwiseConv2D):
        def __init__(self, *args, **kwargs):
            kwargs.pop("groups", None)
            super().__init__(*args, **kwargs)

    return keras.models.load_model(
        str(MODEL_PATH),
        compile=False,
        custom_objects={"DepthwiseConv2D": PatchedDepthwiseConv2D},
    )


def load_model() -> Tuple[Any, List[str]]:
    if not MODEL_PATH.exists():
        raise FileNotFoundError(f"Model not found at {MODEL_PATH}")
    if not LABELS_PATH.exists():
        raise FileNotFoundError(f"labels.txt not found at {LABELS_PATH}")

    errors: List[str] = []
    model = None
    for loader in (_load_with_tf_keras, _load_with_keras3):
        try:
            model = loader()
            break
        except Exception as exc:  # noqa: BLE001 - try both before giving up
            errors.append(f"{loader.__name__}: {exc}")
    if model is None:
        raise RuntimeError(
            f"Could not load {MODEL_PATH}.\n" + "\n".join(errors)
        )

    labels = load_labels()
    outputs = int(model.output_shape[-1])
    if outputs != len(labels):
        raise RuntimeError(
            f"Model outputs {outputs} classes but labels.txt lists {len(labels)}: {labels}"
        )

    # Warm up so the first webcam frame isn't slow.
    model.predict(np.zeros((1, *INPUT_SIZE, 3), dtype=np.float32), verbose=0)
    return model, labels


def preprocess(pil_image: Image.Image) -> np.ndarray:
    """Center-crop/resize to 224x224 and scale pixels to [-1, 1]."""
    image = ImageOps.fit(pil_image.convert("RGB"), INPUT_SIZE, RESAMPLE)
    arr = np.asarray(image, dtype=np.float32)
    arr = (arr / 127.5) - 1.0
    return arr.reshape(1, *INPUT_SIZE, 3)
