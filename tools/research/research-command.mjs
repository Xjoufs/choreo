import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';

const [eventPath,...command]=process.argv.slice(2);
if (!eventPath || !command.length) throw Error('Usage: node research-command.mjs EVENT COMMAND [ARGS]');
if (fs.existsSync(eventPath)) throw Error('Existing execution evidence must not be overwritten');
fs.mkdirSync(path.dirname(eventPath),{recursive:true});
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const event={event:'command_execution',command,cwd:process.cwd(),startedAt:new Date().toISOString(),
  producerPath:path.resolve(process.argv[1]),producerSHA256:hash(process.argv[1]),exitCode:null,error:null};
const stdoutPath=eventPath+'.stdout.log',stderrPath=eventPath+'.stderr.log';
const stdout=fs.createWriteStream(stdoutPath),stderr=fs.createWriteStream(stderrPath);
const child=spawn(command[0],command.slice(1),{windowsHide:true});
event.pid=child.pid;
fs.writeFileSync(eventPath+'.started.json',JSON.stringify(event,null,2));
console.log(JSON.stringify({event:'command_started',command,pid:child.pid}));
child.stdout?.on('data',d=>{stdout.write(d);process.stdout.write(d);});
child.stderr?.on('data',d=>{stderr.write(d);process.stderr.write(d);});
child.on('error',error=>{event.error={name:error.name,message:error.message};});
child.on('close',async(code,signal)=>{
  await Promise.all([new Promise(r=>stdout.end(r)),new Promise(r=>stderr.end(r))]);
  Object.assign(event,{exitCode:code,signal,endedAt:new Date().toISOString(),
    stdoutPath:path.resolve(stdoutPath),stderrPath:path.resolve(stderrPath),
    stdout:fs.readFileSync(stdoutPath,'utf8'),stderr:fs.readFileSync(stderrPath,'utf8'),
    stdoutSHA256:hash(stdoutPath),stderrSHA256:hash(stderrPath)});
  fs.writeFileSync(eventPath,JSON.stringify(event,null,2));
  JSON.parse(fs.readFileSync(eventPath,'utf8'));
  console.log(JSON.stringify({event:'command_completed',exitCode:code,eventPath:path.resolve(eventPath)}));
  process.exitCode=code??1;
});
