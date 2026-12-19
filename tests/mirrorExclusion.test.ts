import assert from "node:assert/strict";
import test from "node:test";
import { extendLine, inMirror, boxInMirror, mirrorSideTooThin, mirrorCoversMost, filterMirrorDetections, suggestMirrorSide } from "../src/cv/mirrorExclusion";
import { maxNamingsFor } from "../src/cv/anchorChoice";
import { createMockVideoDetection } from "../src/native/videoDetection";

test("镜面按脚下分侧，线延长至边缘；不划线保留输入引用和原始检测", () => {
  const m={a:{x:.2,y:.2},b:{x:.2,y:.8},sidePoint:{x:0,y:0}};
  const data=createMockVideoDetection("coreml",2,2);
  const box={x1:0,x2:10,y1:0,y2:20};
  assert.deepEqual(extendLine(m.a,m.b),[{x:.2,y:0},{x:.2,y:1}]);
  assert.ok(inMirror({x:.1,y:.9},m));
  assert.ok(boxInMirror(box,{width:100,height:100},m));
  assert.ok(mirrorCoversMost([box],{width:100,height:100},m));
  assert.ok(!mirrorSideTooThin(m));
  assert.ok(mirrorSideTooThin({...m,a:{x:.02,y:0},b:{x:.02,y:1}}));
  for(const f of data.frames) f.detections.push({...f.detections[0],bbox:box});
  assert.equal(filterMirrorDetections(data,null),data);
  const out=filterMirrorDetections(data,m);
  assert.ok(out.frames.every(f=>f.detections.every(d=>!boxInMirror(d.bbox,out.imageSize,m))));
  assert.equal(suggestMirrorSide(data,2),"left");
  assert.deepEqual([maxNamingsFor(8),maxNamingsFor(9)],[8,12]);
});
