import {framePositions} from './stageGeometry.ts';
import type {StageSetup} from './stageGeometry.ts';
import type {RawFrame} from './rawObservations.ts';
import type {MotionFrame} from './localSlotSpread.ts';

export type SlotStageSetup=StageSetup&{stageDepthToWidth?:number};

export function prepareLocalSlotInput(frames:readonly RawFrame[],setup:SlotStageSetup|null){
  const ratio=setup?.stageDepthToWidth;
  if(ratio!==undefined&&(!Number.isFinite(ratio)||ratio<=0))throw Error('Positive stageDepthToWidth required');
  const calibrated=!!setup?.stageCorners&&ratio!==undefined;
  const unit:'stage-width'|'bbox-height'=calibrated?'stage-width':'bbox-height';
  // Four image corners alone do not determine the physical depth/width ratio.
  const geometrySetup=calibrated?setup:setup?{roiPolygon:setup.roiPolygon??setup.stageCorners}:null;
  const motionFrames:(MotionFrame&{excludedByROI:number})[]=frames.map(frame=>{
    const geometry=framePositions(frame,geometrySetup);
    return {frameIndex:frame.frameIndex,timestamp:frame.timestamp,excludedByROI:geometry.excludedByROI,
      points:geometry.positions.map(point=>{
        const box=frame.detections.find(d=>d.detectionIndex===point.frameDetectionIndex)!.bbox;
        return {x:calibrated?point.x:point.x*frame.imageSize.width,
          y:calibrated?point.y*ratio!:point.y*frame.imageSize.height,
          boxHeight:box.y2-box.y1,source:point.source,confidence:point.confidence,observationIndex:point.frameDetectionIndex};
      })};
  });
  return {unit,motionFrames,perspectiveStatus:calibrated?'rectified-with-declared-aspect':
    (geometrySetup?.roiPolygon?'uncorrected-roi-only':'uncorrected-no-roi')};
}
