import assert from "node:assert/strict";
import test from "node:test";
import { extendLine, inMirror, boxInMirror, mirrorSideTooThin, mirrorCoversMost, filterMirrorDetections, suggestMirrorSide, normalizeBoxes, mirrorBoxes } from "../src/cv/mirrorExclusion";
import { maxNamingsFor } from "../src/cv/anchorChoice";
import { createMockVideoDetection } from "../src/native/videoDetection";

test("镜面按脚下分侧，线延长至边缘；不划线保留输入引用和原始检测", () => {
  const m={a:{x:.2,y:.2},b:{x:.2,y:.8},sidePoint:{x:0,y:0}};
  const data=createMockVideoDetection("coreml",2,2);
  const box={x1:0,x2:10,y1:0,y2:20};
  assert.deepEqual(extendLine(m.a,m.b),[{x:.2,y:0},{x:.2,y:1}]);
  assert.ok(inMirror({x:.1,y:.9},m));
  const [shown]=normalizeBoxes([{bbox:[box.x1,box.y1,box.x2,box.y2]}],{width:100,height:100});
  assert.ok(boxInMirror(shown,m));
  assert.ok(mirrorCoversMost([shown],m));
  assert.ok(!mirrorSideTooThin(m));
  assert.ok(mirrorSideTooThin({...m,a:{x:.02,y:0},b:{x:.02,y:1}}));
  for(const f of data.frames) f.detections.push({...f.detections[0],bbox:box});
  assert.equal(filterMirrorDetections(data,null),data);
  const out=filterMirrorDetections(data,m);
  assert.ok(data.frames.every(f=>f.detections.length>2), "每帧都有一个被线划掉的框");
  assert.ok(out.frames.every((f,i)=>f.detections.length===data.frames[i].detections.length-mirrorBoxes(data,f.timestamp,m).length && !f.detections.some(d=>d.bbox===box)));
  assert.equal(suggestMirrorSide(data,2),"left");
  assert.deepEqual([maxNamingsFor(8),maxNamingsFor(9)],[8,12]);
});

// 盲测第 2 轮 1.2：划线页把归一化的框连同像素尺寸一起交给分侧判断，框被再除一次全缩到左上角，
// 于是含左上角的那一侧总是「框住了大部分人」，另一侧永远不警告。
test("归一化的框直接分侧：线在头顶上方时选墙面不算框住人，选有人的一侧才算", () => {
  const size={width:1280,height:720};
  // 6 个人站在下半幅（像素框）；画面上显示的是归一化后的框。
  const pixel=[256,384,512,640,768,896].map(x1=>({bbox:[x1,324,x1+77,612] as [number,number,number,number]}));
  const shown=normalizeBoxes(pixel,size);
  const line={a:{x:.05,y:.3},b:{x:.95,y:.3}};
  const wall={...line,sidePoint:{x:.5,y:.1}}, people={...line,sidePoint:{x:.5,y:.8}};
  assert.deepEqual(shown.map(b=>boxInMirror(b,wall)),[false,false,false,false,false,false]);
  assert.equal(mirrorCoversMost(shown,wall),false);
  assert.deepEqual(shown.map(b=>boxInMirror(b,people)),[true,true,true,true,true,true]);
  assert.equal(mirrorCoversMost(shown,people),true);
  // 竖线只划掉最左边一个人：1/6 不算大部分；划掉 4 个才算。
  const leftOne={a:{x:.25,y:0},b:{x:.25,y:1},sidePoint:{x:0,y:.5}};
  assert.deepEqual(shown.map(b=>boxInMirror(b,leftOne)),[true,false,false,false,false,false]);
  assert.equal(mirrorCoversMost(shown,leftOne),false);
  assert.equal(mirrorCoversMost(shown,{a:{x:.6,y:0},b:{x:.6,y:1},sidePoint:{x:0,y:.5}}),true);
  // 画面里一个框都没有：说不上「框住了大部分人」。
  assert.equal(mirrorCoversMost([],wall),false);
});

test("像素检测框和画面上的归一化框分到同一侧；像素框不能直接交给归一化的判断", () => {
  const data=createMockVideoDetection("coreml",2,2);
  const size=data.imageSize;
  const line={a:{x:.05,y:.3},b:{x:.95,y:.3},sidePoint:{x:.5,y:.1}};
  // 一个脚在线上方的倒影（上 1/5 幅），加进每一帧。
  const reflection={x1:size.width*.4,y1:size.height*.05,x2:size.width*.5,y2:size.height*.2};
  for(const f of data.frames) f.detections.push({...f.detections[0],bbox:reflection});
  const kept=filterMirrorDetections(data,line);
  for(const [i,f] of data.frames.entries()){
    const shown=normalizeBoxes(f.detections.map(d=>({bbox:[d.bbox.x1,d.bbox.y1,d.bbox.x2,d.bbox.y2] as [number,number,number,number]})),size);
    const gray=shown.filter(b=>boxInMirror(b,line));
    assert.equal(kept.frames[i].detections.length,f.detections.length-gray.length);
    assert.deepEqual(mirrorBoxes(data,f.timestamp,line).map(({x1,y1,x2,y2})=>({x1,y1,x2,y2})),gray.map(({x1,y1,x2,y2})=>({x1,y1,x2,y2})));
    assert.equal(gray.length,1);
  }
  // 类型上分开：检测结果里的像素框没有归一化的记号，编译不过（这一行不报错时 build:tests 会失败）。
  // @ts-expect-error 像素框要先 normalizeBoxes
  boxInMirror(reflection,line);
  // @ts-expect-error 像素框要先 normalizeBoxes
  mirrorCoversMost([reflection],line);
});
