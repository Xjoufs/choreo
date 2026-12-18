import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {selectionDiagnostic} from './selection-diagnostics.ts';
import {authorizeCase,authorizePath} from './funnel-policy.ts';
import {injectStageData} from './build-stage-setup.mjs';

const out=path.resolve(process.argv[2]??'.tmp-tests/research/2026-10-10-observations-formations');
const read=(p:string)=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const hash=(p:string)=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const write=(p:string,d:unknown)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,JSON.stringify(d,null,2)+'\n');read(p);};
const inputs=read(path.join(out,'inputs.json')),results=read(path.join(out,'results.json'));
const policy=read(inputs.policyPath),config=read(inputs.configPath),proxies=read(path.join(out,'diagnostics/setup-proxies.json'));
if(hash(inputs.configPath)!==inputs.configSHA256||hash(inputs.policyPath)!==inputs.policySHA256)throw Error('Frozen config/policy changed');
const diagnostics=[];
for(const s of proxies.cases){
  authorizeCase(policy,s.id);const entry=inputs.cases.find((c:any)=>c.id===s.id);
  authorizePath(policy,s.id,entry.detectorPath);const det=read(entry.detectorPath);
  diagnostics.push({caseId:s.id,roleLabel:s.roleLabel,sourceSHA256:entry.sourceSHA256,
    detectorSHA256:hash(entry.detectorPath),proxySource:proxies.source,assessment:s.assessment,
    ...selectionDiagnostic(det.frames,s,config.diagnostic)});
}
write(path.join(out,'diagnostics/selection-diagnostics.json'),{schema:'choreo-first-frame-diagnostic-v1',cases:diagnostics});
const catalog=inputs.cases.map((c:any)=>{
  authorizeCase(policy,c.id);const frame=read(c.manifestPath).frames[0];authorizePath(policy,c.id,frame.framePath);
  if(hash(frame.framePath)!==frame.frameSHA256)throw Error('First pixels changed');
  const proxy=proxies.cases.find((p:any)=>p.id===c.id);
  return {id:c.id,expectedPeople:c.expectedPeople,sourcePath:c.sourcePath,sourceSHA256:c.sourceSHA256,
    frameIndex:frame.frameIndex,timestamp:frame.timestamp,frameSHA256:frame.frameSHA256,imageSize:frame.imageSize,
    imageData:'data:image/png;base64,'+fs.readFileSync(frame.framePath).toString('base64'),
    proxyPoints:proxy?[proxy.proxyPoint]:[],missingRoleLabels:proxy?[proxy.roleLabel]:[]};
});
const relativeOut=path.relative(process.cwd(),out).replaceAll('\\','/');
const stageData={cases:catalog,relativeInputs:relativeOut+'/inputs.json',relativeSetup:relativeOut+'/setup',relativeOutputAfterSetup:relativeOut+'/after-setup'};
const template=fs.readFileSync('tools/research/stage-setup.html','utf8');
fs.writeFileSync(path.join(out,'stage-setup.html'),injectStageData(template,stageData));
write(path.join(out,'stage-catalog.json'),{...stageData,cases:catalog.map(({imageData,...c}:any)=>c)});
const step5=`# 第5步预备记录（本次不实施）\n\n- 外观门限使用跨时间的同人正样本，不使用同帧 jitter。1341角色1已有31/31跨时间seed分量样本低于tau=0.8855199651，中位数0.8013252931。已有分量有幸存者偏差：不能据此证明全部真实样本必然更低，应在开发集补跨时间、遮挡前后和背身样本，并独立确认身份后校准/冻结SHA-256。\n- 种子取setup帧前后2秒内与选人点匹配的保守短轨迹；用户可自选所有目标可见的setup帧；不要求第0帧检测完整。\n- 本次未实施身份短轨迹、全局K分配、外观门限校准、前后2秒种子或setup帧选择器；现有四角工具仅使用已解码首帧。\n`;
fs.writeFileSync(path.join(out,'step5-notes.md'),step5);
fs.writeFileSync(path.join(out,'step0-closure.md'),`# 第0步结案\n\n2026-10-10按用户指令关闭：保留原报告、失败/未执行记录及全部哈希，不再为case3/case6补跑旧身份链c–g，不改旧第0帧种子逻辑。本次第1A/3步只读匿名检测和embedding，不调用旧身份图、旧分段或108个barrier。\n`);
const eventPaths:string[]=[];
function collect(p:string){for(const e of fs.readdirSync(p,{withFileTypes:true})){const q=path.join(p,e.name);
  if(e.isDirectory()&&e.name!=='additional-crops'&&e.name!=='ultralytics-config')collect(q);
  else if(e.isFile()&&e.name.endsWith('.json')&&!e.name.endsWith('.started.json')){
    const r=read(q);if(r.event==='command_execution')eventPaths.push(q);
  }
}}
collect(out);
const commands=eventPaths.map(p=>({path:p,sha256:hash(p),...read(p)}));
write(path.join(out,'command-ledger.json'),{schema:'choreo-research-execution-ledger-v1',commands});
const labels=results.cases.map((c:any)=>c.id),table=(title:string,fn:(c:any)=>string)=>`| ${title} | ${results.cases.map(fn).join(' | ')} |`;
const lines=['# 第0步结案＋第1A/3步启动','',
  '用户日期：2026-10-10，Asia/Tokyo。第1A低分保留与第3步预览已执行；ROI、稳定门限与GT待确认，不作产品质量验收。',
  '', '## 首帧漏检诊断（简短）','',
  `以明确标注的未确认躯干代理点case3角色5(1420,650)、case6角色2(775,470)分析：两例在≥0.1的真实YOLO输出中都没有独立目标框，归为(a)，不是(b)低分被0.25过滤。case6的点落在角色3大框内，另有(c)落框误配风险，不能把邻框当角色2检测。前2秒内，最早可目视区分的可靠候选均在0.100秒：case3置信度${diagnostics[0].earliestDistinctReliableCandidate.confidence.toFixed(3)}、case6 ${diagnostics[1].earliestDistinctReliableCandidate.confidence.toFixed(3)}，两者均有4个score≥0.5的躯干点。case6任意人物的几何落框时间其实为0秒，这不是目标出现时间。结论只覆盖≥0.1输出，不能排除更低分输出；代理点不是实际点击、候选关联不是完整身份GT。`,
  '', '![case3所有框、关键点、未确认代理点](diagnostics/case3-first-overlay.png)',
  '![case6所有框、关键点、未确认代理点](diagnostics/case6-first-overlay.png)',
  '', '## 按视频数字（无平均值）','',`| 指标 | ${labels.join(' | ')} |`,`|---|${labels.map(()=> '---:').join('|')}|`,
  table('K',c=>String(c.expectedPeople)),table('真实抽样帧',c=>String(c.frames)),table('抽样覆盖秒数',c=>c.durationSeconds.toFixed(3)),
  table('0.1保留检测 / embedding',c=>`${c.detections} / ${c.embeddings}`),
  table('新增0.1–0.25检测',c=>String(c.lowScoreDetections)),table('复用 / 新算 embedding',c=>`${c.reuse.reusedEmbeddings} / ${c.reuse.newEmbeddings}`),
  table('位置source observed / predicted / review-confirmed',c=>`${c.positionSources.observed} / ${c.positionSources.predicted} / ${c.positionSources['review-confirmed']}`),
  table('未经ROI筛选、检测数恰好K的帧',c=>`${c.framesWithExactlyK}/${c.frames}`),table('W × T_min组合数',c=>String(c.scans.length)),
  table('最小 / 中位 / 最大帧间隔秒',c=>[c.timeResolution.minimumFrameGap,c.timeResolution.medianFrameGap,c.timeResolution.maximumFrameGap].map(v=>v.toFixed(4)).join(' / ')),
  table('M1',()=> '未执行：GT未标注'),table('正式稳定段 / 队形 / 过渡',()=> '未执行：ROI/门限待确认'),
  '', '## 第3步口径与分段时间分辨率','',
  '- v2纯TypeScript只读取真实时刻、位置、位置source与几何ROI；不读取trackId、targetDancerId、identityConfidence、needsReview，亦不读旧graph/native response、分段或108个barrier。测试用抛错getter检查禁用字段。',
  '- spread定义为窗口内所有可见匿名位置集合的最大双向最近位置距离（对称Hausdorff）。窗口代表位置是medoid参考集合的逐点空间中位数，source=predicted；临时点序不是舞者身份。这个初次预览不解决重叠人数歧义或最佳K分配。',
  '- 尚无ROI时使用全部匿名检测，绝不择取“最像K人”子集；人数变化、空帧、预测脚点单独记录。1341的旁观者和case1/6的边缘人员会影响spread，不能把这些预览算作正确队形。',
  '- W与T_min均扫描0.5、0.75、1.0秒，共9组合/视频。候选为达到T_min时长的最短实际帧网格区间，按所需spread门限排序；这是门限未选定时的敏感性探针，不输出已通过的稳定段。',
  '- 候选边界只能落在真实抽样时刻；实际帧间隔见上表。W还引入0.5–1.0秒时间支持，不能把约0.1秒帧间隔说成0.1秒准确分段。实际窗口取首个达到W的真实帧，因此略向上取整。',
  '- 原始导出不是全源帧。复用全部现存655/52/93/82帧，没有新抽样、裁短或伪造时间戳。实际case3覆盖11.3秒、case6约9.93秒，并非都在6–9秒。',
  '- 俯视图当前只是图像归一化位置布局预览，明确标为透视未校正；缺物理四角/尺度，不宣称地面坐标或米制精度。',
  '', '### W / T_min扫描所需最小spread门限（图像归一化单位，非选定阈值）','',
  `| W / T_min 秒 | ${labels.join(' | ')} |`,`|---|${labels.map(()=> '---:').join('|')}|`];
