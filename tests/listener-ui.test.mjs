import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const localGuide=()=>({pairingCode:'246810',trustedCount:1,discoveryReady:true,lanUrls:[]});
const page=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
const resumeKey='ba'.repeat(32);
function phoneAudio(response,key=resumeKey,format='s16le; rate=48000; channels=1'){
 return {...response,headers:new Headers({'X-Lan-Resume':key,'X-Audio-Format':format})};
}
const json=(data,status=200)=>({ok:status>=200&&status<300,status,json:async()=>data});
const waitForAbort=signal=>new Promise((resolve,reject)=>{
 const abort=()=>reject(Object.assign(new Error('stopped'),{name:'AbortError'}));
 if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
});
function stream(fragments){
 let index=0;
 return {ok:true,status:200,body:{getReader:()=>({
  read:async()=>index<fragments.length?{done:false,value:fragments[index++]}:{done:true}
 })}};
}
function liveAudio(signal){
 return {status:200,ok:true,body:{getReader:()=>({read:()=>waitForAbort(signal)})}};
}
function clock(){
 let now=0,id=0;
 const timers=new Map();
 function add(callback,delay,repeat=false){
  timers.set(++id,{callback,at:now+delay,repeat:repeat?delay:0});return id;
 }
 const clear=key=>timers.delete(key);
 async function advance(ms){
  const end=now+ms;
  for(;;){
   const next=[...timers].filter(([,entry])=>entry.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
   if(!next)break;
   const [key,entry]=next;now=entry.at;
   if(entry.repeat)entry.at+=entry.repeat;else clear(key);
   entry.callback();await tick();
  }
  now=end;
 }
 return {advance,api:{setInterval:(fn,delay)=>add(fn,delay,true),clearInterval:clear,setTimeout:add,clearTimeout:clear}};
}
async function setup(fragments,{connectionInfo=null,codeValue='123456',autoPair=true,onRequest=()=>{},storage=new Map()}={}){
 const elements=new Map(),events=new Map(),contexts=[],packets=[],configs=[],requests=[],resets=[];
 const {advance,api}=clock();
 const makeElement=()=>({
  value:'',hidden:false,disabled:false,children:[],
  set textContent(text){this.text=text;this.children=[];},get textContent(){return this.text;},
  append(...children){this.children.push(...children);},
  classList:{add(){},remove(){},toggle(){}}
 });
 const element=id=>{
  if(!elements.has(id)){
   const node=makeElement();
   node.value=id==='volume'?'80':id==='buffer'?'40':id==='code'?codeValue:'';
   const tag=page.match(new RegExp('<[^>]*id="'+id+'"[^>]*>'))?.[0]||'';
   node.disabled=tag.includes(' disabled');node.hidden=tag.includes(' hidden');
   elements.set(id,node);
  }
  return elements.get(id);
 };
 class AudioContext {
  constructor(){contexts.push(this);this.state='running';this.audioWorklet={addModule:async()=>{}};this.destination={};}
  async resume(){}
  async close(){this.state='closed';}
  createGain(){this.gain={value:0};return {gain:this.gain,connect(){return this;}};}
 }
 class AudioWorkletNode {
  constructor(){this.port={postMessage:buffer=>{
   if(buffer?.type==='config')configs.push(buffer);
   else if(buffer?.type==='reset')resets.push(packets.length);
   else packets.push(new Int16Array(buffer));
  }};}
  connect(){return {connect(){}};}
 }
 async function fetch(path,options={}){
  requests.push(path);
  const response=onRequest(path,options);
  if(response!==undefined)return response;
  if(path==='/api/connection-info')return json(connectionInfo,connectionInfo?200:403);
  if(path==='/api/connection-requests/approve'||path==='/api/connection-requests/reject'){
   connectionInfo.pendingRequests=[];return json({ok:true});
  }
  if(path==='/api/pair')return json({token:'test'});
  if(path==='/api/listen')return fragments?stream(fragments):liveAudio(options.signal);
  if(path==='/api/status')return json({streaming:false,bytes:0,activeStreamId:null});
  throw Error(path);
 }
 const localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)};
 const realm={document:{getElementById:element,createElement:makeElement},AudioContext,AudioWorkletNode,localStorage,
  AbortController,Uint8Array,...api,window:{addEventListener:(event,callback)=>events.set(event,callback)},fetch};
 vm.runInNewContext(await readFile(new URL('../web/app.js',import.meta.url),'utf8'),realm);
 await tick();if(autoPair)await element('pair').onclick();
 return {element,contexts,packets,configs,requests,resets,advance,hide:()=>events.get('pagehide')()};
}
test('only the local operator can enter a phone address and no connection starts on page load',async()=>{
 assert.match(page,/<[^>]+id="phone-connection"[^>]+hidden/);
 assert.match(page,/<input[^>]+id="phone-address"/);
 assert.match(page,/<button[^>]+id="connect-phone"[^>]*>连接手机<\/button>/);
 const local=await setup(undefined,{autoPair:false,connectionInfo:localGuide()});
 assert.equal(local.element('phone-connection').hidden,false);
 assert.equal(local.element('connect-phone').disabled,false);
 assert.deepEqual(local.requests,['/api/connection-info']);
 const remote=await setup(undefined,{autoPair:false});
 assert.equal(remote.element('phone-connection').hidden,true);
 assert.equal(remote.element('connect-phone').disabled,true);
 assert.deepEqual(remote.requests,['/api/connection-info']);
});
test('a single click waits for phone approval then feeds live PCM to the existing player and saves only the IP',async()=>{
 let allow,request;
 const storage=new Map();
 const {element,requests,contexts,configs,packets,advance}=await setup(undefined,{
  autoPair:false,connectionInfo:localGuide(),storage,onRequest(path,options){
   if(path==='/api/phone-stream'){
    request=options;
    return new Promise(resolve=>{allow=()=>resolve(phoneAudio({ok:true,status:200,body:{getReader(){
     const fragments=[new Uint8Array([255]),new Uint8Array([127,0,128]),new Uint8Array(1020)];
     return {read:()=>fragments.length?{done:false,value:fragments.shift()}:waitForAbort(options.signal)};
    }}}));});
   }
  }
 });
 element('phone-address').value=' http://192.168.1.42:8790/ ';
 element('buffer').value='100';
 const playing=element('connect-phone').onclick();await tick();
 assert.equal(request.method,'POST');
 assert.equal(request.headers['Content-Type'],'application/json');
 assert.deepEqual(JSON.parse(request.body),{address:'192.168.1.42'});
 assert.equal(element('stop').disabled,false);
 assert.match(element('status').textContent,/等待手机允许/);
 assert.equal(storage.size,0);await advance(45000);assert.equal(request.signal.aborted,false);
 allow();await tick();
 assert.deepEqual(Array.from(packets[0]),[32767,-32768]);
 assert.equal(element('state').textContent,'正在传音');assert.equal(element('traffic').textContent,'1 KB');
 assert.deepEqual(requests,['/api/connection-info','/api/phone-stream']);
 assert.equal(contexts[0].gain.value,.8);element('volume').value='23';element('volume').oninput();
 assert.equal(contexts[0].gain.value,.23);element('buffer').value='200';element('buffer').onchange();
 assert.deepEqual(configs.map(item=>item.bufferMs),[100,200]);
 element('stop').onclick();await playing;
 assert.equal(request.signal.aborted,true);assert.equal(contexts[0].state,'closed');
 assert.deepEqual([...storage.values()],['192.168.1.42']);
 const reload=await setup(undefined,{autoPair:false,connectionInfo:localGuide(),storage});
 assert.equal(reload.element('phone-address').value,'192.168.1.42');
 assert.deepEqual(reload.requests,['/api/connection-info']);
});
test('initial network errors and approval timeouts need a manual retry and never replay a first request',async()=>{
 const attempts=[];
 const {element,contexts,advance}=await setup(undefined,{connectionInfo:localGuide(),autoPair:false,onRequest(path,options){
  if(path!=='/api/phone-stream')return;
  attempts.push(JSON.parse(options.body));
  if(attempts.length===1)return json({error:'无法连接手机',retryable:true},502);
  if(attempts.length===2)return waitForAbort(options.signal);
  return json({error:'手机已拒绝连接。',retryable:false},403);
 }});
 element('phone-address').value='192.168.1.42';
 await element('connect-phone').onclick();
 assert.match(element('phone-note').textContent,/无法连接手机/);
 assert.match(element('phone-note').textContent,/网段.*VPN/);
 assert.match(element('connect-phone').textContent,/重试/);
 await advance(60000);assert.equal(attempts.length,1);
 const waiting=element('connect-phone').onclick();await tick();await advance(55000);await waiting;
 assert.match(element('phone-note').textContent,/超时/);
 await advance(60000);assert.equal(attempts.length,2);
 await element('connect-phone').onclick();await advance(60000);
 assert.match(element('phone-note').textContent,/拒绝/);
 assert.equal(element('stop').disabled,true);assert.equal(element('connect-phone').disabled,false);
 assert.ok(contexts.every(context=>context.state==='closed'));
 assert.deepEqual(attempts,Array(3).fill({address:'192.168.1.42'}));
});
test('only the authorized phone stream resumes after outage, drops its old backlog and stops on revoked access',async()=>{
 const attempts=[],address='192.168.1.42';
 const {element,contexts,packets,resets,advance}=await setup(undefined,{connectionInfo:localGuide(),autoPair:false,onRequest(path,options){
  if(path!=='/api/phone-stream')return;
  attempts.push(JSON.parse(options.body));
  if(attempts.length===1)return phoneAudio(stream([new Uint8Array([1,0,255])]));
  if(attempts.length===2)return json({error:'手机暂时离线。',retryable:true},502);
  if(attempts.length===3)throw new Error('connection reset');
  if(attempts.length===4)return phoneAudio(stream([new Uint8Array([2,0])]));
  return json({error:'本次共享授权已失效。',retryable:false},403);
 }});
 element('phone-address').value=address;
 await element('connect-phone').onclick();
 assert.match(element('status').textContent,/重连/);assert.equal(element('state').textContent,'已断开');
 assert.match(element('phone-note').textContent,/重连/);assert.deepEqual(resets,[1]);
 await advance(499);assert.equal(attempts.length,1);
 await advance(3001);assert.deepEqual(resets,[1,2]);
 assert.deepEqual(packets.flatMap(packet=>Array.from(packet)),[1,2]);
 assert.equal(contexts.length,1);assert.equal(contexts[0].state,'running');
 await advance(60000);
 assert.deepEqual(attempts,[{address},...Array(4).fill({address,resumeKey})]);
 assert.match(element('phone-note').textContent,/失效/);
 assert.equal(contexts[0].state,'closed');assert.equal(element('stop').disabled,true);
});
test('invalid stream headers cannot trigger playback, cache an address or authorize retries',async()=>{
 for(const [key,format] of [[''],['g'.repeat(64)],[resumeKey,'s16le; rate=44100; channels=1']]){
  const storage=new Map();
  const {element,packets,requests,contexts,advance}=await setup(undefined,{storage,connectionInfo:localGuide(),autoPair:false,
   onRequest:path=>path==='/api/phone-stream'?phoneAudio(stream([new Uint8Array([3,0])]),key,format):undefined});
  element('phone-address').value='192.168.1.42';
  await element('connect-phone').onclick();await advance(30000);
  assert.deepEqual(packets,[]);assert.equal(storage.size,0);
  assert.equal(requests.filter(path=>path==='/api/phone-stream').length,1);
  assert.equal(contexts[0].state,'closed');assert.match(element('phone-note').textContent,/格式|授权/);
 }
});
test('a pending phone request excludes other playback and is cancelled by stop or pagehide despite late results',async()=>{
 for(const leave of [false,true]){
  let resolveApproval,signal,finishGuide,finishPoll;
  const connectionInfo=localGuide();let guides=0;
  const {element,contexts,requests,advance,hide}=await setup(undefined,{connectionInfo,onRequest(path,options){
   if(path==='/api/connection-info'&&++guides===2)return new Promise(resolve=>{finishGuide=resolve;});
   if(path==='/api/status')return new Promise(resolve=>{finishPoll=resolve;});
   if(path==='/api/phone-stream'){
    signal=options.signal;return new Promise(resolve=>{resolveApproval=resolve;});
   }
  }});
  await advance(1500);
  element('phone-address').value='192.168.1.42';
  const playing=element('connect-phone').onclick();await tick();
  for(const name of ['pair','listen','connect-phone','forget-devices']){
   assert.equal(element(name).disabled,true);await element(name).onclick();
  }
  finishGuide(json({...connectionInfo,trustedCount:0}));finishPoll(json({},401));await tick();
  assert.match(element('status').textContent,/等待手机允许/);
  if(leave)hide();else element('stop').onclick();
  assert.equal(signal.aborted,true);assert.equal(contexts[0].state,'closed');
  resolveApproval(phoneAudio(stream([new Uint8Array([2,0])])));await playing;await advance(30000);
  assert.equal(requests.filter(path=>path==='/api/phone-stream').length,1);
  assert.equal(requests.filter(path=>path==='/api/pair').length,1);
  assert.ok(!requests.includes('/api/listen'));assert.equal(element('stop').disabled,true);
  if(!leave){
   const resumed=element('listen').onclick();await tick();await advance(1500);
   assert.equal(requests.filter(path=>path==='/api/status').length,2);
   element('stop').onclick();await resumed;
  }
 }
});
test('stopping a queued reconnect drops the key and requires a fresh click and approval for the same phone',async()=>{
 const attempts=[];
 const {element,contexts,advance}=await setup(undefined,{connectionInfo:localGuide(),autoPair:false,onRequest(path,options){
  if(path!=='/api/phone-stream')return;
  attempts.push(JSON.parse(options.body));return phoneAudio(stream([]));
 }});
 element('phone-address').value='192.168.1.42';
 await element('connect-phone').onclick();element('stop').onclick();await advance(30000);
 assert.equal(attempts.length,1);
 assert.match(element('status').textContent,/已断开/);
 element('phone-address').onkeydown({key:'Enter'});await tick();
 assert.deepEqual(attempts,[{address:'192.168.1.42'},{address:'192.168.1.42'}]);
 element('stop').onclick();await advance(30000);assert.equal(attempts.length,2);
 assert.ok(contexts.every(context=>context.state==='closed'));
});
test('listener disables start immediately and a cancelled old attempt cannot stop a new attempt',async()=>{
 const {element,contexts}=await setup();const first=element('listen').onclick();assert.equal(element('listen').disabled,true);
 await tick();element('stop').onclick();const second=element('listen').onclick();await tick();
 assert.equal(contexts.length,2);assert.equal(contexts[0].state,'closed');assert.equal(contexts[1].state,'running');assert.equal(element('stop').disabled,false);
 element('stop').onclick();await Promise.all([first,second]);assert.equal(contexts[1].state,'closed');assert.match(element('message').textContent,/已停止/);
});
test('odd HTTP fragment boundaries preserve signed PCM samples exactly',async()=>{
 const {element,packets}=await setup([new Uint8Array([0xff]),new Uint8Array([0x7f,0x00]),new Uint8Array([0x80,0x00,0x00])]);
 await element('listen').onclick();assert.deepEqual(packets.flatMap(packet=>Array.from(packet)),[32767,-32768,0]);
});
test('listener sends the selected playback buffer to the worklet',async()=>{
 const {element,configs}=await setup([new Uint8Array([0,0])]);
 element('buffer').value='200';await element('listen').onclick();
 assert.equal(configs.length,1);assert.equal(configs[0].type,'config');assert.equal(configs[0].bufferMs,200);
});
test('listener defaults to the low-latency playback buffer',async()=>{
 const {element,configs}=await setup([new Uint8Array([0,0])]);
 await element('listen').onclick();
 assert.equal(configs.length,1);assert.equal(configs[0].bufferMs,40);
});
test('switching buffer profiles during playback does not restart the listener',async()=>{
 const {element,configs,contexts,requests}=await setup();
 const playback=element('listen').onclick();await tick();
 element('buffer').value='100';element('buffer').onchange();
 assert.deepEqual(configs.map(item=>item.bufferMs),[40,100]);
 assert.equal(contexts.length,1);assert.equal(requests.filter(path=>path==='/api/listen').length,1);
 element('stop').onclick();await playback;
});
test('local connection guide displays real addresses and prefills code without pairing or starting audio',async()=>{
 const {element,contexts,requests}=await setup(undefined,{autoPair:false,codeValue:'',connectionInfo:{pairingCode:'246810',port:8790,lanUrls:['http://192.168.1.3:8790','http://10.0.0.2:8790']}});
 assert.equal(element('connection-guide').hidden,false);assert.equal(element('pairing-code').textContent,'246810');assert.equal(element('code').value,'246810');
 assert.deepEqual(element('lan-addresses').children.map(row=>row.children[0].textContent),['http://192.168.1.3:8790','http://10.0.0.2:8790']);
 assert.deepEqual(requests,['/api/connection-info']);assert.equal(contexts.length,0);assert.equal(element('listen').disabled,true);
});
test('local connection guide shows a pending phone request for explicit approval',async()=>{
 const {element}=await setup(undefined,{autoPair:false,connectionInfo:{pairingCode:'246810',port:8790,lanUrls:[],pendingRequests:[{requestId:'request-1234567890',address:'192.168.1.9',createdAt:1}]}});
 assert.equal(element('quick-pairing').hidden,false);assert.equal(element('pair-requests').children.length,1);
 assert.match(element('pair-requests').children[0].children[0].textContent,/192\.168\.1\.9/);
});
test('denied connection guide stays hidden and leaves manual pairing available',async()=>{
 const {element,contexts,requests}=await setup(undefined,{autoPair:false,codeValue:'135790'});
 assert.equal(element('connection-guide').hidden,true);assert.equal(element('code').value,'135790');assert.equal(element('pairing-code').textContent,undefined);
 assert.deepEqual(requests,['/api/connection-info']);assert.equal(contexts.length,0);
 await element('pair').onclick();assert.equal(element('listen').disabled,false);assert.deepEqual(requests,['/api/connection-info','/api/pair']);assert.equal(contexts.length,0);
});

