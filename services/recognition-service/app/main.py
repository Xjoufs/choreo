import base64
import io
import os
import time
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from PIL import Image
from ultralytics import YOLO


MODEL_NAME = os.environ.get("YOLO_MODEL", "yolo11m-pose.pt")
COCO_KEYPOINTS = [
    "nose",
    "left_eye",
    "right_eye",
    "left_ear",
    "right_ear",
    "left_shoulder",
    "right_shoulder",
    "left_elbow",
    "right_elbow",
    "left_wrist",
    "right_wrist",
    "left_hip",
    "right_hip",
    "left_knee",
    "right_knee",
    "left_ankle",
    "right_ankle",
]

app = FastAPI(title="Choreo Recognition Service", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

_model: YOLO | None = None


class RecognizeFrameRequest(BaseModel):
    imageBase64: str = Field(min_length=32)
    expectedPeople: int = Field(default=4, ge=1, le=50)
    timestamp: float | None = None


def get_model() -> YOLO:
    global _model
    if _model is None:
        _model = YOLO(MODEL_NAME)
    return _model


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "engine": "docker-yolo-pose", "model": MODEL_NAME}


@app.post("/recognize/frame")
def recognize_frame(request: RecognizeFrameRequest) -> dict[str, Any]:
    image = decode_image(request.imageBase64)
    width, height = image.size
    start = time.perf_counter()

    result = get_model().predict(
        image,
        verbose=False,
        conf=0.18,
        iou=0.6,
        max_det=max(request.expectedPeople + 4, 8),
    )[0]
    latency_ms = round((time.perf_counter() - start) * 1000, 1)

    boxes = result.boxes.xyxy.cpu().tolist() if result.boxes is not None else []
    scores = result.boxes.conf.cpu().tolist() if result.boxes is not None else []
    keypoints = (
        result.keypoints.xy.cpu().tolist()
        if result.keypoints is not None and result.keypoints.xy is not None
        else []
    )

    persons = []
    for idx, box in enumerate(boxes):
        points = keypoints[idx] if idx < len(keypoints) else []
        person = build_person(idx + 1, box, scores[idx] if idx < len(scores) else 0, points, height)
        persons.append(person)

    return {
        "engine": "docker-yolo-pose",
        "model": MODEL_NAME.replace(".pt", ""),
        "latencyMs": latency_ms,
        "image": {"width": width, "height": height},
        "persons": persons,
    }


def decode_image(data_url: str) -> Image.Image:
    try:
        payload = data_url.split(",", 1)[1] if "," in data_url else data_url
        raw = base64.b64decode(payload)
        return Image.open(io.BytesIO(raw)).convert("RGB")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid imageBase64: {exc}") from exc


def build_person(
    person_id: int,
    box: list[float],
    score: float,
    points: list[list[float]],
    image_height: int,
) -> dict[str, Any]:
    bbox = {
        "x1": round(float(box[0]), 2),
        "y1": round(float(box[1]), 2),
        "x2": round(float(box[2]), 2),
        "y2": round(float(box[3]), 2),
    }
    keypoints = []
    for idx, point in enumerate(points[: len(COCO_KEYPOINTS)]):
        keypoints.append(
            {
                "name": COCO_KEYPOINTS[idx],
                "x": round(float(point[0]), 2),
                "y": round(float(point[1]), 2),
            }
        )

    foot_point = foot_from_keypoints(keypoints)
    head_point = head_from_keypoints(keypoints, bbox)
    if foot_point is None:
        foot_point = {"x": round((bbox["x1"] + bbox["x2"]) / 2, 2), "y": bbox["y2"]}

    return {
        "id": person_id,
        "score": round(float(score), 4),
        "bbox": bbox,
        "keypoints": keypoints,
        "footPoint": foot_point,
        "headPoint": head_point,
    }


def foot_from_keypoints(keypoints: list[dict[str, Any]]) -> dict[str, float] | None:
    left = next((kp for kp in keypoints if kp["name"] == "left_ankle"), None)
    right = next((kp for kp in keypoints if kp["name"] == "right_ankle"), None)
    valid = [kp for kp in [left, right] if kp and kp["x"] > 0 and kp["y"] > 0]
    if not valid:
        return None
    return {
        "x": round(sum(kp["x"] for kp in valid) / len(valid), 2),
        "y": round(max(kp["y"] for kp in valid), 2),
    }


def head_from_keypoints(
    keypoints: list[dict[str, Any]],
    bbox: dict[str, float],
) -> dict[str, float]:
    head_names = {"nose", "left_eye", "right_eye", "left_ear", "right_ear"}
    visible = [kp for kp in keypoints if kp["name"] in head_names and kp["x"] > 0 and kp["y"] > 0]
    if visible:
        return {
            "x": round(sum(kp["x"] for kp in visible) / len(visible), 2),
            "y": round(sum(kp["y"] for kp in visible) / len(visible), 2),
        }
    return {"x": round((bbox["x1"] + bbox["x2"]) / 2, 2), "y": bbox["y1"]}
