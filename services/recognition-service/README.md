# Recognition Service

Local Docker proof-of-concept for stronger multi-person pose recognition.

The Studio Editor calls `POST http://localhost:8787/recognize/frame` first. If
the service is unavailable, the app shows an explicit error and lets the user
run the existing MediaPipe web fallback.

## Run

```powershell
docker build -t choreo-recognition services/recognition-service
docker run --rm -p 8787:8787 choreo-recognition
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