test('one explicit approval connects the local listener and starts playback, ignoring does neither',async()=>{
 const info=()=>({pairingCode:'246810',port:8790,lanUrls:[],pendingRequests:[{requestId:'request-1234567890',address:'192.168.1.9',createdAt:1}]});
 const ignored=await setup(undefined,{autoPair:false,connectionInfo:info()});
 await ignored.element('pair-requests').children[0].children[2].onclick();
 assert.equal(ignored.contexts.length,0);
 assert.ok(!ignored.requests.includes('/api/pair'));
 const {element,contexts,requests}=await setup(undefined,{autoPair:false,codeValue:'',connectionInfo:info()});
 assert.equal(contexts.length,0);
 await element('pair-requests').children[0].children[1].onclick();
 await tick();
 assert.equal(element('quick-pairing').hidden,true);
 assert.ok(requests.includes('/api/connection-requests/approve'));
 assert.ok(requests.includes('/api/listen'));
 assert.equal(contexts.length,1);
 assert.equal(element('stop').disabled,false);
 element('stop').onclick();await tick();assert.equal(contexts[0].state,'closed');
});

test('a status timeout leaves live audio alone and the next poll restores the phone state',async()=>{
 let polls=0;
 const {element,contexts,requests,advance}=await setup(undefined,{onRequest(path){
  if(path==='/api/status'){
   if(++polls===1)throw new Error('timeout');
   return json({bytes:2048,streaming:true});
  }
 }});
 const playing=element('listen').onclick();await tick();await advance(1500);
 assert.equal(contexts[0].state,'running');
 assert.equal(element('stop').disabled,false);
 await advance(1500);
 assert.equal(element('state').textContent,'正在传音');
 assert.equal(element('traffic').textContent,'2 KB');
 assert.equal(requests.filter(path=>path==='/api/listen').length,1);
 element('stop').onclick();await playing;
});