for(let i=0;i<results.cases[0].scans.length;i++){
  const s=results.cases[0].scans[i];lines.push(`| ${s.W} / ${s.T_min} | ${results.cases.map((c:any)=>c.scans[i].bestRequiredSpreadThreshold?.toFixed(5)??'无候选').join(' | ')} |`);
}
lines.push('', '## 图与设置工具','', '[单页离线四角/ROI/实际选人点工具](stage-setup.html)：下载setup JSON后放到setup/。未点四角，不写虚构标定。',
  '若输入setup，输出到新的after-setup目录，保留本次未校正证据，不覆盖本次图。');
for(const c of results.cases)lines.push('',`### ${c.id}`,`![spread时间轴](${c.id}/spread-timeline.png)`,`![匿名布局俯视预览](${c.id}/formation-top-view.png)`,
  `RAW_OBSERVATIONS: \`${c.rawPath}\` SHA-256 \`${c.rawSHA256}\`。`,
  `ANONYMOUS_FORMATIONS: \`${c.analysisPath}\` SHA-256 \`${c.analysisSHA256}\`。`,
  `输入视频: \`${c.sourcePath}\` SHA-256 \`${c.sourceSHA256}\`。`,
  `旧检测: \`${c.reuse.existingDetectionsPath}\` SHA-256 \`${c.reuse.existingDetectionsSHA256}\`；旧特征: \`${c.reuse.existingFeaturesPath}\` SHA-256 \`${c.reuse.existingFeaturesSHA256}\`。`,
  `新检测: \`${c.detectorPath}\` SHA-256 \`${c.detectorSHA256}\`；新特征: \`${c.featurePath}\` SHA-256 \`${c.featureSHA256}\`。`);
