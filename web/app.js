const $=id=>document.getElementById(id);
let token='',session=null,timer,guideTimer,pairing=false;
let lastGuide='',guideRequest=0,decisionPending=false;
const message=text=>{$('message').textContent=text;};
const headers=()=>({Authorization:`Bearer ${token}`});

async function decideRequest(item,allow,approve,reject){
 if(decisionPending||pairing)return;
 decisionPending=true;approve.disabled=reject.disabled=true;
 try{
  const response=await fetch('/api/connection-requests/'+(allow?'approve':'reject'),{
   method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:item.requestId})
  });
  if(!response.ok)throw Error('连接请求已失效，请在手机上重新寻找电脑。');
  if(allow){
   if(!token)await pairDevice($('pairing-code').textContent);
   if(token&&!session)void startListening();
   $('connection-note').textContent='已允许这台手机。请在手机上点“连接”，按系统提示授权。';
  }else $('connection-note').textContent='已忽略这次请求。';
 }catch(error){$('connection-note').textContent=error.message;}
 finally{
  decisionPending=false;approve.disabled=reject.disabled=false;
  await showConnectionGuide();
 }
}

function renderPairRequests(items){
 const box=$('quick-pairing'),list=$('pair-requests');list.textContent='';
 if(!items.length){box.hidden=true;return;}
 box.hidden=false;
 for(const item of items){
  const row=document.createElement('div');row.className='pair-request';
  const text=document.createElement('span');text.textContent=`手机 ${item.address} 请求一键连接`;
  const approve=document.createElement('button');approve.type='button';approve.textContent='允许并监听';
  const reject=document.createElement('button');reject.type='button';reject.className='secondary';reject.textContent='忽略';
  approve.onclick=()=>decideRequest(item,true,approve,reject);
  reject.onclick=()=>decideRequest(item,false,approve,reject);
  row.append(text,approve,reject);list.append(row);
 }
}

async function showConnectionGuide(){
 if(decisionPending)return;
 const attempt=++guideRequest;
 const guide=$('connection-guide');
 try{
  const response=await fetch('/api/connection-info');
  if(attempt!==guideRequest||decisionPending)return;
  if(!response.ok){guide.hidden=true;return;}
  const info=await response.json();
  if(attempt!==guideRequest||decisionPending)return;
  const snapshot=JSON.stringify(info);
  if(snapshot===lastGuide){guide.hidden=false;return;}
  if(!lastGuide)$('manual-pairing').open=false;
  lastGuide=snapshot;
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
  renderPairRequests(info.pendingRequests||[]);
  guide.hidden=false;
 }catch{if(attempt===guideRequest)guide.hidden=true;}
}
void showConnectionGuide();
guideTimer=setInterval(()=>{void showConnectionGuide();},1000);

function stop(text='监听已停止，可再次点击开始监听。'){
 const previous=session;session=null;
 previous?.controller.abort();
 if(previous?.context)void previous.context.close().catch(()=>{});
 $('listen').disabled=!token;$('stop').disabled=true;
 $('visual').classList.remove('active');$('status').textContent=token?'已配对':'等待配对';
 message(text);
}

async function pairDevice(code){
 if(pairing)return;pairing=true;$('pair').disabled=true;
 try{
  const res=await fetch('/api/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});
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
}
$('pair').onclick=()=>pairDevice($('code').value);

async function startListening(){
 if(!token||session)return;
 const current={controller:new AbortController(),context:null,gain:null};session=current;
 $('listen').disabled=true;$('stop').disabled=false;$('status').textContent='正在开启监听';
 try{
  current.context=new AudioContext({sampleRate:48000,latencyHint:'interactive'});
  await current.context.resume();if(session!==current)return;
  await current.context.audioWorklet.addModule('/player.js');if(session!==current)return;
  const player=new AudioWorkletNode(current.context,'pcm-player',{outputChannelCount:[1]});
  current.player=player;
  configureBuffer();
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
}
$('listen').onclick=startListening;
function configureBuffer(){
 session?.player?.port.postMessage({type:'config',bufferMs:Number($('buffer').value)||40});
}
$('buffer').onchange=configureBuffer;
$('stop').onclick=()=>stop();
$('volume').oninput=()=>{$('vol').textContent=`${$('volume').value}%`;if(session?.gain)session.gain.gain.value=$('volume').value/100;};
window.addEventListener('pagehide',()=>{clearInterval(timer);clearInterval(guideTimer);stop();});
