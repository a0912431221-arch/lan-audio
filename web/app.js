const $=id=>document.getElementById(id);
let token='',session=null,timer,pairing=false;
const message=text=>{$('message').textContent=text;};
const headers=()=>({Authorization:`Bearer ${token}`});

async function showConnectionGuide(){
 const guide=$('connection-guide');
 try{
  const response=await fetch('/api/connection-info');if(!response.ok){guide.hidden=true;return;}
  const info=await response.json();
  $('pairing-code').textContent=info.pairingCode;
  if(!$('code').value)$('code').value=info.pairingCode;
  const addresses=$('lan-addresses');addresses.textContent='';
  for(const address of info.lanUrls){
   const row=document.createElement('div');row.className='connection-address';
   const text=document.createElement('code');text.textContent=address;
   const copy=document.createElement('button');copy.type='button';copy.className='secondary';copy.textContent='复制';
   copy.onclick=async()=>{try{await navigator.clipboard.writeText(address);copy.textContent='已复制';}catch{$('connection-note').textContent='无法自动复制，请选中上方地址手动复制。';}};
   row.append(text,copy);addresses.append(row);
  }
  if(!info.lanUrls.length)addresses.textContent='未发现局域网地址，请检查电脑的 Wi-Fi 或网线连接。';
  guide.hidden=false;
 }catch{guide.hidden=true;}
}
void showConnectionGuide();

function stop(text='监听已停止，可再次点击开始监听。'){
 const previous=session;session=null;
 previous?.controller.abort();
 if(previous?.context)void previous.context.close().catch(()=>{});
 $('listen').disabled=!token;$('stop').disabled=true;
 $('visual').classList.remove('active');$('status').textContent=token?'已配对':'等待配对';
 message(text);
}

$('pair').onclick=async()=>{
 if(pairing)return;pairing=true;$('pair').disabled=true;
 try{
  const res=await fetch('/api/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:$('code').value})});
  const result=await res.json();if(!res.ok)throw Error(result.error);
  stop();token=result.token;$('listen').disabled=false;$('status').textContent='已配对';
  message('配对成功。点击开始监听，再在安卓手机上开始传音。');
  clearInterval(timer);timer=setInterval(async()=>{
   try{
    const r=await fetch('/api/status',{headers:headers()});if(!r.ok)throw Error();const s=await r.json();
    $('traffic').textContent=`${(s.bytes/1024).toFixed(0)} KB`;$('state').textContent=s.streaming?'正在传音':'等待手机';
    $('visual').classList.toggle('active',s.streaming&&!!session);
   }catch{
    stop('电脑服务已断开，请检查启动窗口并重新配对。');token='';$('listen').disabled=true;$('status').textContent='连接已断开';$('state').textContent='未连接';clearInterval(timer);
   }
  },1500);
 }catch(e){message(e.message);}finally{pairing=false;$('pair').disabled=false;}
};

$('listen').onclick=async()=>{
 if(!token||session)return;
 const current={controller:new AbortController(),context:null,gain:null};session=current;
 $('listen').disabled=true;$('stop').disabled=false;$('status').textContent='正在开启监听';
 try{
  current.context=new AudioContext({sampleRate:48000,latencyHint:'interactive'});
  await current.context.resume();if(session!==current)return;
  await current.context.audioWorklet.addModule('/player.js');if(session!==current)return;
  const player=new AudioWorkletNode(current.context,'pcm-player',{outputChannelCount:[1]});
  current.gain=current.context.createGain();current.gain.gain.value=$('volume').value/100;player.connect(current.gain).connect(current.context.destination);
  const res=await fetch('/api/listen',{headers:headers(),signal:current.controller.signal});
  if(!res.ok)throw Error('监听连接失败');if(session!==current){await res.body.cancel();return;}
  $('status').textContent='监听已开启';message('正在等待音频。建议佩戴耳机，避免麦克风产生回声。');
  const reader=res.body.getReader();let tail=new Uint8Array();
  while(session===current){
   const {done,value}=await reader.read();if(done||session!==current)break;
   const joined=new Uint8Array(tail.length+value.length);joined.set(tail);joined.set(value,tail.length);
   const length=joined.length-joined.length%2;const packet=joined.slice(0,length).buffer;tail=joined.slice(length);
   if(length)player.port.postMessage(packet,[packet]);
  }
  if(session===current)stop('监听连接已结束，请重新开始。');
 }catch(e){if(session===current)stop(e.name==='AbortError'?'监听已停止。':e.message);}
};
$('stop').onclick=()=>stop();
$('volume').oninput=()=>{$('vol').textContent=`${$('volume').value}%`;if(session?.gain)session.gain.gain.value=$('volume').value/100;};
window.addEventListener('pagehide',()=>{clearInterval(timer);stop();});