lines.push('', '## 已冻结配置与命令 / 退出码','',`配置: \`${inputs.configPath}\` SHA-256 \`${inputs.configSHA256}\`。`,
  `策略: \`${inputs.policyPath}\` SHA-256 \`${inputs.policySHA256}\`。`,
  '配置推理前冻结；0.1为用户要求的离线保留阈值，不是降低产品验收门槛。模型、imgsz、rect、end2end、maxDet、OSNet权重和预处理沿用已固定配置，没有使用jitter做新校准。',
  '完整字面stdout/stderr、命令数组、PID、退出码和输入/日志哈希见command-ledger.json与各*.command.json；红灯测试及失败命令保留，不冒充原产品缺陷复现。','');
for(const e of commands)lines.push(`- 退出 \`${e.exitCode}\`：\`${JSON.stringify(e.command)}\`。事件：\`${e.path}\`。`);
const changed=['tools/research/analysis-v2/rawObservations.ts','tools/research/analysis-v2/rawObservations.test.ts','tools/research/analysis-v2/stageGeometry.ts','tools/research/analysis-v2/stageGeometry.test.ts','tools/research/analysis-v2/anonymousFormations.ts','tools/research/analysis-v2/anonymousFormations.test.ts',
  'tools/research/observations.config.json','tools/research/raw-observations.py','tools/research/raw-observations.test.py','tools/research/run-anonymous-formations.ts','tools/research/research-command.mjs',
  'tools/research/selection-diagnostics.ts','tools/research/selection-diagnostics.test.ts','tools/research/stage-setup.html','tools/research/make-research-deliverables.ts','tools/research/render-research-figures.py'];
