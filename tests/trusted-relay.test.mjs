import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHmac,randomBytes} from 'node:crypto';
import {createRelay} from '../server.mjs';

async function relay(t,options={}){
 const {server}=createRelay({code:'246810',...options});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const close=()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});
 t.after(close);
 const base='http://127.0.0.1:'+server.address().port+'/api/';
 const post=(path,body={},headers={},localAddress='127.0.0.1')=>new Promise((resolve,reject)=>{
  const req=http.request(base+path,{method:'POST',headers,localAddress},res=>{
   let data='';res.setEncoding('utf8');res.on('data',value=>data+=value);
   res.on('end',()=>resolve({status:res.statusCode,...JSON.parse(data)}));
  });
  req.on('error',reject);req.end(JSON.stringify(body));
 });
 const info=async()=> (await fetch(base+'connection-info')).json();
 const remember=async()=>{
  const paired=await post('pair',{code:'246810',remember:true});
  assert.equal(paired.status,200);
  assert.ok(/^[a-f0-9]{32}$/.test(paired.deviceId));
  assert.ok(/^[a-f0-9]{64}$/.test(paired.deviceSecret));
  return paired;
 };
 return {base,post,info,remember,close};
}

const auth=({token})=>({Authorization:'Bearer '+token});
async function challenge(post,{deviceId,deviceSecret}){
 const clientNonce=randomBytes(16).toString('hex');
 const first=await post('reconnect',{deviceId,clientNonce});
 assert.equal(first.status,200);
 assert.ok(/^[a-f0-9]{32}$/.test(first.serverNonce));
 assert.deepEqual(Object.keys(first).sort(),['proof','serverNonce','status']);
 const {serverNonce}=first;
 const sign=(prefix,suffix='')=>createHmac('sha256',Buffer.from(deviceSecret,'hex'))
  .update([prefix,deviceId,clientNonce,serverNonce].join(':')+suffix).digest('hex');
 assert.ok(first.proof===sign('server'));
 const second={deviceId,clientNonce,serverNonce,proof:sign('phone')};
 return {second,redeem:async()=>{
  const result=await post('reconnect',second);
  assert.equal(result.status,200);
  assert.ok(/^[a-f0-9]{48}$/.test(result.token));
  assert.ok(result.proof===sign('token',':'+result.token));
  assert.equal(result.deviceSecret,undefined);
  assert.deepEqual([result.sampleRate,result.channels,result.format],[48000,1,'s16le']);
  return result;
 }};
}

test('remembering is opt-in and a fresh two-way challenge issues a new sender-only token',async t=>{
 const {base,post,info,remember}=await relay(t);
 const legacy=await post('pair',{code:'246810'});
 assert.deepEqual(Object.keys(legacy).sort(),['channels','format','sampleRate','status','token']);
 const device=await remember();
 assert.equal((await info()).trustedCount,1);
 const {second,redeem}=await challenge(post,device);
 const restored=await redeem();
 assert.ok(restored.token!==device.token);
 assert.equal((await post('reconnect',second)).status,401);
 for(const session of [device,restored]){
  const listener=await fetch(base+'listen',{headers:auth(session)});
  await listener.body.cancel();
   assert.ok([401,403].includes(listener.status));
   assert.equal((await fetch(base+'status',{headers:auth(session)})).status,session===device?401:200);
 }
});

test('wrong peer, invalid proof, unknown device and expired challenges cannot authorize a stream',async t=>{
 let time=1000;
 const {post,remember}=await relay(t,{now:()=>time});
 const device=await remember();
 const first=await challenge(post,device);
 assert.equal((await post('reconnect',first.second,{},'127.0.0.2')).status,401);
 await first.redeem();
 const invalid=await challenge(post,device);
 assert.equal((await post('reconnect',{...invalid.second,proof:'0'.repeat(64)})).status,401);
 assert.equal((await post('reconnect',invalid.second)).status,401);
 assert.equal((await post('reconnect',{deviceId:'0'.repeat(32),clientNonce:'1'.repeat(32)})).status,401);
 const expired=await challenge(post,device);
 time+=15000;
 assert.equal((await post('reconnect',expired.second)).status,401);
 const race=await challenge(post,device);
 const attempts=await Promise.all([post('reconnect',race.second),post('reconnect',race.second)]);
 assert.deepEqual(attempts.map(item=>item.status).sort(),[200,401]);
});

test('HTTP fallback requests require the same phone, a fresh approval and a single redemption',async t=>{
 let time=1000;
 const {post,info}=await relay(t,{now:()=>time});
 const requestId='known-address-phone-id';
 const send=(path,peer)=>post(path,{requestId,remember:true},{},peer);
 assert.equal((await post('connection-requests',{requestId:'short'})).status,400);
 assert.deepEqual(await send('connection-requests'),{requestId,status:200});
 assert.equal((await send('connection-requests','127.0.0.2')).status,403);
 assert.equal((await send('pair')).status,202);
 time+=59000;
 assert.equal((await send('connection-requests')).status,200);
 assert.equal((await info()).pendingRequests[0].createdAt,1000);
 assert.equal((await send('connection-requests/approve')).status,200);
 assert.equal((await send('pair','127.0.0.2')).status,403);
 assert.ok((await send('pair')).deviceSecret);
 assert.equal((await send('pair')).status,403);
 assert.equal((await send('connection-requests')).status,403);
 assert.deepEqual((await info()).pendingRequests,[]);
 time+=1000;
 assert.equal((await send('connection-requests')).status,200);
 assert.equal((await send('pair')).status,202);
});

