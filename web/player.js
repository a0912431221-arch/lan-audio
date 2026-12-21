const sourceRate=48000;
class PCMPlayer extends AudioWorkletProcessor {
 constructor(){
  super();
  this.reset();
  this.configure(40);
  this.port.onmessage=({data})=>{
   if(data?.type==='reset'){this.reset();return;}
   if(data?.type==='config'){
    const duration=Number(data.bufferMs);
    if(Number.isFinite(duration))this.configure(duration);
    return;
   }
   const samples=new Int16Array(data);
   for(const sample of samples){
    if(this.count===this.buffer.length){
     this.read=(this.read+1)%this.buffer.length;
     this.count--;
    }
    this.buffer[this.write]=sample/32768;
    this.write=(this.write+1)%this.buffer.length;
    this.count++;
   }
   if(this.count>=this.readyThreshold)this.ready=true;
  };
 }
 reset(){
  this.count=0;this.read=0;this.write=0;this.position=0;this.ready=false;
 }
 configure(ms){
  // The queue holds incoming 48 kHz samples, regardless of the output device rate.
  ms=Math.min(500,Math.max(20,ms));
  const length=Math.round(sourceRate*ms/1000);
  if(this.buffer?.length===length)return;
  const next=new Float32Array(length);
  const keep=Math.min(this.count,length);
  for(let i=0;i<keep;i++)next[i]=this.buffer[(this.read+this.count-keep+i)%this.buffer.length];
  this.buffer=next;this.count=keep;this.read=0;this.write=keep%length;
  // Short startup, with additional jitter tolerance in the 100/200 ms profiles.
  this.readyThreshold=Math.round(sourceRate*Math.max(10,ms/5)/1000);
  this.ready=keep>=this.readyThreshold;
 }
 process(inputs,outputs){
  const out=outputs[0][0];
  for(let i=0;i<out.length;i++){
   if(!this.ready||!this.count){
    out.fill(0,i);this.ready=false;this.position=0;break;
   }
   const first=this.buffer[this.read];
   const next=this.count>1?this.buffer[(this.read+1)%this.buffer.length]:first;
   out[i]=first+(next-first)*this.position;
   this.position+=sourceRate/sampleRate;
   while(this.position>=1&&this.count){
    this.position--;this.read=(this.read+1)%this.buffer.length;this.count--;
   }
  }
  return true;
 }
}
registerProcessor('pcm-player',PCMPlayer);