test('consecutive status failures mark the phone state unknown, recover, and stop on a rejected token',async()=>{
 let reply=json({streaming:true,bytes:1024});
 const {element,contexts,advance}=await setup(undefined,{onRequest:path=>path==='/api/status'?reply:undefined});
 const playing=element('listen').onclick();await tick();await advance(1500);
 reply=json({},503);await advance(3000);
 assert.equal(element('state').textContent,'正在传音');
 await advance(1500);assert.equal(element('state').textContent,'状态未知');
 assert.equal(contexts[0].state,'running');
 reply=json({streaming:false,bytes:1024});await advance(1500);
 assert.equal(element('state').textContent,'等待手机');
 reply=json({},401);await advance(1500);
 assert.equal(contexts[0].state,'closed');assert.equal(element('stop').disabled,true);
 assert.equal(element('listen').disabled,true);assert.match(element('message').textContent,/授权.*失效/);
 await advance(10000);assert.equal(contexts.length,1);await playing;
});

test('audio reconnects after EOF and failed fetches, dropping old half-samples and cancelling retries on stop',async()=>{
 let attempts=0;
 const {element,contexts,packets,resets,advance}=await setup(undefined,{onRequest(path){
  if(path!=='/api/listen')return;
  attempts++;
  if(attempts===1)return stream([new Uint8Array([1,0,255])]);
  if(attempts===2)throw new Error('temporary outage');
  return stream([new Uint8Array([2,0])]);
 }});
 await element('listen').onclick();
 assert.equal(element('stop').disabled,false);
 assert.match(element('status').textContent,/重连/);
 assert.deepEqual(resets,[1]);
 await advance(499);assert.equal(attempts,1);await advance(1);assert.equal(attempts,2);
 await advance(999);assert.equal(attempts,2);await advance(1);assert.equal(attempts,3);
 assert.deepEqual(packets.flatMap(packet=>Array.from(packet)),[1,2]);
 assert.equal(contexts.length,1);
 element('stop').onclick();await advance(15000);
 assert.equal(attempts,3);assert.equal(contexts[0].state,'closed');
});

