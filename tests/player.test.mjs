import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

async function processor(rate=48000,bufferMs){
 let Player;
 const realm={sampleRate:rate,Float32Array,Int16Array,AudioWorkletProcessor:class{constructor(){this.port={};}},registerProcessor(name,value){Player=value;}};
 vm.runInNewContext(await readFile(new URL('../web/player.js',import.meta.url),'utf8'),realm);
 const player=new Player();
 if(bufferMs!==undefined) player.port.onmessage({data:{type:'config',bufferMs}});
 return player;
}
test('playback discards stale backlog instead of playing a second behind live audio',async()=>{
 const player=await processor();const pcm=new Int16Array(48000);pcm.fill(1000,0,24000);pcm.fill(16000,24000);
 player.port.onmessage({data:pcm.buffer});const out=new Float32Array(128);player.process([],[[out]]);
 assert.equal(out[0],16000/32768);
});
test('default playback queue is the low-latency 40ms profile',async()=>{
 const player=await processor();assert.equal(player.buffer.length,1920);assert.equal(player.readyThreshold,480);
});
test('44.1kHz output resamples 48kHz input, underruns to silence and recovers',async()=>{
 const player=await processor(44100,200);const pcm=new Int16Array(4800).fill(8192);player.port.onmessage({data:pcm.buffer});
 let heard=0;for(let k=0;k<40;k++){const out=new Float32Array(128);player.process([],[[out]]);heard+=out.filter(v=>v===.25).length;}
 assert.ok(Math.abs(heard-4410)<=2,`Expected ~4410 audible output samples, got ${heard}`);
 const quiet=new Float32Array(128);player.process([],[[quiet]]);assert.ok(quiet.every(v=>v===0));
 player.port.onmessage({data:new Int16Array(1920).fill(-8192).buffer});const resumed=new Float32Array(128);player.process([],[[resumed]]);assert.ok(resumed.every(v=>v===-.25));
});
test('custom playback buffer changes the worklet queue without changing sample conversion',async()=>{
 const player=await processor(48000,200);
 assert.equal(player.buffer.length,9600);
 const pcm=new Int16Array(9600).fill(8192);
 player.port.onmessage({data:pcm.buffer});
 const out=new Float32Array(128);player.process([],[[out]]);
 assert.ok(out.some(v=>v===.25));
});
test('a stable profile waits for more than one 10 ms frame and keeps queued audio when switched',async()=>{
 const player=await processor(48000,200);
 const frame=new Int16Array(480).fill(8192);
 player.port.onmessage({data:frame.buffer});
 const out=new Float32Array(128);player.process([],[[out]]);
 assert.ok(out.every(v=>v===0));
 player.port.onmessage({data:{type:'config',bufferMs:40}});
 player.process([],[[out]]);
 assert.ok(out.every(v=>v===.25));
});
test('an interrupted stream discards queued sound and prebuffers fresh samples with the selected profile',async()=>{
 const player=await processor(48000,100);
 const render=()=>{const out=new Float32Array(128);player.process([],[[out]]);return out;};
 const send=(frames,sample)=>player.port.onmessage({data:new Int16Array(frames).fill(sample).buffer});
 send(1920,8192);
 assert.ok(render().every(value=>value===.25));
 player.port.onmessage({data:{type:'reset'}});
 assert.ok(render().every(value=>value===0));
 send(480,-8192);
 assert.ok(render().every(value=>value===0));
 send(480,-8192);
 assert.ok(render().every(value=>value===-.25));
});
