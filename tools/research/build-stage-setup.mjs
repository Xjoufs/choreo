import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {authorizeCase,authorizePath} from './funnel-policy.ts';

const developmentCases=['1341_raw','case1','case3','case6'];
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

export function injectStageData(template,data){
  const payload=JSON.stringify(data).replaceAll('<','\\u003c');
  return template.replace(/(<script id="setup-data" type="application\/json">)[\s\S]*?(<\/script>)/,(_,start,end)=>start+payload+end);
}

export function studioDevelopmentCases(policy,inventory){
  const scope=policy.fixedCameraScope,denied=new Set([...scope.sealedIds,...scope.excludedRecordingIds,...scope.cameraCheckIds]);
  return scope.developmentIds.filter(id=>/^studio-(?:0[1-9]|1[0-3])$/.test(id)).map(id=>{
    const entries=inventory.files.filter(row=>row.id===id),registered=policy.studioCases.filter(row=>row.id===id);
    if(denied.has(id)||registered.length!==1||registered[0].partition!=='development'||entries.length!==1)throw Error('Forbidden studio development entry: '+id);
    const row=entries[0],record=registered[0];
    if(!/^[a-f0-9]{64}$/.test(row.sha256)||row.sha256!==record.sourceSHA256)throw Error('Studio source hash mismatch: '+id);
    if(!row.fileName||!Number.isInteger(row.byteSize)||row.byteSize<=0||!(row.width>0&&row.height>0))throw Error('Invalid studio inventory metadata: '+id);
    return {id,expectedPeople:record.declaredK??null,fileName:row.fileName,sourceSHA256:row.sha256,byteSize:row.byteSize,
      frameIndex:0,timestamp:0,imageSize:{width:row.width,height:row.height},proxyPoints:[],missingRoleLabels:[],mediaMode:'local-file-sha256'};
  });
}

export function renderStageSetup(template,previousHTML,inputs,replayCommand,studios){
  const match=previousHTML.match(/<script id="setup-data" type="application\/json">([\s\S]*?)<\/script>/);
  if(!match)throw Error('Previous setup has no embedded setup-data');
  const data=JSON.parse(match[1]);
  const legacy=data.cases.filter(c=>!c.id.startsWith('studio-')),previousStudios=data.cases.filter(c=>c.id.startsWith('studio-'));
  if(legacy.length!==developmentCases.length||new Set(data.cases.map(c=>c.id)).size!==data.cases.length)throw Error('Expected four unique development cases and unique studio entries');
  for(const item of legacy){
    if(!developmentCases.includes(item.id))throw Error('Setup includes a forbidden case');
    const input=inputs.cases.find(c=>c.id===item.id);
    if(!input||item.sourceSHA256!==input.sourceSHA256)throw Error('Setup source hash mismatch');
  }
  if(previousStudios.length&&!studios)throw Error('Studio inventory and policy required to regenerate studio entries');
  const added=studios?studioDevelopmentCases(studios.policy,studios.inventory):[];
  for(const item of previousStudios){
    const registered=added.find(c=>c.id===item.id);
    if(!registered||item.sourceSHA256!==registered.sourceSHA256||item.fileName!==registered.fileName||item.imageData||item.sourcePath)throw Error('Previous studio entry differs from current authorization: '+item.id);
  }
  const cases=[...legacy,...added];
  const html=injectStageData(template,{...data,cases,replayCommand,...(studios?{defaultCaseId:'studio-05'}:{})});
  if(html.includes('__STAGE_DATA__'))throw Error('Unresolved setup template');
  return html;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const args=process.argv.slice(2);
    if(args.length!==6||args[0]!=='--source'||args[2]!=='--inputs'||args[4]!=='--out')throw Error('Usage: node tools/research/build-stage-setup.mjs --source PREVIOUS_SETUP.html --inputs INPUTS.json --out SETUP.html');
    const [source,inputPath,output]=[args[1],args[3],args[5]].map(p=>path.resolve(p));
    const inputs=read(inputPath),policy=read(inputs.policyPath);
    if(hash(inputs.policyPath)!==inputs.policySHA256)throw Error('Policy hash mismatch');
    for(const id of developmentCases){authorizeCase(policy,id);authorizePath(policy,id,source);}
    const templatePath=fileURLToPath(new URL('./stage-setup.html',import.meta.url));
    const runDir=path.dirname(output),previousDir=path.dirname(inputPath);
    const command=['node','tools/research/run-slot-spread.ts','--previous-results',path.join(previousDir,'results.json'),'--config','tools/research/slot-spread.config.json','--catalog',path.join(path.dirname(runDir),'video-catalog.json'),'--out',path.join(runDir,'after-setup'),'--setup-dir',path.join(runDir,'setup')].map(p=>p.includes(' ')?JSON.stringify(p.replaceAll('\\','/')):p).join(' ');
    const studioPolicy=read(new URL('./fixed-camera/SUITE_POLICY.json',import.meta.url));
    if(hash(studioPolicy.studioInventoryPath)!==studioPolicy.studioInventorySHA256)throw Error('Studio inventory hash mismatch');
    const html=renderStageSetup(fs.readFileSync(templatePath,'utf8'),fs.readFileSync(source,'utf8'),inputs,command,
      {policy:studioPolicy,inventory:read(studioPolicy.studioInventoryPath)});
    fs.mkdirSync(runDir,{recursive:true});fs.writeFileSync(output,html,{encoding:'utf8',flag:'wx'});
    if(fs.readFileSync(output,'utf8')!==html)throw Error('Output read-back mismatch');
    console.log(JSON.stringify({output,cases:developmentCases.length,sourceSHA256:hash(source),inputsSHA256:hash(inputPath),policySHA256:inputs.policySHA256,templateSHA256:hash(templatePath),outputSHA256:hash(output)}));
  }catch(error){console.error(error.message);process.exitCode=1;}
}
