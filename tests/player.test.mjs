import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

async function processor(rate=48000){
 let Player;
 const realm={sampleRate:rate,Float32Array,Int16Array,AudioWorkletProcessor:class{constructor(){this.port={};}},registerProcessor(name,value){Player=value;}};
 vm.runInNewContext(await readFile(new URL('../web/player.js',import.meta.url),'utf8'),realm);
 return new Player();
}
test('playback discards stale backlog instead of playing a second behind live audio',async()=>{
 const player=await processor();const pcm=new Int16Array(48000);pcm.fill(1000,0,24000);pcm.fill(16000,24000);
 player.port.onmessage({data:pcm.buffer});const out=new Float32Array(128);player.process([],[[out]]);
 assert.equal(out[0],16000/32768);
});
test('44.1kHz output resamples 48kHz input, underruns to silence and recovers',async()=>{
 const player=await processor(44100);const pcm=new Int16Array(4800).fill(8192);player.port.onmessage({data:pcm.buffer});
 let heard=0;for(let k=0;k<40;k++){const out=new Float32Array(128);player.process([],[[out]]);heard+=out.filter(v=>v===.25).length;}
 assert.ok(Math.abs(heard-4410)<=2,`Expected ~4410 audible output samples, got ${heard}`);
 const quiet=new Float32Array(128);player.process([],[[quiet]]);assert.ok(quiet.every(v=>v===0));
 player.port.onmessage({data:new Int16Array(1920).fill(-8192).buffer});const resumed=new Float32Array(128);player.process([],[[resumed]]);assert.ok(resumed.every(v=>v===-.25));
});