lines.push('', '## 改动文件','');for(const p of changed)lines.push('- 新增：`'+path.resolve(p)+'`');
lines.push('- 补充：`'+path.resolve('docs/development-workflow.html')+'` 最新研究验证记录，保留旧内容。',
  '', '## 未完成、失败与风险 / 下一步','',
  '- 首次WSL沙箱启动失败，原生退出4294967295，外层退出1；保留字面UTF-16原始日志及事件，提权后四例检测退出0。检测与embedding为Windows/WSL CPU研究证据，不是Core ML等价性或iPhone效果。',
  '- 首帧点是未确认的躯干代理点，不是用户实际点击，也不代表新取得逐点确认；请用工具补真实点击。case6的邻框覆盖说明“点落框”不能替代目标检出。两例均0.1秒出现独立候选，支持下一阶段研究setup附近短轨迹，而不必补跑旧第0帧种子链。',
  '- ROI、物理标定、spread门限、GT、M1与正式分段未完成。先标1341舞台ROI（本次全部匿名位置已包含多余人员），再以相同配置重跑校正图，并依据开发集spread/位置图确认门限；GT完成后另行计算M1。',
  '- 遮挡期间Hausdorff与中位数参考集合不能保证正确人数，也不能表示舞者身份；本次候选/图仅供目视检查，不把predicted位置计为观测身份正确率。',
  '- 第5步仅记录跨时间正样本校准和setup±2秒短轨迹种子，见step5-notes.md；未实施。',
  '- 封存集未加载，原视频/旧研究源码/现有src与modules流程不变；具体完整性检查见integrity.json。未执行EAS、TestFlight、提交/推送或四角色事务。',
  '- [收尾验证与已知契约缺口](final-verification.md)：25项Node测试、7项Python测试、类型检查及实际四角工具操作；空帧观测支持不足、坏关键点验证、原片PTS单位缺失仍保留风险。');
fs.writeFileSync(path.join(out,'report.md'),lines.join('\n')+'\n');
console.log(JSON.stringify({event:'research_deliverables_written',diagnostics:diagnostics.length,reportPath:path.join(out,'report.md'),setupPath:path.join(out,'stage-setup.html'),commands:commands.length}));