test('only a local operator can revoke remembered uploads, pending approvals and challenges',{timeout:5000},async t=>{
 const {base,post,info,remember}=await relay(t);
 const operator=await post('pair',{code:'246810'});
 const phone=await remember(),other=await remember();
 const {second}=await challenge(post,phone);
 const id={requestId:'approved-before-forget'};
 assert.equal((await post('connection-requests',id)).status,200);
 assert.equal((await post('connection-requests/approve',id)).status,200);
 const reader=(await fetch(base+'listen',{headers:auth(operator)})).body.getReader();
 t.after(()=>reader.cancel().catch(()=>{}));
 const send=(session,value)=>{
  const req=http.request(base+'audio',{method:'POST',headers:{...auth(session),'X-Stream-Id':'phone-stream'}});
  req.on('error',()=>{});req.write(Buffer.from([value,0]));t.after(()=>req.destroy());return req;
 };
 const status=async session=>(await fetch(base+'status',{headers:auth(session)})).json();
 send(phone,1);
 assert.deepEqual(Array.from((await reader.read()).value),[1,0]);
 assert.equal((await status(other)).activeStreamId,null);
 assert.equal((await status(operator)).activeStreamId,'phone-stream');
 assert.equal((await post('audio',{}, {...auth(other),'X-Stream-Id':'phone-stream'})).status,409);
 assert.equal((await post('audio',{}, {...auth(phone),'X-Stream-Id':'different'})).status,409);
 const refreshed=await (await challenge(post,phone)).redeem();
 const stream=send(refreshed,2);
 assert.deepEqual(Array.from((await reader.read()).value),[2,0]);
 for(const headers of [{Host:'example.com'},{Origin:'http://example.com'},{'Sec-Fetch-Site':'cross-site'}]){
  assert.equal((await post('forget-devices',{},headers)).status,403);
 }
 assert.equal((await post('forget-devices',{},auth(phone),'127.0.0.2')).status,403);
 assert.equal((await info()).trustedCount,2);
 const closed=new Promise(resolve=>stream.once('close',resolve));
 assert.deepEqual(await post('forget-devices'),{status:200,ok:true});
 await closed;
 const guide=await info();
 assert.equal(guide.trustedCount,0);
 assert.ok(guide.pairingCode!=='246810');
 assert.equal((await post('pair',{code:'246810',remember:true})).status,401);
 assert.equal((await post('pair',id)).status,403);
 assert.equal((await post('reconnect',second)).status,401);
 for(const session of [phone,other,refreshed])assert.equal((await fetch(base+'status',{headers:auth(session)})).status,401);
 assert.equal((await status(operator)).streaming,false);
 assert.equal((await status(operator)).listeners,1);
});

test('forget during a slow credential write takes priority and never returns a fresh credential',{timeout:5000},async t=>{
 let resume,started;
 const blocked=new Promise(resolve=>{resume=resolve;});
 const writing=new Promise(resolve=>{started=resolve;});
 const deviceStore={entries:[],save:async()=>{started();await blocked;},clear:async()=>{}};
 const {post,info}=await relay(t,{deviceStore});
 const pairing=post('pair',{code:'246810',remember:true});
 await writing;
 const forgetting=post('forget-devices');
 while((await info()).pairingCode==='246810')await new Promise(resolve=>setImmediate(resolve));
 resume();
 const result=await pairing;
 assert.equal(result.status,403);
 assert.equal(result.deviceSecret,undefined);
 assert.equal(result.token,undefined);
 assert.equal((await forgetting).status,200);
 assert.equal((await info()).trustedCount,0);
});

test('a failed persistent deletion reports the problem without losing the retry state',async t=>{
 let failures=1;
 const deviceStore={entries:[],save:async()=>{},clear:async()=>{if(failures--)throw Error('write denied');}};
 const {base,post,remember}=await relay(t,{deviceStore});
 const device=await remember();
 assert.equal((await post('forget-devices')).status,503);
 assert.equal((await fetch(base+'status',{headers:auth(device)})).status,200);
 assert.equal((await post('forget-devices')).status,200);
 assert.equal((await fetch(base+'status',{headers:auth(device)})).status,401);
});

test('a stale token cannot replace a newer token for the same remembered phone',async t=>{
 const {base,post,remember}=await relay(t);
 const first=await remember();
 const second=await challenge(post,first).then(value=>value.redeem());
 const old=http.request(base+'audio',{method:'POST',headers:{...auth(first),'X-Stream-Id':'late-old'}});
 old.on('error',()=>{}); old.end(Buffer.from([1,0]));
 await new Promise(resolve=>old.once('close',resolve));
 assert.equal((await fetch(base+'status',{headers:auth(second)})).status,200);
 assert.equal((await post('audio',{}, {...auth(first),'X-Stream-Id':'late-old'})).status,401);
});