test('remembered local phones enable one-click listening without opening audio on launch',async()=>{
 const connectionInfo={pairingCode:'246810',port:8790,lanUrls:[],trustedCount:2,discoveryReady:true};
 const {element,contexts,requests,advance}=await setup(undefined,{autoPair:false,codeValue:'',connectionInfo,
  onRequest(path,options){if(path==='/api/pair')assert.deepEqual(JSON.parse(options.body),{code:'246810'});}
 });
 assert.match(element('trusted-count').textContent,/2 台/);
 assert.match(element('discovery-status').textContent,/发现.*就绪/);
 assert.equal(element('listen').disabled,false);
 assert.equal(contexts.length,0);assert.deepEqual(requests,['/api/connection-info']);
 const playing=element('listen').onclick();await tick();
 assert.ok(requests.includes('/api/listen'));
 assert.equal(contexts.length,1);assert.equal(element('stop').disabled,false);
 element('stop').onclick();await playing;
 await advance(10000);assert.equal(contexts.length,1);
});

test('stopping or leaving while a remembered start is pending prevents late playback',async()=>{
 for(const leave of [false,true]){
  let finish;
  const connectionInfo={pairingCode:'246810',trustedCount:1,discoveryReady:true,lanUrls:[]};
  const {element,contexts,requests,advance,hide}=await setup(undefined,{autoPair:false,connectionInfo,
   onRequest(path){if(path==='/api/pair')return new Promise(resolve=>{finish=resolve;});}
  });
  const starting=element('listen').onclick();await tick();
  assert.equal(element('stop').disabled,false);
  if(leave)hide();else element('stop').onclick();
  finish(json({token:'late'}));
  await tick();await advance(10000);
  assert.equal(contexts.length,0);assert.ok(!requests.includes('/api/listen'));
  assert.ok(!requests.includes('/api/status'));
  assert.equal(element('stop').disabled,true);await starting;
 }
});

