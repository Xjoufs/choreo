import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { authorizeCase, authorizePath } from './funnel-policy.ts';
import { analyzeGraph } from './funnel-graph.ts';
import { summarizeFormation } from './funnel-formation-summary.ts';

type Json = Record<string, any>;
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const hash = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function write(file: string, data: any) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  assert.deepEqual(read(file), data);
}
export function detectionFunnel(input: Json) {
  const first = input.frames[0];
  const seedPoints = input.seeds.flatMap((seed: Json) => {
    const detection = first?.detections.find((d: Json) => d.detectionIndex === seed.detectionIndex);
    return detection ? [{roleId:seed.roleId,x:(detection.bbox.x1+detection.bbox.x2)/2,
      y:(detection.bbox.y1+detection.bbox.y2)/2,source:'review-confirmed',scope:'initial setup only'}] : [];
  });
  const frames = input.frames.map((frame: Json) => ({frameIndex:frame.frameIndex,timestamp:frame.timestamp,
    rawDetectionCount:frame.detections.length, source:'observed',
    nearSelectedCount:frame.detections.filter((d: Json) => seedPoints.some((p: Json) =>
      p.x>=d.bbox.x1 && p.x<=d.bbox.x2 && p.y>=d.bbox.y1 && p.y<=d.bbox.y2)).length}));
  return {seedPoints,frames,rawDetectionCount:frames.reduce((n: number,f: Json)=>n+f.rawDetectionCount,0),
    nearSelectedCount:frames.reduce((n: number,f: Json)=>n+f.nearSelectedCount,0),
    definition:'Static first-selected box centers contained by current bboxes; screening only, not selected-dancer recall',
    missingInitialTargetsHaveNoInventedBox:true,identityCorrectnessVerified:false};
}
export function largestLosses(rows: Json[]) {
  return rows.filter(row=>Number.isFinite(row.lost)).map((row):Json=>({...row,rate:row.denominator ? row.lost/row.denominator:null}))
    .sort((a,b)=>b.lost-a.lost).slice(0,2);
}
function commandEvent(out: string, name: string, command: string[]) {
  const eventPath = path.join(out, 'commands', name+'.json');
  if (fs.existsSync(eventPath)) return read(eventPath);
  const startedAt = new Date().toISOString();
  const result = spawnSync(command[0], command.slice(1), {encoding:'utf8',windowsHide:true,maxBuffer:64*1024*1024,timeout:300000});
  const event = {event:'command_execution',name,command,startedAt,endedAt:new Date().toISOString(),pid:result.pid,
    exitCode:result.status,signal:result.signal,error:result.error?.message??null,stdout:result.stdout??'',stderr:result.stderr??''};
  write(eventPath,event);
  console.log(JSON.stringify({name,exitCode:event.exitCode,error:event.error}));
  return event;
}
function treeHashes(roots: string[]) {
  const files: Json = {};
  function walk(directory: string) {
    for (const entry of fs.readdirSync(directory,{withFileTypes:true})) {
      const file=path.join(directory,entry.name);
      if (entry.isDirectory()) walk(file); else if (entry.isFile()) files[file]=hash(file);
    }
  }
  roots.forEach(walk); return files;
}
function hypotheses(graph: Json, formation: Json|null, event: Json|null, initialization: Json) {
  const usability=graph.usability, native=graph.graph.nativeOutputAvailable;
  const edges=native ? graph.graph.nodes.flatMap((n: Json)=>n.incomingEdges):[];
  const conflicts=native ? graph.graph.components.rows.filter((c: Json)=>c.conflicts.length):[];
  const samples=graph.calibration.seedComponentCosines;
  return {
    H1:{verdict:formation?.summary.presence.fullAdmittedRate===1?'不支持':usability.rejectedCount>0?'支持':'不支持',numbers:{nodes:usability.deduplicatedNodeCount,
      usable:usability.usableCount,rejected:usability.rejectedCount,reasons:usability.reasonHistogram},
      limitation:'可用性过滤确实存在；全员覆盖100%的素材不支持其是本例身份瓶颈。全体节点含未选中人员，不证明所有被拒节点应通过。'},
    H2:{verdict:native?(graph.graph.noObservedAssignmentSlots>0?'支持':'不支持'):'数据不足',numbers:{edges:native?edges.length:null,maximumEdgeGap:native?Math.max(0,...edges.map((e: Json)=>e.gapSeconds)):null,
      unknownReasons:graph.graph.unknownReasonHistogram,contexts:graph.graph.contextRoots.contextCount},
      limitation:'0.15秒邻接限制由源码确认；只有出现unknown的素材支持它是实际瓶颈。未运行长间隔重识别替代方案。'},
    H3:{verdict:native?(conflicts.length?'支持':'不支持'):'数据不足',numbers:{conflictedComponents:native?conflicts.length:null,
      conflictedNodes:native?conflicts.reduce((n:number,c:Json)=>n+c.members.length,0):null,
      conflictHistogram:graph.graph.components.conflictHistogram}},
    H4:{verdict:native && samples.some((s:Json)=>s.samples.length)?
      (samples.some((s:Json)=>s.belowRoleTauCount>0)?'支持':'不支持'):
      event?.exitCode===2 && /calibration/i.test(event.stderr)?'支持':'数据不足',
      numbers:{gate:graph.calibration.roleGate,edgeGate:graph.calibration.edgeGate,
        early:graph.calibration.nativeEarlyCalibration,perRole:samples.map((s:Json)=>({roleId:s.roleId,tau:s.roleTau,
          sampleCount:s.samples.length,belowTau:s.belowRoleTauCount,fraction:s.samples.length?s.belowRoleTauCount/s.samples.length:null,
          distribution:s.distribution})),initialization,nativeExit:event?.exitCode??null,nativeStderr:event?.stderr??null},
      limitation:'支持项仅是同帧jitter门限与长时外观分布不匹配，不等于证明earlyCalibration在这些成功运行中throw。仅用seed分量，无人工身份真值；缺首帧目标时该gate仅覆盖已检出的子集，未用于K人身份执行。'},
    H5:{verdict:formation?(formation.summary.presence.fullAdmittedRate<1?'支持':'不支持'):'数据不足',numbers:formation?{dropCounts:formation.gates.counts,
      fullAdmittedFrames:formation.summary.presence.fullAdmittedFrames,frames:formation.summary.presence.frameCount,
      longestSeconds:formation.summary.presence.longestFullAdmittedSeconds,stableSegments:formation.baseline.segmentCount,
      formations:formation.baseline.formationCount,median20PercentCandidates:formation.research.candidateCountBeforeCap}:null,
      limitation:'全员100%且成功成段的素材不支持本层导致失败；缺人/复核拒绝可量化。占位坐标参与距离是源码事实，不能隔离为实测主因，因为严格复核可能先拒绝该帧。'}
  };
}
function renderReport(result: Json) {
  const cases=result.cases;
  const cell=(value:any)=>value===null||value===undefined?'未执行 / 数据不足':typeof value==='number'?String(Math.round(value*1e6)/1e6):String(value);
  const rows: Array<[string,(c:Json)=>any]> = [
    ['抽样真实帧数',c=>c.detection.frames.length],['a 原始检测数',c=>c.detection.rawDetectionCount],
    ['a 首帧选人静态邻域检测',c=>c.detection.nearSelectedCount],['b 去重节点 / usable',c=>`${c.graph.usability.deduplicatedNodeCount} / ${c.graph.usability.usableCount}`],
    ...['missing-trusted-ankle','unclean-crop','missing-trusted-torso','low-detection-confidence','missing-or-invalid-embedding'].map(reason=>
      [reason,(c:Json)=>c.graph.usability.reasonHistogram[reason]??0] as [string,(c:Json)=>any]),
    ['c 外观边 / 姿态边',c=>c.metrics.edgeCounts?`${c.metrics.edgeCounts.appearance} / ${c.metrics.edgeCounts.pose}`:null],
    ['d 分量总数 / 有角色 / 冲突',c=>c.metrics.components?`${c.metrics.components.total} / ${c.metrics.components.withRole} / ${c.metrics.components.conflicted}`:null],
    ['d 冲突覆盖节点',c=>c.metrics.components?.conflictedNodes],['e seed / tracked / reacquired / unknown',c=>c.metrics.states?JSON.stringify(c.metrics.states):null],
    ['f 原生转换丢弃',c=>c.formation?JSON.stringify(c.formation.summary.nativeConversionRejects):null],
    ['f 全员 admitted 帧 / 比例',c=>c.formation?`${c.formation.summary.presence.fullAdmittedFrames} / ${(c.formation.summary.presence.fullAdmittedRate*100).toFixed(2)}%`:null],
    ['f 最长连续全员秒数',c=>c.formation?.summary.presence.longestFullAdmittedSeconds],
    ['g 稳定段 / 队形 / 过渡',c=>c.formation?`${c.formation.baseline.segmentCount} / ${c.formation.baseline.formationCount} / ${c.formation.baseline.transitionCount}`:null],
    ['仅去脚踝：无入边节点减少',c=>c.graph.ankleCounterfactual.noIncomingNodeCountReduction],
    ['20% 缺人＋中位数候选段',c=>c.formation?.research.candidateCountBeforeCap]
  ];
  let report=`# 第 0 步：漏斗诊断\n\n生成时间：${result.generatedAt}（用户日期 2026-10-09，Asia/Tokyo）。\n\n`+
    `## 结论与验收状态\n\n**${result.acceptance.completeFunnels?'完整漏斗已生成':'未达到全部开发视频完整漏斗验收'}**。只读原视频及两份产品源码；封存集未加载。\n\n`+
    `Windows/WSL PyTorch CPU 检测和 OSNet、Linux Foundation Swift 身份链、离线 TypeScript 队形回放是不同证据层。未执行 Core ML 等价性、iPhone、EAS、TestFlight、Git 提交/推送。\n\n`+
    `## 逐层数字（按 case；不平均）\n\n| 层 | ${cases.map((c:Json)=>c.id).join(' | ')} |\n|---|${cases.map(()=> '---:').join('|')}|\n`;
  report+=rows.map(([name,get])=>`| ${name} | ${cases.map((c:Json)=>cell(get(c))).join(' | ')} |`).join('\n')+'\n\n';
  report+='邻域定义是首帧已匹配所选检测框中心是否落在当前检测框内；不是目标召回率，重叠框可能重复，首帧未检出的人没有虚构邻域。usable 原因是多标签直方图，不能相加当总丢失。\n\n';
  for(const c of cases) {
    report+=`## ${c.id}\n\n状态：${c.status}；初始化：${JSON.stringify(c.initialization)}。\n\n`+
      `最大两层损失（单位明确，不相加）：${c.largestLosses.map((x:Json)=>`${x.stage} ${x.lost}/${x.denominator} ${x.unit}`).join('；')||'数据不足'}。\n\n`;
    report+=`所选 K 人可归属的后段损失：${c.selectedSlotLosses.map((x:Json)=>`${x.stage} ${cell(x.lost)}/${cell(x.denominator)}`).join('；')}。无角色匿名节点含旁观者，不能全部算作误丢舞者；unknown也不是已证明的错误ID。\n\n`;
    for(const [h,v] of Object.entries(c.hypotheses) as [string,Json][]) report+=`- **${h}：${v.verdict}**。数字：\`${JSON.stringify(v.numbers)}\`。${v.limitation??''}\n`;
    report+=`\n脚踝模拟：baseline pose-edge parity=${c.graph.ankleCounterfactual.baselinePoseEdgeParity}；断链点减少=${cell(c.graph.ankleCounterfactual.noIncomingNodeCountReduction)}。只模拟姿态边，不合成脚点，不声称身份恢复。\n\n`;
    if(c.formation) report+=`20% 模拟：生产严格段 ${c.formation.baseline.segmentCount} → 研究候选 ${c.formation.research.candidateCountBeforeCap}；这是缺人＋中位数＋共同观测距离及身份/投影屏障的复合敏感性，不是单变量效应或正确队形证明。\n\n`;
  }
  report+='## 输入、来源、SHA-256、可用层\n\n| case | 来源 / 绝对路径 | SHA-256 | 层 |\n|---|---|---|---|\n';
  for(const c of cases) for(const item of c.inventory) report+=`| ${c.id} | ${item.origin}: \`${item.path}\` | \`${item.sha256}\` | ${item.layers.join(', ')} |\n`;
  report+='\n## 实际命令与失败\n\n所有 stdout、stderr、退出码保留在 `funnel.json.commandEvents` 和 `commands/`；首帧旧失败记录位于 `setup/first-frames-command-events.json`。\n\n';
  for(const event of result.commandEvents) report+=`- exit=${event.exitCode??'spawn error'}；\`${JSON.stringify(event.command)}\`\n`;
  report+=`\n配置 SHA-256：\`${result.config.sha256}\`；提取时冻结配置 SHA-256：\`${result.config.extractionSha256}\`。后续只补齐既有生产默认 2 秒/16 段选项，未改变检测、裁剪、特征或关联阈值；已核对两配置 extraction/graph/formation 完全一致。\n\n`+
    `## 未完成、失败、风险与下一步\n\n`+
    `- 首帧缺目标或原生校准抛错时，c–g 保持未执行/数据不足，不能填写假 0；不减少 K、不补造检测、不使用未来标签。\n`+
    `- observed/predicted/review-confirmed 分开；unknown 是缺证据，不是第四种已确认输出。lost 占位排除在 observed；未计算身份正确率，没有人工真值。\n`+
    `- 优先解决本次实测首帧设置不完整与最早失败层，再研究保守短轨迹/已知 K 的全局分配；不得用后端修补掩盖前端漏检。\n`+
    `- 校准比较仅限 seed 分量，幸存者偏差明显。长间隔样本为 0 时无法判断 tau 偏严；不能用同帧 jitter 证明时变可靠性。\n`+
    `- 缺物理舞台标定；本报告不能证明地面队形正确。旧 .dance 仅为离线持久化产物。\n`+
    `- 修改清单：${result.researchFiles.map((x:Json)=>'`'+x.path+'`').join('、')}，以及仅更新最新记录的 \`${result.documentationUpdate.path}\`。既有 funnel-formation.ts 为只读依赖，不在改动清单。源码只读核对结果：${result.productSourceUnchanged}。\n`;
  return report;
}
export async function runFunnel(manifestPath: string, out: string) {
  manifestPath=path.resolve(manifestPath);out=path.resolve(out);
  const base=path.dirname(manifestPath),manifest=read(manifestPath),policy=read(manifest.policyPath);
  const configPath=fileURLToPath(new URL('./funnel.config.json',import.meta.url)),config=read(configPath);
  const extractionPath=path.resolve(base,manifest.extractionConfigPath),extractionConfig=read(extractionPath);
  for(const field of ['extraction','graph','formation']) assert.deepEqual(config[field],extractionConfig[field]);
  for(const item of manifest.cases) authorizeCase(policy,item.id);
  const sourceRoots=[path.resolve('src'),path.resolve('modules'),path.join(manifest.legacyRoot,'candidate/src'),path.join(manifest.legacyRoot,'candidate/modules')];
  const before=treeHashes(sourceRoots);write(path.join(out,'product-source-before.json'),before);
  const configHash=hash(configPath), inventoryPins:Json[]=[];
  function loadInput(item:Json,key:string,layers:string[]) {
    if(!item[key])return null;
    const file=path.resolve(base,item[key]); authorizePath(policy,item.id,file);authorizePath(policy,item.id,fs.realpathSync(file));
    const pin={path:file,sha256:hash(file),layers,origin:file.startsWith(out+path.sep)?'new dev-only extraction':'existing ten-hour artifact'};
    inventoryPins.push(pin);item.inventory.push(pin);return read(file);
  }
  const posix=(file:string)=>'/mnt/'+path.resolve(file)[0].toLowerCase()+path.resolve(file).slice(2).replaceAll('\\','/');
  const toolchain=path.resolve('.tmp-tests/yolo-local-engine-20261002/repair-20261003/toolchain');
  const wsl=['C:/WINDOWS/system32/wsl.exe','-d','Ubuntu-24.04','--exec','/usr/bin/env',`LD_LIBRARY_PATH=${posix(toolchain)}/runtime/usr/lib/x86_64-linux-gnu`];
  const native=path.join(manifest.legacyRoot,'candidate/modules/choreo-pose/ios');
  const sources=['RootedPoseGraph.swift','TemporalContextRootBuilder.swift','NativePoseModels.swift','YOLOPipelineSupport.swift','RootedPoseOutputAdapter.swift'].map(file=>path.join(native,file));
  sources.push(path.join(manifest.legacyRoot,'identity-runtime/RootedPoseAdapterFullFixture.swift'));
  const sourcePins=sources.map(file=>({path:file,sha256:hash(file)}));
  const binary=path.join(out,'native-rooted-adapter'),events:Json[]=[],cases:Json[]=[];
  for(const raw of manifest.cases) {
    const item={...raw,inventory:[]};
    authorizePath(policy,item.id,item.sourcePath);
    const videoPin={path:path.resolve(item.sourcePath),sha256:hash(item.sourcePath),layers:['original video'],origin:'read-only source video'};
    item.inventory.push(videoPin);inventoryPins.push(videoPin);
    const input=loadInput(item,'inputPath',['detections','keypoints','embedding','first-frame setup','seed pixel jitter']);
    assert.equal(input.provenance.sourceSHA256,videoPin.sha256,'Video provenance differs');
    if(item.id===path.basename(policy.mandatoryOriginalVideo).replace(/\.[^.]+$/,'')) assert.equal(videoPin.sha256,policy.mandatoryOriginalVideoSHA256);
    loadInput(item,'detectorPath',['raw detections','keypoints']);loadInput(item,'featurePath',['embedding','crop quality']);
    let graphOutput=loadInput(item,'graphPath',['graph edges','components','identity states']),roots=loadInput(item,'rootsPath',['trusted context roots']);
    let response=loadInput(item,'responsePath',['native adapter persons','identity evidence']);
    const oldExport=loadInput(item,'exportPath',['formation','transition','saved project']);
    const initialization={expectedPeople:item.expectedPeople,selectedSeeds:input.seeds.length,
      complete:input.provenance.initializationComplete??input.seeds.length===item.expectedPeople,
      problems:input.provenance.initializationProblems??[]};
    let nativeEvent:Json|null=null;
    if(!graphOutput && initialization.complete) {
      if(!fs.existsSync(binary)) {
        const compile=commandEvent(out,'swift-compile',[...wsl,`${posix(toolchain)}/swift-6.4.0-RELEASE-ubuntu24.04/usr/bin/swiftc`,'-O',...sources.map(posix),'-o',posix(binary)]);
        events.push(compile);assert.equal(compile.exitCode,0,compile.stderr);
      }
      const directory=path.join(out,item.id);fs.mkdirSync(directory,{recursive:true});
      const files=['NATIVE_OUTPUT.json','NATIVE_ROOTS.json','NATIVE_RESPONSE_10HZ.json','NATIVE_RESPONSE_1HZ.json'].map(file=>path.join(directory,file));
      const native:Json=commandEvent(out,item.id+'-native',[...wsl,posix(binary),posix(path.resolve(base,item.inputPath)),...files.map(posix)]);nativeEvent=native;events.push(native);
      if(native.exitCode===0) {
        [item.graphPath,item.rootsPath,item.responsePath]=files;
        graphOutput=loadInput(item,'graphPath',['fresh Swift graph']);roots=loadInput(item,'rootsPath',['fresh Swift roots']);
        response=loadInput(item,'responsePath',['fresh unmodified native output adapter']);
      }
    }
    const detection=detectionFunnel(input),graph=analyzeGraph(input,graphOutput,roots,config);
    graph.graph.assignments=graph.graph.assignments.map((a:Json)=>({...a,source:a.detectionIndex==null?null:'observed',
      observationAttribution:a.detectionIndex==null?'unknown-unattributable':a.observationAttribution}));
    const incomingByNode=new Map(graph.graph.nodes.map((n:Json)=>[n.observation,n.incomingCount]));
    graph.graph.perDancerNoIncoming=graphOutput?input.seeds.map((seed:Json)=>({roleId:seed.roleId,
      noIncomingObservedFrames:graph.graph.assignments.filter((a:Json)=>a.roleId===seed.roleId&&a.detectionIndex!=null&&
        incomingByNode.get(a.observationAttribution)===0).map((a:Json)=>({frameIndex:a.frameIndex,timestamp:a.timestamp,
          observation:a.observationAttribution,state:a.state,source:'observed',initialSeedIsNotABreak:a.state==='seed'})),
      unknownFramesWithoutAttributableDetection:graph.graph.assignments.filter((a:Json)=>a.roleId===seed.roleId&&a.detectionIndex==null)
        .map((a:Json)=>({frameIndex:a.frameIndex,timestamp:a.timestamp,reason:a.reason,source:null}))})):null;
    let formation:Json|null=null;
    if(response) {
      for(const frame of response.frames) for(const person of frame.persons) if(person.trackingState!=='lost') {
        person.originalDetectorObserved=true;person.source='observed';
      }
      const targetPoints=(oldExport?.autoAnalysis??oldExport?.analysisPreview)?.targetPoints??input.seeds.map((seed:Json)=> {
        const d=input.frames[0].detections.find((d:Json)=>d.detectionIndex===seed.detectionIndex),size=input.frames[0].imageSize;
        return {x:(d.bbox.x1+d.bbox.x2)/2/size.width,y:(d.bbox.y1+d.bbox.y2)/2/size.height};
      });
      formation=await summarizeFormation({archivePath:manifest.archivePath,response,
        input:{expectedPeople:item.expectedPeople,sampleFps:response.sampleFps,targetPoints,calibration:oldExport?.calibration??null,
          engine:'yolo26-pose',model:'offline-pinned-yolo26s',platform:'Linux Foundation replay',
          minStableSeconds:config.replay.minStableSeconds,maxFormations:config.replay.maxFormations}});
    }
    const edges=graphOutput?.trustedEdges,components=graphOutput?.tracklets;
    const states:Json|null=graphOutput?{}:null;
    for(const frame of graphOutput?.frames??[])for(const a of frame.assignments)states![a.state]=(states![a.state]??0)+1;
    const withRole=components?.filter((c:Json)=>c.roleId!==null&&c.roleId!==undefined),conflicted=components?.filter((c:Json)=>c.conflicts.length);
    const roleNodes=withRole?.reduce((n:number,c:Json)=>n+c.members.length,0);
    const losses=[{stage:'first selected targets without detection',lost:item.expectedPeople-input.seeds.length,denominator:item.expectedPeople,unit:'first-frame selected people'},
      {stage:'node usability',lost:graph.usability.rejectedCount,denominator:graph.usability.deduplicatedNodeCount,unit:'nodes'},
      {stage:'usable nodes without selected role',lost:roleNodes==null?null:Math.max(0,graph.usability.usableCount-roleNodes),denominator:graph.usability.usableCount,unit:'nodes; includes unselected people'},
      {stage:'native conversion rejection',lost:formation?Object.values(formation.summary.nativeConversionRejects).reduce((a:any,b:any)=>a+b,0):null,
        denominator:response?.frames.reduce((n:number,f:Json)=>n+f.persons.length,0)??null,unit:'person records, including lost slots'}];
    cases.push({id:item.id,status:formation?'executed offline full funnel':nativeEvent?.exitCode?'failed native identity calibration':'initial setup incomplete; downstream not executed',
      initialization,inventory:item.inventory,detection,graph,formation,nativeEvent,
      metrics:{edgeCounts:edges?{appearance:edges.filter((e:Json)=>e.proofKind==='independent-calibrated-appearance').length,
        pose:edges.filter((e:Json)=>e.proofKind==='unique-trusted-pose-transport').length}:null,
        components:components?{total:components.length,withRole:withRole.length,conflicted:conflicted.length,
          conflictedNodes:conflicted.reduce((n:number,c:Json)=>n+c.members.length,0)}:null,states},
      hypotheses:hypotheses(graph,formation,nativeEvent,initialization),largestLosses:largestLosses(losses),
      selectedSlotLosses:[{stage:'unknown selected identity slots',lost:graph.graph.noObservedAssignmentSlots,
        denominator:graphOutput?input.frames.length*item.expectedPeople:null},
        {stage:'known selected observations rejected by native conversion',lost:formation?Object.values(formation.summary.nativeConversionRejects).reduce((a:any,b:any)=>a+b,0):null,
          denominator:response?.frames.reduce((n:number,f:Json)=>n+f.persons.length,0)??null}],
      groundTruthLoaded:false,predictedUsedForObservedAccuracy:false,identityAccuracy:null});
  }
  const after=treeHashes(sourceRoots);assert.deepEqual(after,before,'Product source changed during diagnostic');
  assert.equal(hash(configPath),configHash);
  for(const pin of [...inventoryPins,...sourcePins])assert.equal(hash(pin.path),pin.sha256,'Input/source bytes changed');
  const inheritedEvents:Json[]=[];
  function collect(directory:string){if(!fs.existsSync(directory))return;for(const e of fs.readdirSync(directory,{withFileTypes:true})) {
    const file=path.join(directory,e.name);if(e.isDirectory()&&!['decoded-frames','crops','test-events'].includes(e.name))collect(file);
    else if(e.isFile()&&e.name.endsWith('.command.json')){const row=read(file);inheritedEvents.push({...row,eventPath:file});}
  }}collect(out);
  const researchFiles=fs.readdirSync(path.dirname(configPath)).filter(name=>name.startsWith('funnel')&&name!=='funnel-formation.ts')
    .map(name=>({path:path.join(path.dirname(configPath),name),sha256:hash(path.join(path.dirname(configPath),name))}));
  const result={schema:'choreostage-funnel-step0-v1',generatedAt:new Date().toISOString(),date:'2026-10-09',timezone:'Asia/Tokyo',
    config:{path:configPath,sha256:configHash,extractionPath,extractionSha256:hash(extractionPath)},
    policy:{path:manifest.policyPath,sha256:hash(manifest.policyPath),sealedLoaded:false},
    nativeSourcePins:sourcePins,commandEvents:[...events,...inheritedEvents,...(fs.existsSync(path.join(out,'validation-command-events.json'))?read(path.join(out,'validation-command-events.json')):[])],
    researchFiles,readOnlyResearchDependency:{path:fileURLToPath(new URL('./funnel-formation.ts',import.meta.url)),sha256:hash(fileURLToPath(new URL('./funnel-formation.ts',import.meta.url)))},
    documentationUpdate:{path:path.resolve('docs/development-workflow.html'),sha256:hash('docs/development-workflow.html')},productSourceUnchanged:true,cases,
    acceptance:{completeFunnels:cases.every((c:Json)=>c.formation!==null),allH1H5HaveVerdicts:true,
      iPhoneExecuted:false,allCaseIdentityCorrectnessVerified:false,thresholdsLowered:false}};
  write(path.join(out,'funnel.json'),result);
  fs.writeFileSync(path.join(out,'report.md'),renderReport(result));assert.ok(fs.readFileSync(path.join(out,'report.md'),'utf8').includes('# 第 0 步'));
  write(path.join(out,'product-source-after.json'),after);
  console.log(JSON.stringify({report:path.join(out,'report.md'),funnel:path.join(out,'funnel.json'),
    completeFunnels:result.acceptance.completeFunnels,cases:cases.map((c:Json)=>({id:c.id,status:c.status,usable:c.graph.usability.usableCount}))}));
  return result;
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2),option=(name:string)=>args[args.indexOf(name)+1];
  if(args.includes('--sealed'))throw new Error('Sealed inputs forbidden in research step 0, even with a frozen SHA-256');
  const manifest=option('--manifest');assert.ok(args.includes('--manifest')&&manifest,'--manifest required');
  await runFunnel(manifest,args.includes('--out')?option('--out'):path.dirname(path.resolve(manifest)));
}
