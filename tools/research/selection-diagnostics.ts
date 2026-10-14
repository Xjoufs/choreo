export function selectionDiagnostic(frames:any[],setup:any,config:any):any {
  const p=setup.proxyPoint,contains=(d:any)=>p.x>=d.bbox.x1&&p.x<=d.bbox.x2&&p.y>=d.bbox.y1&&p.y<=d.bbox.y2;
  const trusted=(d:any)=>d.keypoints.filter((k:any)=>[5,6,11,12].includes(k.index)&&k.score>=config.trustedKeypointScore).length;
  const reliable=(d:any)=>d.confidence>=config.reliableDetectionConfidence&&trusted(d)>=config.minimumTorsoPoints;
  const first=frames[0],covering=first.detections.filter(contains);
  const own=first.detections.find((d:any)=>d.detectionIndex===setup.firstFrameOwnDetectionIndex);
  const classification=!own?'a':own.confidence<config.reliableDetectionConfidence?'b':
    !contains(own)||covering.length>1?'c':'no-miss';
  const timeline=frames.filter(f=>f.timestamp-first.timestamp<=config.maximumSeconds).map(f=>({
    frameIndex:f.frameIndex,timestamp:f.timestamp,pointContainingDetections:f.detections.filter(contains).map((d:any)=>({
      detectionIndex:d.detectionIndex,confidence:d.confidence,trustedTorsoPoints:trusted(d),reliableGeometry:reliable(d)}))}));
  const earliestGeometry=timeline.find(f=>f.pointContainingDetections.some((d:any)=>d.reliableGeometry));
  let distinct=null;
  if(setup.earliestDistinctTargetCandidate){
    const declared=setup.earliestDistinctTargetCandidate,frame=frames.find(f=>f.frameIndex===declared.frameIndex);
    const candidate=frame?.detections.find((d:any)=>d.detectionIndex===declared.detectionIndex);
    if(!candidate||frame.timestamp-first.timestamp>config.maximumSeconds||!contains(candidate)||!reliable(candidate))
      throw Error('Declared visual candidate must have actual reliable observed geometry within 2 seconds');
    distinct={frameIndex:frame.frameIndex,timestamp:frame.timestamp,detectionIndex:candidate.detectionIndex,
      confidence:candidate.confidence,trustedTorsoPoints:trusted(candidate),source:'observed',
      association:'visual diagnostic candidate; not identity GT and not actual user-click confirmation'};
  }
  return {classification,classificationScope:'Detector output >=0.1 only; cannot exclude an unretained score below 0.1',
    proxyPoint:p,proxyStatus:'unconfirmed-proxy-not-user-click',ownFirstFrameDetectionPresent:!!own,
    firstFrameCoveringDetectionIndexes:covering.map((d:any)=>d.detectionIndex),pointOverlapRisk:covering.some((d:any)=>d!==own),
    earliestAnyReliablePointCoverage:earliestGeometry?.timestamp??null,earliestDistinctReliableCandidate:distinct,
    reliableDefinition:config,timeline};
}
