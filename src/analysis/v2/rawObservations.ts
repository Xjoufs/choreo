export type Source = 'observed' | 'predicted' | 'review-confirmed';
export type Position = {x:number;y:number;source:Source;method:string;confidence:number};
export type Observation = {detectionIndex:number;source:'observed';confidence:number;
  bbox:{x1:number;y1:number;x2:number;y2:number};keypoints:Array<{index:number;x:number;y:number;score:number;source:'observed'}>;
  embedding:number[];embeddingProvenance:Record<string,unknown>;position:Position;cropQuality:unknown};
export type RawFrame = {frameIndex:number;timestamp:number;sourcePTS:number|null;sourceTimeScale:number|null;
  frameSHA256:string;imageSize:{width:number;height:number};detections:Observation[]};
export type RawObservations = {schema:'choreo-raw-observations-v1';caseId:string;sourcePath:string;sourceSHA256:string;
  coordinates:'image-pixels';frames:RawFrame[];runtime:unknown;reuse:unknown};

export function convertRawObservations(input: any): RawObservations {
  let previous=-Infinity;
  const frames:RawFrame[]=input.frames.map((frame:any)=>{
    if(!Number.isInteger(frame.frameIndex)||!Number.isFinite(frame.timestamp)||frame.timestamp<=previous)
      throw Error('Ordered actual source timestamps required');
    previous=frame.timestamp;
    const indexes=new Set<number>();
    const detections:Observation[]=frame.detections.map((d:any)=>{
      if(!Number.isInteger(d.detectionIndex)||indexes.has(d.detectionIndex)) throw Error('Unique detection indexes required');
      indexes.add(d.detectionIndex);
      if(!Array.isArray(d.embedding)||d.embedding.length!==512||!d.embedding.every(Number.isFinite)||
        Math.abs(d.embedding.reduce((sum:number,v:number)=>sum+v*v,0)-1)>1e-4)
        throw Error('Every observed detection requires a real normalized 512-dimensional embedding');
      const {x1,y1,x2,y2}=d.bbox;
      if(![x1,y1,x2,y2,d.confidence,d.footPoint.x,d.footPoint.y].every(Number.isFinite)||x2<=x1||y2<=y1)
        throw Error('Finite observed geometry required');
      return {detectionIndex:d.detectionIndex,source:'observed',confidence:d.confidence,bbox:{x1,y1,x2,y2},
        keypoints:d.keypoints.map((p:any)=>({index:p.index,x:p.x,y:p.y,score:p.score,source:'observed'})),
        embedding:[...d.embedding],embeddingProvenance:{...d.embeddingProvenance},
        position:{x:d.footPoint.x,y:d.footPoint.y,source:d.footPointSource==='ankles'?'observed':'predicted',
          method:d.footPointSource==='ankles'?'detected-ankle-mean':'bbox-bottom-inference',confidence:d.footPointConfidence},
        cropQuality:d.quality};
    });
    return {frameIndex:frame.frameIndex,timestamp:frame.timestamp,sourcePTS:frame.sourcePTS??null,
      sourceTimeScale:frame.sourceTimeScale??null,frameSHA256:frame.frameSHA256,imageSize:{...frame.imageSize},detections};
  });
  return {schema:'choreo-raw-observations-v1',caseId:input.caseId,sourcePath:input.sourcePath,
    sourceSHA256:input.sourceSHA256,coordinates:'image-pixels',frames,runtime:input.runtime??null,reuse:input.reuse??null};
}
