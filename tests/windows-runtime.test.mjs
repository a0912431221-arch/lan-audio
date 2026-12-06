import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createRequire} from 'node:module';
import {createRelay} from '../server.mjs';
const require=createRequire(import.meta.url);
const {startRelay}=require('../desktop/app/runtime.cjs');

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
