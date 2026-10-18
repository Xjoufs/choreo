import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {authorizeCase,authorizePath} from './funnel-policy.ts';

const args=process.argv.slice(2);
if(args.includes('--sealed'))throw Error('Sealed data is forbidden before step 7');
const value=(key:string)=>args[args.indexOf(key)+1];
if(!args.includes('--inputs')||!args.includes('--out'))throw Error('--inputs and --out required');
const inputPath=path.resolve(value('--inputs')),out=path.resolve(value('--out'));
const read=(p:string)=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const hash=(p:string)=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const inputs=read(inputPath),policy=read(inputs.policyPath);
if(hash(inputs.policyPath)!==inputs.policySHA256)throw Error('Policy hash mismatch');
const cases:any[]=[],commands:any[]=[];
fs.mkdirSync(out,{recursive:true});
for(const c of inputs.cases){
  authorizeCase(policy,c.id);authorizePath(policy,c.id,c.sourcePath);
  const sourceSHA256=hash(c.sourcePath);
  if(sourceSHA256!==c.sourceSHA256)throw Error('Video hash differs from confirmed source');
  const linuxPath=c.sourcePath.replaceAll('\\','/').replace(/^([A-Za-z]):/,(_:string,d:string)=>'/mnt/'+d.toLowerCase());
  const command=['wsl.exe','-d','Ubuntu-24.04','--exec','/usr/bin/ffprobe','-v','error',
    '-select_streams','v:0','-show_frames','-show_entries',
    'frame=best_effort_timestamp_time:format=duration','-of','json',linuxPath];
  const proc=spawnSync(command[0],command.slice(1),{encoding:'utf8',maxBuffer:16*1024*1024,windowsHide:true});
  commands.push({command,exitCode:proc.status,caseId:c.id,inputSHA256:sourceSHA256,error:proc.error?.message??null});
  fs.writeFileSync(path.join(out,'catalog-commands.json'),JSON.stringify({inputPath,inputSHA256:hash(inputPath),
    policySHA256:inputs.policySHA256,commands},null,2)+'\n');
  if(proc.status!==0)throw Error(`ffprobe failed (${proc.status}): ${proc.stderr||proc.stdout||proc.error}`);
  const probe=JSON.parse(proc.stdout),frameTimes=probe.frames.map((f:any)=>Number(f.best_effort_timestamp_time));
  if(frameTimes.length<2||frameTimes.some((t:number,i:number)=>!Number.isFinite(t)||(i>0&&t<=frameTimes[i-1])))
    throw Error('Invalid or non-increasing source frame timestamps');
  const timestampOrigin=frameTimes[0];
  cases.push({id:c.id,fileName:path.basename(c.sourcePath),sourceSHA256,byteSize:fs.statSync(c.sourcePath).size,
    frameTimes:frameTimes.map((t:number)=>t-timestampOrigin),timestampOrigin,
    durationSeconds:Number(probe.format.duration),frameCount:frameTimes.length});
  console.log(JSON.stringify({caseId:c.id,sourceFrames:frameTimes.length,durationSeconds:Number(probe.format.duration)}));
}
const catalogPath=path.join(out,'video-catalog.json');
fs.writeFileSync(catalogPath,JSON.stringify({schema:'choreo-development-video-catalog-v1',policySHA256:inputs.policySHA256,cases})+'\n');
read(catalogPath);
console.log(JSON.stringify({catalogPath,catalogSHA256:hash(catalogPath)}));
