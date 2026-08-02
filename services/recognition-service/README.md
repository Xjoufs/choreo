# Recognition Service

Legacy Web/dev Docker proof-of-concept for stronger multi-person pose recognition.
The iOS native mobile path uses `modules/choreo-pose` instead and does not require this service.

This path is hidden from the default Studio UI. Set
`EXPO_PUBLIC_CHOREO_EXPERIMENTAL_WEB_CV=1` to expose the Web Debug panel. In
that explicit regression mode, the editor calls
`POST http://localhost:8787/recognize/frame` and can use the browser MediaPipe
fallback when the service is unavailable.

## Run

```powershell
docker build -t choreo-recognition services/recognition-service
docker run --rm -p 8787:8787 choreo-recognition
```

If Docker Hub times out while loading `python:3.12-slim`, configure Docker
Desktop's proxy first, or build with another reachable Python base image:

```powershell
docker build --build-arg PYTHON_BASE=mcr.microsoft.com/devcontainers/python:3.12-bookworm -t choreo-recognition services/recognition-service
```

The first request downloads `YOLO_MODEL` from Ultralytics. Override it if needed:

```powershell
docker run --rm -p 8787:8787 -e YOLO_MODEL=yolo11n-pose.pt choreo-recognition
```

## API

`POST /recognize/frame`

```json
{
  "imageBase64": "data:image/jpeg;base64,...",
  "expectedPeople": 4,
  "timestamp": 13.2
}
```

Response points are image-pixel coordinates. Face/head points are debug or
fallback helpers only; the editor should use foot or bbox-bottom points for
stage placement whenever available.
