import test from 'node:test';
import assert from 'node:assert/strict';
import {fitReference,matchLayout,stableIntervalCost,buildStableCostTable,segmentGlobally,downsampleFrames,mergeSameLayout} from './globalSegmentation.ts';
const point=(x,y=0,boxHeight=100,confidence=1,observationIndex=0)=>({x,y,boxHeight,confidence,observationIndex,source:'observed'});
const frames=(xs,step=.2)=>xs.map((values,i)=>({timestamp:i*step,frameIndex:i,points:values.map((x,j)=>point(x,0,100,1,j))}));
test('Hungarian is permutation invariant, cardinality limited, extras free',()=>{
  const r=[point(0),point(100)];
  assert.equal(matchLayout(r,[point(99),point(999),point(1)]).reduce((n,p)=>n+p.distance,0),.02);
  assert.equal(matchLayout(r,[]).length,0);
  assert.equal(matchLayout(r,[point(99)]).length,1);
});
test('reference uses maximum-count earliest frame and exactly two median updates',()=>{
  const f=frames([[0],[100,0],[10,110],[1000,20]]);
  const fit=fitReference(f,2);
  assert.equal(fit.initialFrameIndex,1);assert.equal(fit.iterations,2);
  assert.equal(fit.reference.length,2);
  assert.deepEqual(fit.reference.map(p=>p.x),[110,5]);
});
test('reference selects top K confidence; fewer than K never fabricated',()=>{
  const f=frames([[0,50,100]]);f[0].points[0].confidence=.1;
  assert.deepEqual(fitReference(f,2).reference.map(p=>p.x),[50,100]);
  assert.equal(fitReference(frames([[0],[1]]),3).reference.length,1);
});
test('capped matched distances, missing relative to K, extra points free',()=>{
  const f=frames([[0,100],[0],[0,100,999],[1000,1100],[]]);
  const result=stableIntervalCost(f,[point(0),point(100)],2,[.3,.5,1],1);
  assert.deepEqual(result.costs,[3.6,4,5]);assert.equal(result.missingPoints,3);
});
test('DP is globally minimal across all legal alternating partitions',()=>{
  const table=buildStableCostTable(frames([[0],[0],[90],[200],[200],[200]]),1,[.3],1,0,1.2);
  const brute=(i,previousStable)=>{
    if(i===table.frameCount)return 0;
    let best=.15+brute(i+1,false);
    if(!previousStable)for(let j=i+1;j<=table.frameCount;j++)if(table.edges[j]-table.edges[i]>=.35-1e-9)
      best=Math.min(best,table.costs[0][i][j-i-1]+.05+brute(j,true));
    return best;
  };
  const result=segmentGlobally(table,0,.15,.05,.35);
  assert.ok(Math.abs(result.totalCost-brute(0,false))<1e-9);
  for(const s of result.stableSegments)assert.ok(s.end-s.start>=.35-1e-9);
  for(let i=1;i<result.stableSegments.length;i++)assert.ok(result.stableSegments[i].firstFrame>result.stableSegments[i-1].lastFrame+1);
});
test('all stationary, all transition, short clips and empty observations',()=>{
  const table=buildStableCostTable(frames([[0],[0],[0],[0]]),1,[.3],1,0,.8);
  assert.equal(segmentGlobally(table,0,.2,.01,.5).stableSegments.length,1);
  assert.equal(segmentGlobally(table,0,.2,100,.5).stableSegments.length,0);
  assert.equal(segmentGlobally(table,0,.2,0,2).stableSegments.length,0);
  const missing=buildStableCostTable(frames([[],[],[],[]]),2,[.3],1,0,.8);
  assert.equal(segmentGlobally(missing,0,.2,0,.5).stableSegments.length,0);
});
test('downsampling takes existing nearest frames without smoothing or duplication',()=>{
  const f=frames([[0],[1],[2],[3],[4],[5]],.1);
  assert.deepEqual(downsampleFrames(f,5).map(x=>x.frameIndex),[0,2,4]);
  assert.equal(downsampleFrames(f,5)[1],f[2]);
});
test('merging requires full K matching and uses absolute image position',()=>{
  const f=frames([[0,100],[0,100],[0,100],[0,100],[0,100],[0,100],[200,300],[200,300]],.2);
  const result=mergeSameLayout([{start:0,end:.3},{start:.6,end:1},{start:1.2,end:1.4}],f,2,.1);
  assert.deepEqual(result.segments,[{start:0,end:1},{start:1.2,end:1.4}]);
  assert.equal(result.decisions.length,2);
  assert.equal(mergeSameLayout([{start:0,end:.3},{start:.6,end:1}],frames([[0],[0],[0],[0],[0],[0]]),2,.1).segments.length,2);
});
