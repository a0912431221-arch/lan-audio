import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {createHmac} from 'node:crypto';
import {createRelay} from '../server.mjs';

const address='192.168.242.17';
const interfaces=()=>({
 'vEthernet (Test)':[{family:'IPv4',address:'192.168.12.1'}],
 tun0:[{family:'IPv4',address:'172.28.30.1'}],
 'Wi-Fi':[{family:'IPv4',address:'10.84.110.57'}]
});
const key='a1'.repeat(32);
const nonce='b2'.repeat(16);

async function relay(t,options={}){
 const {server,code}=createRelay({interfaces,...options});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(done=>{server.closeAllConnections();server.close(done);}));
 const base='http://127.0.0.1:'+server.address().port;
 const pull=(body={address},{headers,...init}={})=>fetch(base+'/api/phone-stream',{
  method:'POST',headers:{Origin:base,'Content-Type':'application/json',...headers},
  body:JSON.stringify(body),...init
 });
 return {base,pull,code};
}

async function failure(response,status,retryable=false){
 assert.equal(response.status,status);
 assert.equal(response.headers.has('x-lan-resume'),false);
 const data=await response.json();
 assert.equal(data.retryable,retryable);
 assert.match(data.error,/[\u4e00-\u9fff]/);
 return data.error;
}

async function phoneFixture(t,options={}){
 const phone=net.createServer();
 phone.listen(0,'127.0.0.1');await once(phone,'listening');
 const sockets=new Set();
 phone.on('connection',socket=>{
  sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));
 });
 t.after(()=>{for(const socket of sockets)socket.destroy();phone.close();});
 const service=await relay(t,{dialPhone:()=>net.createConnection(phone.address().port,'127.0.0.1'),...options});
 async function open(body,init){
  const accepted=once(phone,'connection');
  const response=service.pull(body,init);
  const [socket]=await accepted;
  const lines=createInterface({input:socket})[Symbol.asyncIterator]();
  const read=async()=>(await lines.next()).value;
  const hello=await read();
  assert.match(hello,/^LAN_AUDIO_PULL_V1 [a-f0-9]{32}$/);
  return {socket,response,read,clientNonce:hello.split(' ')[1]};
 }
 return {...service,open};
}

test('phone pull requires an explicit same-origin local POST with JSON',async t=>{
 const {base,pull}=await relay(t);
 const url=base+'/api/phone-stream';
 await failure(await fetch(url,{headers:{Origin:base}}),405);
 await failure(await fetch(url,{method:'POST',body:'{}'}),403);
 await failure(await pull(undefined,{headers:{Origin:'http://elsewhere.invalid'}}),403);
 await failure(await pull(undefined,{headers:{'Sec-Fetch-Site':'cross-site'}}),403);
 await failure(await pull(undefined,{headers:{'Content-Type':'text/plain'}}),415);
 await failure(await pull(undefined,{body:'{'}),400);
 await failure(await pull({address:'x'.repeat(1024)}),413);
 for(const [localAddress,host] of [['127.0.0.2',new URL(base).host],['127.0.0.1','other.invalid']]){
  const request=http.request(url,{method:'POST',localAddress,headers:{
   Host:host,Origin:'http://'+host,'Content-Type':'application/json','X-Forwarded-For':'127.0.0.1'
  }});
  request.end(JSON.stringify({address}));
  const [response]=await once(request,'response');
  assert.equal(response.statusCode,403);response.resume();
 }
});

test('only a literal private IPv4 phone address can reach the fixed TCP port',async t=>{
 const calls=[];
 const {pull}=await relay(t,{dialPhone:options=>{
  calls.push(options);throw Object.assign(Error(),{code:'ENETUNREACH'});
 }});
 for(const invalid of [undefined,null,{},'127.0.0.1','0.0.0.0','1.1.1.1','169.254.169.254','172.32.0.1',
  '100.64.0.10','192.168.1.999','192.168.01.1','10.1','0x0a000001','[::1]','phone.lan',
  'https://'+address,address+':8787',address+'/audio',address+'?a','10.1.1.1@'+address,address+'#x']){
  await failure(await pull({address:invalid}),400);
 }
 for(const resumeKey of [false,null,'',key.slice(2),key.toUpperCase(),[key]])await failure(await pull({address,resumeKey}),400);
 for(const item of Object.values(interfaces()).flat()){
  if(item?.family==='IPv4'&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address)){
   assert.match(await failure(await pull({address:item.address}),422),/电脑本机/);
  }
 }
 assert.deepEqual(calls,[]);
 for(const [input,host] of [[address,address],['http://10.22.33.44:8790/','10.22.33.44'],['172.31.1.6:8790','172.31.1.6']]){
  const message=await failure(await pull({address:input}),502,true);
  assert.match(message,/同一.*Wi-Fi.*热点.*新.*地址/);
  assert.equal(calls.at(-1).host,host);assert.equal(calls.at(-1).port,8790);
 }
});

