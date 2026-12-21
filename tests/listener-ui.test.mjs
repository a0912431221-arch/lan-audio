import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function setup(fragments,{connectionInfo=null,codeValue='123456',autoPair=true}={}){
 const elements=new Map();const contexts=[];const packets=[];const configs=[];const requests=[];
 const makeElement=()=>({value:'',hidden:false,disabled:false,children:[],append(...children){this.children.push(...children);},classList:{add(){},remove(){},toggle(){}}});
 const element=id=>{if(!elements.has(id)){const node=makeElement();node.value=id==='volume'?'80':id==='buffer'?'40':id==='code'?codeValue:'';node.disabled=id==='listen'||id==='stop';node.hidden=id==='connection-guide';elements.set(id,node);}return elements.get(id);};
 class AudioContext {constructor(){contexts.push(this);this.state='running';this.audioWorklet={addModule:async()=>{}};this.destination={};}async resume(){}async close(){this.state='closed';}createGain(){return {gain:{value:0},connect(){return this;}};}}
 const realm={document:{getElementById:element,createElement:makeElement},AudioContext,AudioWorkletNode:class{constructor(){this.port={postMessage:buffer=>{if(buffer&&buffer.type==='config')configs.push(buffer);else packets.push(new Int16Array(buffer));}};}connect(){return {connect(){}};}},AbortController,Uint8Array,setInterval(){return 1;},clearInterval(){},window:{addEventListener(){}},fetch:async(path,options)=>{requests.push(path);if(path==='/api/connection-info')return {ok:!!connectionInfo,json:async()=>connectionInfo};if(path==='/api/connection-requests/approve'||path==='/api/connection-requests/reject'){connectionInfo.pendingRequests=[];return {ok:true,json:async()=>({ok:true})};}if(path==='/api/pair')return {ok:true,json:async()=>({token:'test'})};if(path==='/api/listen'){if(fragments){let index=0;return {ok:true,body:{getReader(){return {async read(){return index<fragments.length?{done:false,value:fragments[index++]}:{done:true};}};}}};}return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Object.assign(new Error('stopped'),{name:'AbortError'}))));}throw Error(path);}};
 vm.runInNewContext(await readFile(new URL('../web/app.js',import.meta.url),'utf8'),realm);
 await tick();if(autoPair)await element('pair').onclick();return {element,contexts,packets,configs,requests};
}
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
