import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {createHmac,randomBytes} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';

test('the Windows CLI reopens user-protected pairings and forget survives another restart',{skip:process.platform!=='win32',timeout:30000},async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'lan-audio-cli-'));
 let child,log='';
 const stop=async()=>{
  if(!child||child.exitCode!==null||child.signalCode!==null)return;
  const closed=once(child,'close');child.kill();await closed;
 };
 t.after(async()=>{
  await stop();
  if(!path.resolve(root).startsWith(path.resolve(tmpdir())+path.sep))throw Error('Unsafe temporary cleanup path');
  await rm(root,{recursive:true,force:true});
 });
 const start=async()=>{
  child=spawn(process.execPath,[fileURLToPath(new URL('../server.mjs',import.meta.url))],{
   env:{...process.env,PORT:'',LAN_AUDIO_DATA_DIR:root},stdio:['ignore','pipe','ignore'],windowsHide:true
  });
  const port=await new Promise((resolve,reject)=>{
   let output='';
   child.once('error',reject);child.once('exit',()=>reject(Error('CLI exited before listening')));
   child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{
    log+=chunk;output+=chunk;
    const match=/http:\/\/localhost:(\d+)/.exec(output);if(match)resolve(match[1]);
   });
  });
  const base='http://127.0.0.1:'+port+'/api/';
  const info=await (await fetch(base+'connection-info')).json();
  const post=async(path,data={})=>fetch(base+path,{method:'POST',body:JSON.stringify(data)});
  return {info,post};
 };
 const first=await start();
 assert.equal(first.info.trustedCount,0);
 const device=await (await first.post('pair',{code:first.info.pairingCode,remember:true})).json();
 assert.ok(device.deviceSecret);
 await stop();
 const second=await start();
 assert.equal(second.info.trustedCount,1);
 const {deviceId,deviceSecret}=device;
 const clientNonce=randomBytes(16).toString('hex');
 const reply=await (await second.post('reconnect',{deviceId,clientNonce})).json();
 const expected=createHmac('sha256',Buffer.from(deviceSecret,'hex')).update(['server',deviceId,clientNonce,reply.serverNonce].join(':')).digest('hex');
 assert.ok(reply.proof===expected);
 const stored=await readdir(root,{recursive:true,withFileTypes:true});
 const files=stored.filter(item=>item.isFile());
 assert.equal(files.length,1);
 const saved=await readFile(path.join(files[0].parentPath??files[0].path,files[0].name));
 assert.ok(!saved.includes(deviceSecret)&&!saved.includes(deviceId));
 assert.ok(!log.includes(deviceSecret)&&!log.includes(deviceId)&&!log.includes(device.token));
 assert.equal((await second.post('forget-devices')).status,200);
 await stop();
 const third=await start();
 assert.equal(third.info.trustedCount,0);
 assert.equal((await third.post('reconnect',{deviceId,clientNonce})).status,401);
});

test('packaged Electron flags do not start or break an imported relay inside a Windows portable temp path',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'lan-audio-portable-'));
 try{
  const directory=path.join(root,'Portable app # % 中文','resources','app.asar','app');await mkdir(directory,{recursive:true});
  const modulePath=path.join(directory,'server.mjs');await copyFile(new URL('../server.mjs',import.meta.url),modulePath);
  await copyFile(new URL('../phone-stream.mjs',import.meta.url),path.join(directory,'phone-stream.mjs'));
  for(const flag of ['--smoke-test','--user-data-dir=C:\\Temp\\Lan Audio']){
   const script=`process.argv[1]=${JSON.stringify(flag)};const {createRelay}=await import(${JSON.stringify(pathToFileURL(modulePath).href)});const {server}=createRelay();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/status');if(response.status!==401)throw Error('Authentication changed');server.closeAllConnections();await new Promise(resolve=>server.close(resolve));console.log('relay-import-ok');`;
   const result=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:10000,windowsHide:true});
   assert.equal(result.status,0,result.stderr||result.error?.message);assert.equal(result.stdout.trim(),'relay-import-ok');
  }
 }finally{if(!path.resolve(root).startsWith(path.resolve(tmpdir())+path.sep))throw Error('Unsafe temporary cleanup path');await rm(root,{recursive:true,force:true});}
});
