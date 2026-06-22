# Native Direction Evaluation

## Recommendation

Native should not become a full AI choreography editor in the next phase. The next Native milestone should be a read-only rehearsal viewer that consumes Web-produced choreography data.

## Native Should Do

- Import or open a Web-exported `.dance` project.
- Show video time, formation name, dancer count, and stage positions.
- Let performers step through saved formations during rehearsal.
- Offer lightweight viewing controls: previous/next formation, play/pause, speed, and fullscreen stage view.
- Optionally allow local notes or checkmarks after the Web workflow is stable.

## Native Depends On Web For

- Video upload and project setup.
- Four-point calibration.
- Docker YOLO Pose recognition.
- AI candidate debugging and quality review.
- Final confirmed formations and timestamps.
- Exported project schema.

## Native Should Not Do Yet

- Run Docker AI locally.
- Rebuild the full Web AI Inspector.
- Perform model comparison or service orchestration.
- Own the canonical formation editing workflow.
- Add mobile-only recognition unless a server/cloud model plan is approved later.

## Why

The current bottleneck is not mobile UI. The product still needs Web workflow polish, calibration reliability, and a 15-frame recognition baseline. Shipping a Native AI editor now would duplicate unstable parts of the system and make debugging harder.

## Next Native Entry Point

Start Native only after:

1. Web confirms the main flow: upload -> calibrate -> Docker AI -> adjust -> confirm -> save/export.
2. The 15-frame baseline identifies whether calibration, candidate selection, or model recall is the next constraint.
3. The exported project schema is stable enough for a viewer.