test('connection guide ranks the physical LAN before tunnel and virtual adapters',async t=>{
 const {base}=await relay(t);
 const {lanUrls}=await (await fetch(base+'/api/connection-info')).json();
 const hosts=lanUrls.map(url=>new URL(url).hostname);
 assert.equal(hosts[0],'10.84.110.57');
 assert.deepEqual(hosts.slice(1).sort(),['172.28.30.1','192.168.12.1']);
});

test('approval strips split handshake lines while preserving coalesced binary audio',{timeout:3000},async t=>{
 const {open}=await phoneFixture(t);
 const {socket,response,read}=await open();
 socket.write('CHALL');socket.write('ENGE '+nonce+'\r\n');
 assert.equal(await read(),'PAIR');
 socket.write('WAIT\nREA');
 const pcm=Buffer.from([0,255,13,10,128,0,22,1]);
 socket.write(Buffer.concat([Buffer.from('DY '+key+' 48000 1 s16le\n'),pcm.subarray(0,3)]));
 socket.end(pcm.subarray(3));
 const result=await response;
 assert.equal(result.status,200);
 assert.equal(result.headers.get('cache-control'),'no-store');
 assert.equal(result.headers.get('x-lan-resume'),key);
 assert.equal(result.headers.get('x-audio-format'),'s16le; rate=48000; channels=1');
 assert.deepEqual(Buffer.from(await result.arrayBuffer()),pcm);
});

test('resume requires mutual proof with new nonces and never falls back to PAIR',{timeout:3000},async t=>{
 const {open}=await phoneFixture(t);
 const seen=new Set();
 for(const mode of ['wrong-proof','unrequested-pairing','valid']){
  const {socket,response,read,clientNonce}=await open({address,resumeKey:key});
  assert.equal(seen.has(clientNonce),false);seen.add(clientNonce);
  const sign=label=>createHmac('sha256',Buffer.from(key,'hex')).update(label+':'+clientNonce+':'+nonce,'ascii').digest('hex');
  socket.write('CHALLENGE '+nonce+'\n');
  assert.equal(await read(),'RESUME '+sign('resume'));
  if(mode==='unrequested-pairing')socket.end('READY '+key+' 48000 1 s16le\n');
  else socket.end('RESUMED '+sign(mode==='valid'?'ready':'resume')+' 48000 1 s16le\n\u0001\u0000');
  const result=await response;
  if(mode!=='valid'){
   await failure(result,403);
   assert.equal(await read(),undefined);
  }else{
   assert.equal(result.status,200);
   assert.equal(result.headers.get('x-lan-resume'),key);
   assert.deepEqual(Array.from(new Uint8Array(await result.arrayBuffer())),[1,0]);
  }
 }
});

test('first-time pairing requires exactly one WAIT before READY',{timeout:3000},async t=>{
 const {open}=await phoneFixture(t);
 for(const prefix of ['','WAIT\nWAIT\n']){
  const {socket,read,response}=await open();
  socket.write('CHALLENGE '+nonce+'\n');
  assert.equal(await read(),'PAIR');
  socket.end(prefix+'READY '+key+' 48000 1 s16le\n\u0001\u0000');
  await failure(await response,422);
  assert.equal(await read(),undefined);
 }
});

test('phone decisions and malformed replies stop pairing without leaking credentials',{timeout:5000},async t=>{
 const {open}=await phoneFixture(t);
 for(const [line,status] of [['ERROR BUSY',409],['ERROR DENIED',403],['ERROR EXPIRED',403],
  ['ERROR INVALID',403],['ERROR TIMEOUT',504],['WAIT\nREADY '+key+' 44100 1 s16le',422],
  ['WAIT\nREADY '+key.toUpperCase()+' 48000 1 s16le',422],['HTTP/1.1 302 Found',422],['A'.repeat(201),422]]){
  const {socket,read,response}=await open();
  if(line!=='ERROR BUSY'){
   socket.write('CHALLENGE '+nonce+'\n');
   assert.equal(await read(),'PAIR');
  }
  socket.write(line+(line.length>200?'':'\n'));
  const message=await failure(await response,status);
  assert.equal(message.includes(key),false);
  assert.equal(await read(),undefined);
 }
});

