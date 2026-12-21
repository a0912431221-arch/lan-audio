import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createRelay} from '../server.mjs';

test('a reconnect replaces its own stale upload without its late close clearing the new stream',{timeout:5000},async t=>{
 const {server}=createRelay({code:'123456'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const base='http://127.0.0.1:'+server.address().port;
 const pair=async()=> (await fetch(base+'/api/pair',{method:'POST',body:'{"code":"123456"}'})).json();
 const owner=await pair(), other=await pair();
 const auth=({token})=>({Authorization:'Bearer '+token,'X-Stream-Id':'same-stream'});
 const reader=(await fetch(base+'/api/listen',{headers:auth(owner)})).body.getReader();
 t.after(()=>reader.cancel().catch(()=>{}));
 const upload=packet=>{
  const req=http.request(base+'/api/audio',{method:'POST',headers:auth(owner)});
  req.on('error',()=>{});req.write(Buffer.from(packet));t.after(()=>req.destroy());return req;
 };
 const first=upload([1,0]);
 assert.deepEqual(Array.from((await reader.read()).value),[1,0]);
 const conflict=await fetch(base+'/api/audio',{method:'POST',headers:auth(other),body:'invalid'});
 assert.equal(conflict.status,409);
 const second=upload([2,0]);
 const result=await Promise.race([reader.read(),new Promise(resolve=>second.once('response',res=>{res.resume();resolve({rejected:res.statusCode});}))]);
 assert.equal(result.rejected,undefined,'same owner and stream must be accepted');
 assert.deepEqual(Array.from(result.value),[2,0]);
 first.destroy();second.write(Buffer.from([3,0]));
 assert.deepEqual(Array.from((await reader.read()).value),[3,0]);
 const status=await (await fetch(base+'/api/status',{headers:auth(owner)})).json();
 assert.equal(status.activeStreamId,'same-stream');
});

test('a truncated PCM sample is discarded on disconnect and never mixed into the next upload',{timeout:5000},async t=>{
 const {server}=createRelay({code:'123456'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const base='http://127.0.0.1:'+server.address().port;
 const {token}=await (await fetch(base+'/api/pair',{method:'POST',body:'{"code":"123456"}'})).json();
 const headers={Authorization:'Bearer '+token,'X-Stream-Id':'odd-sample'};
 const reader=(await fetch(base+'/api/listen',{headers})).body.getReader();
 t.after(()=>reader.cancel().catch(()=>{}));
 const send=async packet=>{
  const response=await fetch(base+'/api/audio',{method:'POST',headers,body:Buffer.from(packet)});
  assert.equal(response.status,200);
 };
 await send([1,2,3]);
 await send([4,5]);
 const pcm=[];
 while(pcm.length<4)pcm.push(...(await reader.read()).value);
 assert.deepEqual(pcm,[1,2,4,5]);
});

test('an authorized sender can reconnect after a transient transport close', async t => {
 const {server}=createRelay({code:'123456'});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
 const base=`http://127.0.0.1:${server.address().port}`;
 const paired=await (await fetch(base+'/api/pair',{method:'POST',body:JSON.stringify({code:'123456'})})).json();
 const headers={Authorization:`Bearer ${paired.token}`,'X-Stream-Id':'reconnectable-stream'};
 const listener=await fetch(base+'/api/listen',{headers});const reader=listener.body.getReader();
 const send=packet=>new Promise((resolve,reject)=>{
  const request=http.request(base+'/api/audio',{method:'POST',headers},response=>{response.resume();response.once('end',resolve);});
  request.once('error',reject);request.write(packet);request.end();
 });
 await send(Buffer.from([1,0,2,0]));
 assert.deepEqual(Array.from((await reader.read()).value),[1,0,2,0]);
 await send(Buffer.from([3,0,4,0]));
 assert.deepEqual(Array.from((await reader.read()).value),[3,0,4,0]);
 await reader.cancel();
});

test('pairing, authorization, PCM relay and sender cleanup',async()=>{
 const {server}=createRelay({code:'123456'});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base=`http://127.0.0.1:${server.address().port}`;let reader,upload;
 try{
  assert.equal((await fetch(base+'/api/status')).status,401);
  assert.equal((await fetch(base+'/api/pair',{method:'POST',body:JSON.stringify({code:'000000'})})).status,401);
  const paired=await fetch(base+'/api/pair',{method:'POST',body:JSON.stringify({code:'123456'})});const {token}=await paired.json();assert.equal(token.length,48);
  const headers={Authorization:`Bearer ${token}`};
  assert.equal((await fetch(base+'/api/audio',{method:'POST',headers:{...headers,'X-Stream-Id':'x'.repeat(65)},body:'invalid'})).status,400);
  assert.equal((await (await fetch(base+'/api/status',{headers})).json()).activeStreamId,null);
  assert.equal((await fetch(base+'/api/status',{headers:{...headers,Origin:'http://other'}})).status,403);
  const response=await fetch(base+'/api/listen',{headers});reader=response.body.getReader();
  const streamId='d97966fa-4f9f-4bf7-bc7b-87bdc27536c1';
  upload=http.request(base+'/api/audio',{method:'POST',headers:{...headers,'X-Stream-Id':streamId}});upload.on('error',()=>{});
  const packet=Buffer.from([0,0,255,127,0,128,1,0]);upload.write(packet);
  const received=await reader.read();assert.deepEqual(Buffer.from(received.value),packet);
  const status=await (await fetch(base+'/api/status',{headers})).json();assert.equal(status.streaming,true);assert.equal(status.bytes,packet.length);assert.equal(status.listeners,1);assert.equal(status.activeStreamId,streamId);
  assert.equal((await fetch(base+'/api/audio',{method:'POST',headers:{...headers,'X-Stream-Id':'other-stream'},body:packet})).status,409);
  assert.equal((await fetch(base+'/api/audio',{method:'POST',headers:{Authorization:'Bearer invalid','X-Stream-Id':'unauthorized-stream'},body:packet})).status,401);
  assert.equal((await (await fetch(base+'/api/status',{headers})).json()).activeStreamId,streamId);
  await new Promise((resolve,reject)=>{upload.once('response',res=>{res.resume();res.once('end',resolve);});upload.once('error',reject);upload.end();});
  const stopped=await (await fetch(base+'/api/status',{headers})).json();assert.equal(stopped.streaming,false);assert.equal(stopped.activeStreamId,null);
  assert.equal((await fetch(base+'/../server.mjs')).status,404);
  const download=await fetch(base+'/download/android');
  assert.ok(download.status===200||download.status===404);
  if(download.status===200){assert.equal(download.headers.get('content-type'),'application/vnd.android.package-archive');await download.body.cancel();}
  else assert.match((await download.json()).error,/尚未构建/);
 }finally{upload?.destroy();await reader?.cancel();server.closeAllConnections();await new Promise(r=>server.close(r));}
});

test('pairing attempts are rate limited',async()=>{const {server}=createRelay({code:'123456'});await new Promise(r=>server.listen(0,'127.0.0.1',r));try{for(let i=0;i<11;i++){const response=await fetch(`http://127.0.0.1:${server.address().port}/api/pair`,{method:'POST',body:'{"code":"000000"}'});assert.equal(response.status,i===10?429:401);}}finally{server.closeAllConnections();await new Promise(r=>server.close(r));}});
