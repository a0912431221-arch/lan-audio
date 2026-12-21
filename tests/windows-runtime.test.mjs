import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createRequire} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {deflateSync,inflateSync} from 'node:zlib';
import {createRelay,openDeviceStore} from '../server.mjs';
const require=createRequire(import.meta.url);
const {startRelay}=require('../desktop/app/runtime.cjs');

test('desktop runtime restores the supplied user store but never falls back to unprotected credentials',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'lan-audio-desktop-'));
 let relay;
 t.after(async()=>{
  await relay?.close();
  if(!path.resolve(dir).startsWith(path.resolve(tmpdir())+path.sep))throw Error('Unsafe temporary cleanup path');
  await rm(dir,{recursive:true,force:true});
 });
 // Stand in only for the platform-specific string protection interface.
 const protector={isEncryptionAvailable:()=>true,encryptString:deflateSync,decryptString:bytes=>inflateSync(bytes).toString()};
 const launch=async protection=>{
  await relay?.close();
  relay=await startRelay({createRelay,preferredPort:0,deviceStore:await openDeviceStore(dir,protection)});
  const base=relay.origin+'/api/';
  const info=await (await fetch(base+'connection-info')).json();
  const pair=async()=> (await fetch(base+'pair',{method:'POST',body:JSON.stringify({code:info.pairingCode,remember:true})})).json();
  return {info,pair};
 };
 const first=await launch(protector);
 const devices=await Promise.all([first.pair(),first.pair()]);
 assert.ok(devices.every(item=>item.deviceSecret));
 assert.equal((await launch(protector)).info.trustedCount,2);
 const locked=await launch({isEncryptionAvailable:()=>false});
 assert.equal(locked.info.trustedCount,0);
 const temporary=await locked.pair();
 assert.ok(temporary.token);assert.equal(temporary.deviceId,undefined);assert.equal(temporary.deviceSecret,undefined);
 assert.equal((await launch(protector)).info.trustedCount,2);
});

test('desktop relay selects a free port and closing its owner stops its HTTP connections',{timeout:5000},async()=>{
 const occupied=http.createServer();await new Promise(resolve=>occupied.listen(0,'0.0.0.0',resolve));
 let relay,receiver;
 try{
  const blocked=occupied.address().port;relay=await startRelay({createRelay,preferredPort:blocked});assert.notEqual(relay.port,blocked);
  const response=await fetch(relay.origin+'/api/connection-info');assert.equal(response.status,200);const info=await response.json();assert.equal(info.port,relay.port);
  const pairing=await fetch(relay.origin+'/api/pair',{method:'POST',body:JSON.stringify({code:info.pairingCode})});const {token}=await pairing.json();
  receiver=await new Promise((resolve,reject)=>{const req=http.get(relay.origin+'/api/listen',{headers:{Authorization:`Bearer ${token}`}},resolve);req.on('error',reject);});
  assert.equal(receiver.statusCode,200);receiver.on('error',()=>{});receiver.resume();
  const receiverClosed=new Promise(resolve=>receiver.once('close',resolve));
  await relay.close();await relay.close();
  // The OS may immediately give the released port to another process. Verify
  // our server and the connection it actually owned, not global port vacancy.
  assert.equal(relay.server.listening,false);await receiverClosed;assert.equal(receiver.destroyed,true);
 }finally{receiver?.destroy();await relay?.close();await new Promise(resolve=>occupied.close(resolve));}
});