test('late approval never restarts playback after stop or page close',async()=>{
 for(const wasPlaying of [true,false]){
  let finish;
  const connectionInfo={pairingCode:'246810',trustedCount:1,discoveryReady:true,lanUrls:[],
   pendingRequests:[{requestId:'request-1234567890',address:'192.168.1.9'}]};
  const {element,contexts,requests,advance,hide}=await setup(undefined,{autoPair:wasPlaying,connectionInfo,
   onRequest(path){if(path==='/api/connection-requests/approve')return new Promise(resolve=>{finish=resolve;});}
  });
  if(wasPlaying){void element('listen').onclick();await tick();}
  const approval=element('pair-requests').children[0].children[1].onclick();
  await tick();assert.equal(element('stop').disabled,false);
  if(wasPlaying)element('stop').onclick();else hide();
  finish(json({ok:true}));await approval;await tick();await advance(10000);
  assert.equal(contexts.length,wasPlaying?1:0);
  assert.ok(contexts.every(context=>context.state==='closed'));
  assert.equal(requests.filter(path=>path==='/api/pair').length,wasPlaying?1:0);
 }
});

test('forgetting all phones revokes remembered startup and refreshes both local copies of the code',async()=>{
 const connectionInfo={pairingCode:'246810',trustedCount:2,discoveryReady:false,lanUrls:[]};
 const {element,contexts,requests}=await setup(undefined,{autoPair:false,codeValue:'',connectionInfo,
  onRequest(path,options){
   if(path==='/api/forget-devices'){
    assert.equal(options.method,'POST');
    connectionInfo.pairingCode='135790';connectionInfo.trustedCount=0;
    return json({ok:true});
   }
  }
 });
 assert.match(element('discovery-status').textContent,/不可用/);
 assert.match(element('connection-note').textContent,/地址/);
 assert.equal(element('forget-devices').hidden,false);
 await element('forget-devices').onclick();
 assert.equal(element('forget-devices').hidden,true);
 assert.match(element('trusted-count').textContent,/0 台/);
 assert.equal(element('code').value,'135790');assert.equal(element('pairing-code').textContent,'135790');
 assert.equal(element('listen').disabled,true);
 assert.equal(contexts.length,0);assert.ok(!requests.includes('/api/pair'));
});

