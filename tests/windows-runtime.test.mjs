import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createRequire} from 'node:module';
import {createRelay} from '../server.mjs';
const require=createRequire(import.meta.url);
const {startRelay}=require('../desktop/app/runtime.cjs');

test('desktop relay selects a free port and closing its owner stops HTTP connections',async()=>{
 const occupied=http.createServer();await new Promise(resolve=>occupied.listen(0,'0.0.0.0',resolve));
 let relay;
 try{
  const blocked=occupied.address().port;relay=await startRelay({createRelay,preferredPort:blocked});assert.notEqual(relay.port,blocked);
  const response=await fetch(relay.origin+'/api/connection-info');assert.equal(response.status,200);assert.equal((await response.json()).port,relay.port);
  await relay.close();await relay.close();
  await assert.rejects(fetch(relay.origin+'/'),/fetch failed/);
 }finally{await relay?.close();await new Promise(resolve=>occupied.close(resolve));}
});
