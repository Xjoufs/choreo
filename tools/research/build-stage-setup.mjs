import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {authorizeCase,authorizePath} from './funnel-policy.ts';

const developmentCases=['1341_raw','case1','case3','case6'];
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

export function renderStageSetup(template,previousHTML,inputs,replayCommand){
  const match=previousHTML.match(/<script id="setup-data" type="application\/json">([\s\S]*?)<\/script>/);
  if(!match)throw Error('Previous setup has no embedded setup-data');
  const data=JSON.parse(match[1]);
  if(data.cases.length!==developmentCases.length||new Set(data.cases.map(c=>c.id)).size!==developmentCases.length)throw Error('Expected four unique development cases');
  for(const item of data.cases){
    if(!developmentCases.includes(item.id))throw Error('Setup includes a forbidden case');
    const input=inputs.cases.find(c=>c.id===item.id);
    if(!input||item.sourceSHA256!==input.sourceSHA256)throw Error('Setup source hash mismatch');
  }
  const html=template.replace('__STAGE_DATA__',()=>JSON.stringify({...data,replayCommand}).replaceAll('<','\\u003c'));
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
    const html=renderStageSetup(fs.readFileSync(templatePath,'utf8'),fs.readFileSync(source,'utf8'),inputs,command);
    fs.mkdirSync(runDir,{recursive:true});fs.writeFileSync(output,html,{encoding:'utf8',flag:'wx'});
    if(fs.readFileSync(output,'utf8')!==html)throw Error('Output read-back mismatch');
    console.log(JSON.stringify({output,cases:developmentCases.length,sourceSHA256:hash(source),inputsSHA256:hash(inputPath),policySHA256:inputs.policySHA256,templateSHA256:hash(templatePath),outputSHA256:hash(output)}));
  }catch(error){console.error(error.message);process.exitCode=1;}
}