test('a stalled guide poll is bounded and cannot restore the old code after forgetting devices',async()=>{
 let calls=0,staleFinish;
 const connectionInfo={pairingCode:'246810',trustedCount:1,discoveryReady:true,lanUrls:[]};
 const {element,advance}=await setup(undefined,{connectionInfo,autoPair:false,codeValue:'',onRequest(path){
  if(path==='/api/connection-info'&&++calls===2)return new Promise(resolve=>{staleFinish=resolve;});
  if(path==='/api/forget-devices'){
   connectionInfo.pairingCode='975310';connectionInfo.trustedCount=0;return json({ok:true});
  }
 }});
 await advance(2500);
 assert.equal(calls,2);
 await element('forget-devices').onclick();
 assert.equal(element('code').value,'975310');
 staleFinish(json({...connectionInfo,pairingCode:'246810',trustedCount:1}));await tick();
 assert.equal(element('code').value,'975310');
 assert.equal(element('forget-devices').hidden,true);
});

test('active audio never displays a waiting prompt and unavailable discovery reveals direct address help',async()=>{
 const connectionInfo={pairingCode:'246810',trustedCount:1,discoveryReady:false,lanUrls:['http://192.168.1.3:8790']};
 const {element,advance}=await setup(undefined,{connectionInfo,
  onRequest:path=>path==='/api/status'?json({streaming:true,bytes:960}):undefined});
 const listening=element('listen').onclick();await tick();await advance(1500);
 assert.equal(element('state').textContent,'正在传音');
 assert.doesNotMatch(element('message').textContent,/等待手机/);
 assert.equal(element('manual-connection').open,true);
 element('stop').onclick();await listening;
});

