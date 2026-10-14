import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root=path.resolve(process.argv[2]??'.tmp-tests/research/2026-10-13-marker-layout');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const preregPath=path.resolve('.tmp-tests/research/2026-10-11-ground-roi-r2/PREREGISTERED_INPUTS.json');
const prereg=read(preregPath),catalogPath=path.resolve('.tmp-tests/research/2026-10-10-slot-spread/video-catalog.json');
const catalog=read(catalogPath),cases=[],records=[];
const median=a=>{const s=[...a].sort((a,b)=>a-b);return(s[Math.floor((s.length-1)/2)]+s[Math.ceil((s.length-1)/2)])/2;};
fs.mkdirSync(path.join(root,'annotation','frames'),{recursive:true});
for(const input of prereg.rawAndSetup){
  const gtInfo=prereg.groundTruth.find(g=>g.caseId===input.caseId).current;
  for(const file of [input.raw,input.setup,gtInfo])if(hash(file.path)!==file.sha256)throw Error('Frozen input changed: '+file.path);
  const raw=read(input.raw.path),setup=read(input.setup.path),gt=read(gtInfo.path);
  const cameraInput=read(path.resolve('.tmp-tests/research/2026-10-12-camera-r4/inputs',input.caseId+'.json'));
  const source=catalog.cases.find(c=>c.id===input.caseId),K=cameraInput.expectedPeople;
  if(source.sourceSHA256!==raw.sourceSHA256||setup.sourceSHA256!==raw.sourceSHA256||gt.sourceSHA256!==raw.sourceSHA256)
    throw Error('Video identity mismatch');
  cases.push({caseId:input.caseId,K,raw:input.raw,setup:input.setup,groundTruth:gtInfo,
    sourcePath:raw.sourcePath,sourceSHA256:raw.sourceSHA256,sourceFrameCount:source.frameTimes.length});
  gt.formations.forEach((interval,index)=>{
    const markerTime=(interval.start+interval.end)/2;
    const sourceFrameIndex=source.frameTimes.reduce((best,t,i)=>Math.abs(t-markerTime)<Math.abs(source.frameTimes[best]-markerTime)-1e-12?i:best,0);
    const timestamp=source.frameTimes[sourceFrameIndex];
    const nearest=raw.frames.reduce((best,f)=>Math.abs(f.timestamp-timestamp)<Math.abs(best.timestamp-timestamp)-1e-12?f:best);
    const scaleDetections=[...nearest.detections].sort((a,b)=>b.confidence-a.confidence||a.detectionIndex-b.detectionIndex).slice(0,K);
    if(!scaleDetections.length)throw Error('No RAW bbox scale: '+input.caseId);
    const id=input.caseId+'-'+String(index+1).padStart(2,'0');
    records.push({id,caseId:input.caseId,intervalIndex:index,interval:{start:interval.start,end:interval.end},
      shortInterval:interval.end-interval.start<1,markerTime,timestamp,sourceFrameIndex,
      framePath:path.join(root,'annotation','frames',id+'.png'),imageSize:nearest.imageSize,
      expectedPeople:K,sourceSHA256:raw.sourceSHA256,
      normalizationHeight:median(scaleDetections.map(d=>d.bbox.y2-d.bbox.y1)),
      normalizationFrame:{frameIndex:nearest.frameIndex,timestamp:nearest.timestamp,
        detectionIndexes:scaleDetections.map(d=>d.detectionIndex),fewerThanK:scaleDetections.length<K},
      points:Array.from({length:K},()=>({status:'pending',x:null,y:null,reason:''})),confirmed:false,source:'unreviewed',notes:''});
  });
}
const request={schema:'choreo-marker-annotation-manifest-v1',config:{path:path.join(root,'CONFIG.json'),sha256:hash(path.join(root,'CONFIG.json'))},
  provenance:{preregisteredInputs:{path:preregPath,sha256:hash(preregPath)},sourcePTS:{path:catalogPath,sha256:hash(catalogPath)}},
  cases,records};
fs.writeFileSync(path.join(root,'FRAME_REQUESTS.json'),JSON.stringify(request,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({event:'midpoint_schedule_created',frames:records.length,points:records.reduce((n,r)=>n+r.expectedPeople,0),
  cases:cases.map(c=>({caseId:c.caseId,K:c.K,markers:records.filter(r=>r.caseId===c.caseId).map(r=>({id:r.id,midpoint:r.markerTime,sourcePTS:r.timestamp}))}))}));
