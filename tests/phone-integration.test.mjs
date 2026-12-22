import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {createRelay} from '../server.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
function javaTool(name){
 const local=join(root,'.tools/jdk-17.0.17+10/bin',name+(process.platform==='win32'?'.exe':''));
 return existsSync(local)?local:name;
}

async function checkFrame(response){
 assert.equal(response.status,200);
 assert.equal(response.headers.get('x-audio-format'),'s16le; rate=48000; channels=1');
 const reader=response.body.getReader();
 let samples=Buffer.alloc(0);
 while(samples.length<960){
  const {value,done}=await reader.read();
  assert.equal(done,false,'connection ended before the first 10 ms of audio');
  samples=Buffer.concat([samples,value]);
 }
 assert.deepEqual(samples.subarray(0,960),Buffer.from('3412cced'.repeat(240),'hex'));
 return reader;
}

test('production Android phone transport and PC relay pair, recover a drop and stop',{timeout:40000},async()=>{
 const classes=await mkdtemp(join(tmpdir(),'lan-audio-pull-'));
 let phone,server,upstream;
 try{
  const compiled=spawnSync(javaTool('javac'),['-J-Dfile.encoding=UTF-8','-encoding','UTF-8','-d',classes,
   '-sourcepath',join(root,'android/app/src/main/java'),join(root,'android/app/src/test/java/local/lanaudio/PhoneAudioFixture.java')],
   {encoding:'utf8',windowsHide:true,timeout:25000});
  if(compiled.error)throw compiled.error;
  assert.equal(compiled.status,0,compiled.stderr);
  phone=spawn(javaTool('java'),['-cp',classes,'local.lanaudio.PhoneAudioFixture','127.0.0.1','0'],
   {windowsHide:true,timeout:12000});
  const exited=once(phone,'exit');
  let diagnostic='';
  phone.stderr.setEncoding('utf8').on('data',text=>{diagnostic=(diagnostic+text).slice(-2048);});
  const lines=createInterface({input:phone.stdout})[Symbol.asyncIterator]();
  const readLine=async()=>{
   const next=await lines.next();
   assert.equal(next.done,false,diagnostic.replace(/[0-9a-f]{64}/gi,'<redacted>')||'Phone fixture stopped before replying');
   return next.value;
  };
  const greeting=await readLine();
  assert.match(greeting,/^LISTEN \d+$/);
  const port=Number(greeting.split(' ')[1]);
  // Only redirect the fixed-port TCP adapter. The production phone and PC
  // implementations perform the full handshake and stream over real sockets.
  server=createRelay({interfaces:()=>({'Wi-Fi':[{family:'IPv4',address:'10.84.110.57'}]}),
   dialPhone:()=>upstream=createConnection(port,'127.0.0.1')}).server;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const connect=resumeKey=>fetch(base+'/api/phone-stream',{method:'POST',
   headers:{Origin:base,'Content-Type':'application/json'},signal:AbortSignal.timeout(5000),
   body:JSON.stringify({address:'10.84.110.106',resumeKey})});
  const first=await connect();
  const initial=await checkFrame(first);
  const secret=first.headers.get('x-lan-resume');
  assert.ok(/^[a-f0-9]{64}$/.test(secret));
  phone.stdin.write('drop\n');
  assert.equal(await readLine(),greeting);
  while(!(await initial.read()).done){} // drain already delivered audio
  const expired=await connect('0'.repeat(64));
  assert.equal(expired.status,403);
  assert.equal((await expired.json()).retryable,false);
  const resumed=await connect(secret);
  const active=await checkFrame(resumed);
  assert.ok(resumed.headers.get('x-lan-resume')===secret);
  const closed=once(upstream,'close',{signal:AbortSignal.timeout(2000)});
  await active.cancel();await closed;
  phone.stdin.end('stop\n');
  assert.equal((await exited)[0],0);
 }finally{
  if(server){server.closeAllConnections();await new Promise(done=>server.close(done));}
  if(phone&&phone.exitCode===null&&phone.signalCode===null){
   const closed=once(phone,'close');phone.kill();await closed;
  }
  if(!resolve(classes).startsWith(resolve(tmpdir())+sep))throw Error('Unsafe temporary cleanup path');
  await rm(classes,{recursive:true,force:true});
 }
});
