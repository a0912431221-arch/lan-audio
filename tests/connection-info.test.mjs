import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import dgram from 'node:dgram';
import {once} from 'node:events';
import {networkInterfaces} from 'node:os';
import {createRelay} from '../server.mjs';

async function discoveryRelay(t,options={}){
 const {server}=createRelay({code:'246810',discoveryPort:0,...options});
 const socket=dgram.createSocket('udp4');
 t.after(async()=>{
  socket.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
 });
 const ready=once(server,'discovery-listening',{signal:AbortSignal.timeout(2000)});
 server.listen(0,'::');
 const [udpPort]=await ready;
 const port=server.address().port;
 const discover=async requestId=>{
  const reply=once(socket,'message',{signal:AbortSignal.timeout(2000)});
  socket.send('LAN_AUDIO_DISCOVER_V1:'+requestId,udpPort,'127.0.0.1');
  const [data]=await reply;
  return data.toString();
 };
 const post=(path,body,localAddress='127.0.0.1')=>new Promise((resolve,reject)=>{
  const req=http.request({hostname:'127.0.0.1',port,localAddress,path:'/api/'+path,method:'POST'},res=>{
   let data='';res.setEncoding('utf8');
   res.on('data',chunk=>data+=chunk);
   res.on('end',()=>resolve({status:res.statusCode,json:JSON.parse(data)}));
  });
  req.on('error',reject);
  req.end(JSON.stringify(body));
 });
 return {port,udpPort,discover,post,pending:async()=>(await get(port)).json.pendingRequests};
}

test('UDP multicast and unicast probes without a request ID reply silently without asking for approval',async t=>{
 const {port,udpPort,pending}=await discoveryRelay(t);
 assert.equal((await get(port)).json.discoveryReady,true);
 const probe=dgram.createSocket('udp4');
 probe.bind(0,'127.0.0.1');await once(probe,'listening');t.after(()=>probe.close());
 probe.setMulticastInterface('127.0.0.1');probe.setMulticastLoopback(true);
 for(const host of ['127.0.0.1','239.255.87.89']){
  const reply=once(probe,'message',{signal:AbortSignal.timeout(2000)});
  probe.send('LAN_AUDIO_DISCOVER_V1',udpPort,host);
  assert.equal((await reply)[0].toString(),'LAN_AUDIO_HERE_V1:'+port);
 }
 assert.deepEqual(await pending(),[]);
});

test('an unavailable UDP port leaves HTTP pairing usable and readiness reports the failure',async t=>{
 const occupied=dgram.createSocket('udp4');
 occupied.bind(0,'0.0.0.0');await once(occupied,'listening');
 t.after(()=>occupied.close());
 const {server}=createRelay({discoveryPort:occupied.address().port});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const port=server.address().port;
 const {json:guide}=await get(port);
 assert.equal(guide.discoveryReady,false);
 const response=await fetch('http://127.0.0.1:'+port+'/api/connection-requests',{method:'POST',body:JSON.stringify({requestId:'manual-when-udp-fails'})});
 assert.equal(response.status,200);
 assert.equal((await get(port)).json.pendingRequests.length,1);
});

test('discovery keeps at most 64 records, preserves existing requests and frees space on expiry',async t=>{
 let time=1000000;
 const {port,discover,post,pending}=await discoveryRelay(t,{now:()=>time});
 for(let i=0;i<64;i++)await discover('discovery-capacity-'+i);
 const overflow='discovery-capacity-64';
 assert.equal(await discover(overflow),'LAN_AUDIO_HERE_V1:'+port);
 assert.equal((await pending()).length,64);
 assert.equal((await post('pair',{requestId:'discovery-capacity-0'})).status,202);
 assert.equal((await post('pair',{requestId:overflow})).status,403);
 assert.equal((await post('pair',{code:'246810'})).status,200);
 time+=60000;
 await discover(overflow);
 assert.deepEqual((await pending()).map(item=>item.requestId),[overflow]);
});

test('approval expires 60 seconds after the first datagram even when the phone retries',async t=>{
 let time=1000000;
 const {discover,post,pending}=await discoveryRelay(t,{now:()=>time});
 const requestId='first-datagram-expiration';
 await discover(requestId);
 time+=59999;
 await discover(requestId);
 assert.equal((await pending())[0].createdAt,1000000);
 assert.equal((await post('connection-requests/approve',{requestId})).status,200);
 time++;
 assert.equal((await post('pair',{requestId})).status,403);
 assert.deepEqual(await pending(),[]);
});