test('one pending phone pull at a time and cancelling approval releases its socket',{timeout:4000},async t=>{
 const {open,pull}=await phoneFixture(t);
 const controller=new AbortController();
 const pending=await open({address},{signal:controller.signal});
 pending.socket.write('CHALLENGE '+nonce+'\n');
 assert.equal(await pending.read(),'PAIR');
 pending.socket.write('WAIT\n');
 await failure(await pull(undefined,{signal:AbortSignal.timeout(1000)}),409);
 controller.abort();
 await assert.rejects(pending.response,{name:'AbortError'});
 assert.equal(await pending.read(),undefined);
 const next=await open();
 next.socket.end('ERROR DENIED\n');await failure(await next.response,403);
});

test('an upload keeps its listeners and takes precedence over a pending approval',{timeout:5000},async t=>{
 const {base,code,open,pull}=await phoneFixture(t);
 const {token}=await (await fetch(base+'/api/pair',{method:'POST',body:JSON.stringify({code})})).json();
 const headers={Authorization:'Bearer '+token,'X-Stream-Id':'original'};
 const listener=(await fetch(base+'/api/listen',{headers})).body.getReader();
 t.after(()=>listener.cancel().catch(()=>{}));
 const pending=await open();
 const upload=http.request(base+'/api/audio',{method:'POST',headers});
 upload.on('error',()=>{});t.after(()=>upload.destroy());
 upload.write(Buffer.from([1,0]));
 assert.deepEqual(Array.from((await listener.read()).value),[1,0]);
 await failure(await pending.response,409);
 assert.equal(await pending.read(),undefined);
 await failure(await pull(),409);
 upload.write(Buffer.from([2,0]));
 assert.deepEqual(Array.from((await listener.read()).value),[2,0]);
 upload.end();const [saved]=await once(upload,'response');saved.resume();
 const {socket,response,read}=await open();
 socket.write('CHALLENGE '+nonce+'\n');assert.equal(await read(),'PAIR');
 socket.write('WAIT\nREADY '+key+' 48000 1 s16le\n');
 const pulled=(await response).body.getReader();
 assert.equal((await fetch(base+'/api/audio',{method:'POST',headers,body:'upload'})).status,409);
 await failure(await pull(),409);
 socket.write(Buffer.from([3,0]));
 assert.deepEqual(Array.from((await pulled.read()).value),[3,0]);
 await pulled.cancel();assert.equal(await read(),undefined);
 assert.equal((await fetch(base+'/api/audio',{method:'POST',headers,body:Buffer.from([4,0])})).status,200);
 assert.deepEqual(Array.from((await listener.read()).value),[4,0]);
});

test('timeouts distinguish unreachable phone, missed approval and stalled live audio',{timeout:4000},async t=>{
 const {open}=await phoneFixture(t,{phoneTimeouts:{handshake:180,approval:200,idle:180}});
 const unreachable=await open();
 unreachable.socket.write('CHALL');
 assert.match(await failure(await unreachable.response,504,true),/同一.*Wi-Fi.*热点.*新.*地址/);
 assert.equal(await unreachable.read(),undefined);
 const waiting=await open();
 waiting.socket.write('CHALLENGE '+nonce+'\n');assert.equal(await waiting.read(),'PAIR');
 waiting.socket.write('WAIT\n');
 assert.match(await failure(await waiting.response,504),/允许/);
 assert.equal(await waiting.read(),undefined);
 const idle=await open();
 idle.socket.write('CHALLENGE '+nonce+'\n');assert.equal(await idle.read(),'PAIR');
 idle.socket.write('WAIT\nREADY '+key+' 48000 1 s16le\n');
 const result=await idle.response;
 assert.equal(result.status,200);
 assert.equal((await result.arrayBuffer()).byteLength,0);
 assert.equal(await idle.read(),undefined);
});

test('a stalled browser cannot leave an unbounded backlog or keep the source',{timeout:4000},async t=>{
 const {open}=await phoneFixture(t);
 const {socket,response,read}=await open();
 socket.write('CHALLENGE '+nonce+'\n');assert.equal(await read(),'PAIR');
 socket.write('WAIT\nREADY '+key+' 48000 1 s16le\n');
 const result=await response;assert.equal(result.status,200);
 const closed=new Promise(done=>socket.once('close',done));
 // Do not read the HTTP response. Fill the OS send buffer as well as the
 // application queue so this does not depend on the TCP packet size.
 socket.write(Buffer.alloc(12*1024*1024));
 await closed;
 await result.body.cancel().catch(()=>{});
 const next=await open();
 next.socket.end('ERROR DENIED\n');await failure(await next.response,403);
});