test('when only the phone drops, flush its queue without reopening the healthy listener',async()=>{
 let state={streaming:true,activeStreamId:'first',bytes:960};
 const {element,advance,resets,requests}=await setup(undefined,{
  onRequest:path=>path==='/api/status'?json(state):undefined
 });
 const playing=element('listen').onclick();await tick();await advance(1500);
 state={streaming:false,activeStreamId:null,bytes:960};await advance(3000);
 assert.deepEqual(resets,[0]);assert.equal(element('state').textContent,'等待手机');
 state={streaming:true,activeStreamId:'next',bytes:1920};await advance(1500);
 assert.equal(element('state').textContent,'正在传音');
 assert.equal(requests.filter(path=>path==='/api/listen').length,1);
 element('stop').onclick();await playing;
});

test('a stalled listener only reopens when the phone keeps sending and no audio reaches the reader',async()=>{
 let bytes=960,progress=false;
 const {element,requests,advance,contexts}=await setup(undefined,{onRequest(path){
  if(path==='/api/status')return json({streaming:true,activeStreamId:'same',bytes:progress?bytes+=960:bytes});
 }});
 const playing=element('listen').onclick();await tick();
 const opens=()=>requests.filter(path=>path==='/api/listen').length;
 await advance(15000);assert.equal(opens(),1);
 progress=true;await advance(5000);
 assert.equal(opens(),2);assert.equal(contexts.length,1);
 element('stop').onclick();await playing;await advance(15000);assert.equal(opens(),2);
});

test('forgetting devices cancels a pending playback retry and needs a new click to listen',async()=>{
 const connectionInfo={pairingCode:'246810',trustedCount:1,discoveryReady:true,lanUrls:[]};
 const {element,contexts,requests,advance}=await setup([],{connectionInfo,onRequest(path){
  if(path==='/api/forget-devices'){
   connectionInfo.pairingCode='135790';connectionInfo.trustedCount=0;return json({ok:true});
  }
 }});
 await element('listen').onclick();
 assert.match(element('status').textContent,/重连/);
 await element('forget-devices').onclick();await advance(15000);
 assert.equal(contexts[0].state,'closed');
 assert.equal(requests.filter(path=>path==='/api/listen').length,1);
 assert.equal(element('listen').disabled,false);
 assert.equal(element('stop').disabled,true);
 assert.match(element('message').textContent,/已停止/);
});