test('UDP retries preserve the decision and cannot reopen rejected or redeemed requests',async t=>{
 const {discover,post,pending}=await discoveryRelay(t);
 for(const action of ['approve','reject']){
  const requestId='discovery-retry-'+action;
  await discover(requestId);
  assert.equal((await post('connection-requests/'+action,{requestId})).status,200);
  await discover(requestId);
  assert.deepEqual(await pending(),[]);
  if(action==='approve'){
   const attempts=await Promise.all([post('pair',{requestId}),post('pair',{requestId})]);
   assert.deepEqual(attempts.map(item=>item.status).sort(),[200,403]);
   await discover(requestId);
  }
  assert.equal((await post('pair',{requestId})).status,403);
  assert.equal((await post('connection-requests/approve',{requestId})).status,404);
  assert.deepEqual(await pending(),[]);
 }
});

test('only the discovering phone can poll or redeem its approval over IPv4-mapped HTTP',async t=>{
 const {discover,post}=await discoveryRelay(t);
 const requestId='phone-owned-request-01';
 await discover(requestId);
 for(const action of ['approve','reject']){
  assert.equal((await post('connection-requests/'+action,{requestId},'127.0.0.2')).status,403);
 }
 assert.equal((await post('pair',{requestId},'127.0.0.2')).status,403);
 assert.equal((await post('connection-requests/approve',{requestId})).status,200);
 assert.equal((await post('pair',{requestId},'127.0.0.2')).status,403);
 const result=await post('pair',{requestId});
 assert.equal(result.status,200);
 assert.match(result.json.token,/^[a-f0-9]{48}$/);
});

test('discovery waits for local approval without consuming the manual pairing budget',async t=>{
 const {port,discover,post,pending}=await discoveryRelay(t);
 const requestId='phone-id-1234567890';
 assert.equal(await discover(requestId),'LAN_AUDIO_HERE_V1:'+port+':'+requestId);
 assert.deepEqual((await pending()).map(item=>item.requestId),[requestId]);
 for(let i=0;i<12;i++){
  const response=await post('pair',{requestId});
  assert.equal(response.status,202);
  assert.equal('token' in response.json,false);
 }
 assert.equal((await post('pair',{code:'246810'})).status,200);
 assert.deepEqual(await post('connection-requests/approve',{requestId}),{status:200,json:{ok:true}});
 assert.deepEqual(await pending(),[]);
 assert.equal((await post('pair',{requestId})).status,200);
});

function get(port,{host=`localhost:${port}`,address='127.0.0.1',headers={}}={}){
 return new Promise((resolve,reject)=>{
  const req=http.get({hostname:address,port,path:'/api/connection-info',headers:{Host:host,...headers}},res=>{
   let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body,json:JSON.parse(body)}));
  });req.on('error',reject);
 });
}

test('local operator can read correct connection guide but rebinding and foreign origins cannot read pairing code',async()=>{
 const {server}=createRelay({code:'246810'});await new Promise(resolve=>server.listen(0,'0.0.0.0',resolve));const port=server.address().port;
 try{
  const allowed=await get(port);assert.equal(allowed.status,200);assert.equal(allowed.json.pairingCode,'246810');assert.equal(allowed.json.port,port);
  assert.equal(allowed.headers['cache-control'],'no-store');assert.equal('token' in allowed.json,false);
  assert.ok(Array.isArray(allowed.json.lanUrls));for(const url of allowed.json.lanUrls)assert.equal(new URL(url).port,String(port));
  assert.equal((await get(port,{host:`127.0.0.1:${port}`})).status,200);
  for(const host of [`evil.example:${port}`,`localhost.evil.example:${port}`,`localhost:${port+1}`,`localhost`,`127.0.0.2:${port}`]){
   const denied=await get(port,{host});assert.equal(denied.status,403,host);assert.equal(denied.body.includes('246810'),false);
  }
  for(const headers of [{Origin:'http://evil.example'},{'Sec-Fetch-Site':'cross-site'}]){
   const denied=await get(port,{headers});assert.equal(denied.status,403);assert.equal(denied.body.includes('246810'),false);
  }
  const address=Object.values(networkInterfaces()).flat().find(item=>item.family==='IPv4'&&!item.internal)?.address;
  if(address){const denied=await get(port,{address,headers:{'X-Forwarded-For':'127.0.0.1','X-Forwarded-Host':`localhost:${port}`}});assert.equal(denied.status,403);assert.equal(denied.body.includes('246810'),false);}
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
