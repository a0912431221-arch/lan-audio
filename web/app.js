const $=id=>document.getElementById(id);
let token='',session=null,monitor=null,guideTimer,pairing=null,closed=false;
let lastGuide='',guideRequest=null,decision=null;
let localCode='',trustedCount=0,discoveryReady;
const message=text=>{$('message').textContent=text;};
const addressStorageKey='lan-audio.phone-address';
const headers=()=>({Authorization:`Bearer ${token}`});

function updateControls(){
 const busy=closed||!!pairing||!!decision;
 $('listen').disabled=busy||!!session||!(token||(localCode&&trustedCount));
 $('pair').disabled=busy||!!session;
 $('connect-phone').disabled=$('phone-address').disabled=busy||!!session||!localCode;
 $('phone-connection').classList.toggle('in-use',!!session?.phone);
 $('forget-devices').disabled=busy||!!session?.phone;
 $('stop').disabled=!session&&!(decision?.allow&&!decision.controller.signal.aborted);
}

function showLocalDevices(info){
 const discovery=$('discovery-status');
 const discoveryChanged=discoveryReady!==info.discoveryReady;
 discoveryReady=info.discoveryReady;
 if(discoveryChanged&&discoveryReady===false)$('manual-connection').open=true;
 discovery.textContent=info.discoveryReady===true?'自动发现已就绪':info.discoveryReady===false?'自动发现不可用':'';
 discovery.classList.toggle('ready',info.discoveryReady===true);
 discovery.classList.toggle('unavailable',info.discoveryReady===false);
 const hasCount=Number.isInteger(info.trustedCount)&&info.trustedCount>=0;
 const previousCount=trustedCount;
 trustedCount=hasCount?info.trustedCount:0;
 if(hasCount&&previousCount&&!trustedCount&&session)stop('电脑已忘记全部手机，监听已停止。');
 $('trusted-devices').hidden=!hasCount;
 $('trusted-count').textContent=`已记住 ${trustedCount} 台手机`;
 $('forget-devices').hidden=!trustedCount;
 if(!token&&!session&&!pairing){
  $('status').textContent=trustedCount?'等待监听':'等待连接';
  message(trustedCount?'要接收已配对手机主动发来的声音，请点“开始监听”。':'输入手机 IP 后点“连接手机”，也可在手机上发起连接。');
 }
 if(!lastGuide||discoveryChanged||trustedCount>previousCount){
  $('connection-note').textContent=info.discoveryReady===false
   ?'在手机填入下方电脑地址，再点“自动寻找电脑”，也可用配对码连接。'
   :trustedCount?'已配对手机无需重复申请。重新打开电脑端后，点“开始监听”。':'在手机上点“自动寻找电脑”，收到请求后在这里点“允许并监听”。';
 }
 updateControls();
}

async function localDecision(path,body,allow,onSuccess,errorText){
 if(closed||decision||pairing||session?.phone)return;
 cancelGuideRequest();
 const controller=new AbortController();
 decision={allow,controller};
 const timeout=setTimeout(()=>{
  controller.abort();$('connection-note').textContent='操作超时，请检查电脑服务后重试。';
 },5000);
 updateControls();
 try{
  const response=await fetch(path,{
   method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal
  });
  if(controller.signal.aborted)return;
  if(!response.ok)throw Error();
  onSuccess();
 }catch{if(!controller.signal.aborted)$('connection-note').textContent=errorText;}
 finally{
  clearTimeout(timeout);decision=null;updateControls();
  await showConnectionGuide();
 }
}

async function decideRequest(item,allow,approve,reject){
 approve.disabled=reject.disabled=true;
 await localDecision('/api/connection-requests/'+(allow?'approve':'reject'),{requestId:item.requestId},allow,()=>{
  if(allow){
   if(!session)void startListening(true);
   $('connection-note').textContent='已允许这台手机。请在手机上点“连接”，按系统提示授权。';
  }else $('connection-note').textContent='已忽略这次请求。';
 },'连接请求已失效，请在手机上重新寻找电脑。');
 approve.disabled=reject.disabled=false;
}

$('forget-devices').onclick=()=>localDecision('/api/forget-devices',{},false,()=>{
 trustedCount=0;
 $('forget-devices').hidden=true;
 $('trusted-count').textContent='已记住 0 台手机';
 if(session)stop('电脑已忘记全部手机，监听已停止。');
 $('connection-note').textContent='已忘记全部手机。下次连接时请重新配对。';
},'未能忘记手机，请检查电脑服务后重试。');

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

function cancelGuideRequest(){
 guideRequest?.abort();
 guideRequest=null;
}

async function showConnectionGuide(){
 if(closed||decision||guideRequest||session?.phone)return;
 const attempt=guideRequest=new AbortController();
 const timeout=setTimeout(()=>attempt.abort(),4000);
 const guide=$('connection-guide');
 try{
  const response=await fetch('/api/connection-info',{signal:attempt.signal});
  if(attempt!==guideRequest||attempt.signal.aborted)return;
  if(response.status===401||response.status===403){
   guide.hidden=$('phone-connection').hidden=true;
   if(localCode&&$('code').value===localCode)$('code').value='';
   localCode='';trustedCount=0;lastGuide='';$('manual-pairing').open=true;
   updateControls();return;
  }
  if(!response.ok)throw Error();
  const info=await response.json();
  if(attempt!==guideRequest||attempt.signal.aborted)return;
  const snapshot=JSON.stringify(info);
  if(snapshot===lastGuide){guide.hidden=false;return;}
  if(!lastGuide)$('manual-pairing').open=false;
  if(!$('code').value||$('code').value===localCode)$('code').value=info.pairingCode;
  localCode=info.pairingCode;
  $('phone-connection').hidden=!localCode;
  if(localCode&&!$('phone-address').value&&!lastGuide){
   try{$('phone-address').value=phoneAddress(localStorage.getItem(addressStorageKey)||'');}catch{/* Storage is optional. */}
  }
  $('pairing-code').textContent=localCode;
  showLocalDevices(info);
  lastGuide=snapshot;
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
 }catch{
  if(attempt===guideRequest&&lastGuide){
   $('discovery-status').textContent='正在检查连接';
   $('discovery-status').classList.remove('ready');
   lastGuide='';
  }
 }finally{
  clearTimeout(timeout);
  if(attempt===guideRequest)guideRequest=null;
 }
}
void showConnectionGuide();
guideTimer=setInterval(()=>{void showConnectionGuide();},1000);

function stop(text=session?.phone?'已断开手机连接。':'监听已停止，可再次点击开始监听。'){
 const previous=session;session=null;
 if(decision?.allow)decision.controller.abort();
 pairing?.abort();pairing=null;
 clearTimeout(previous?.retry);
 previous?.controller?.abort();
 if(previous?.context)void previous.context.close().catch(()=>{});
 updateControls();
 if(previous?.phone){
  previous.phone.resumeKey='';
  $('connection-guide').hidden=!localCode;
  $('state').textContent='未连接';
  $('phone-note').textContent='已停止。重新连接时，请在手机上再次允许。';
  $('connect-phone').textContent='连接手机';
 }
 $('visual').classList.remove('active');
 $('status').textContent=previous?.phone?'已断开':token?'已配对':'等待配对';
 message(text);
}

function stopMonitoring(){
 clearInterval(monitor?.timer);
 monitor?.controller?.abort();
 monitor=null;
}

function authorizationExpired(){
 stopMonitoring();
 token='';
 stop('监听授权已失效，请重新连接。');
 $('status').textContent='授权已失效';
 $('state').textContent='未连接';
}

function watchStatus(){
 stopMonitoring();
 const watch={failures:0,controller:null};
 monitor=watch;
 watch.timer=setInterval(async()=>{
  if(watch.controller)return;
  const current=session;
  const controller=watch.controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),3000);
  try{
   const response=await fetch('/api/status',{headers:headers(),signal:controller.signal});
   if(monitor!==watch||current!==session)return;
   if(response.status===401||response.status===403)return authorizationExpired();
   if(!response.ok)throw Error();
   const state=await response.json();
   if(monitor!==watch||current!==session)return;
   watch.failures=0;
   $('traffic').textContent=`${(state.bytes/1024).toFixed(0)} KB`;
   $('state').textContent=state.streaming?'正在传音':'等待手机';
   $('visual').classList.toggle('active',state.streaming&&!!current?.connected);
   if(current?.connected)checkAudioProgress(current,state);
  }catch{
   // A failed status request is independent of the audio connection.
   if(monitor===watch&&current===session&&++watch.failures>=3){
    $('state').textContent='状态未知';$('visual').classList.remove('active');
   }
  }finally{clearTimeout(timeout);watch.controller=null;}
 },1500);
}

function checkAudioProgress(current,state){
 const previous=current.source;
 const sameStream=previous&&state.streaming&&previous.activeStreamId===state.activeStreamId&&state.bytes>=previous.bytes;
 if(previous&&!sameStream)current.player.port.postMessage({type:'reset'});
 // An idle phone is normal. Reopen only if the relay keeps receiving PCM while our reader stalls.
 if(sameStream&&state.bytes>previous.bytes&&!current.received){
  if(++current.missed>=3)current.controller.abort();
 }else current.missed=0;
 current.received=false;
 current.source=state.streaming?state:null;
}

async function pairDevice(code){
 if(closed||pairing||session?.phone)return;
 const attempt=pairing=new AbortController();
 const timeout=setTimeout(()=>attempt.abort(),5000);
 updateControls();
 try{
  const res=await fetch('/api/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code}),signal:attempt.signal});
  const result=await res.json();
  if(pairing!==attempt)return;
  if(!res.ok||!result.token)throw Error(result.error||'配对失败，请重试。');
  token=result.token;$('status').textContent='已配对';
  message('配对成功。点击开始监听，再在安卓手机上开始传音。');
  watchStatus();
 }catch(e){
  if(pairing===attempt){
   const text=attempt.signal.aborted?'配对超时，请重试。':e.message;
   if(session)stop(text);else message(text);
  }
 }finally{
  clearTimeout(timeout);
  if(pairing===attempt){pairing=null;updateControls();}
 }
}
$('pair').onclick=()=>pairDevice($('code').value);

function phoneAddress(input){
 const match=/^(?:http:\/\/)?((?:\d{1,3}\.){3}\d{1,3})(?::8790)?\/?$/i.exec(input.trim());
 return match&&match[1].split('.').every(part=>Number(part)<=255&&String(Number(part))===part)?match[1]:'';
}

function connectPhone(){
 if(!localCode||closed||session||pairing||decision)return;
 const address=phoneAddress($('phone-address').value);
 if(!address){
  $('phone-note').classList.add('error');
  $('phone-note').textContent='请填写手机显示的 Wi-Fi IP，例如 192.168.1.42。';
  return;
 }
 $('phone-address').value=address;
 $('connect-phone').textContent='连接手机';
 $('phone-note').classList.remove('error');
 stopMonitoring();
 cancelGuideRequest();
 $('connection-guide').hidden=true;
 $('traffic').textContent='0 KB';
 $('state').textContent='待允许';
 $('phone-note').textContent='请在手机上点“允许”，随后电脑会自动播放。';
 message('正在连接手机 '+address+'。点“停止”可取消。');
 return startListening(false,{address,bytes:0,resumeKey:''});
}
$('connect-phone').onclick=connectPhone;
$('phone-address').onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing)void connectPhone();};

function phoneFailure(text,network=false){
 stop(text);
 $('status').textContent='连接已结束';
 $('phone-note').classList.add('error');
 $('phone-note').textContent=text+(network?' 请检查两端是否在同一网段，以及 VPN 是否阻止了局域网访问。':'');
 $('connect-phone').textContent='重试连接';
}

async function startListening(approved=false,phone=null){
 if(closed||session||pairing||(!phone&&!(token||(localCode&&(trustedCount||approved)))))return;
 const current={delay:500,connected:false,phone};session=current;
 updateControls();$('status').textContent=phone?'等待手机允许':'正在开启监听';
 try{
  if(!phone&&!token)await pairDevice(localCode);
  if(current!==session||(!phone&&!token))return;
  if(!phone&&!monitor)watchStatus();
  current.context=new AudioContext({sampleRate:48000,latencyHint:'interactive'});
  await current.context.resume();if(session!==current)return;
  await current.context.audioWorklet.addModule('/player.js');if(session!==current)return;
  const player=new AudioWorkletNode(current.context,'pcm-player',{outputChannelCount:[1]});
  current.player=player;
  configureBuffer();
  current.gain=current.context.createGain();current.gain.gain.value=$('volume').value/100;player.connect(current.gain).connect(current.context.destination);
  await receiveAudio(current);
 }catch(e){
  if(session!==current)return;
  if(phone)phoneFailure('无法开启播放，请检查电脑音频输出设备后重试。');
  else stop(e.message);
 }
}

async function receiveAudio(current){
 if(session!==current)return;
 const {phone}=current;
 const controller=current.controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),phone?(phone.resumeKey?12000:55000):5000);
 try{
  const res=phone?await fetch('/api/phone-stream',{
   method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},signal:controller.signal,
   body:JSON.stringify({address:phone.address,resumeKey:phone.resumeKey||undefined})
  }):await fetch('/api/listen',{headers:headers(),signal:controller.signal});
  if(phone&&res.status!==200){
   const result=await res.json().catch(()=>({}));
   if(session!==current)return;
   const temporary=result.retryable===true&&res.status!==401&&res.status!==403;
   if(!temporary||!phone.resumeKey)return phoneFailure(result.error||'手机连接失败。',temporary);
   throw Error('手机暂时离线');
  }
  clearTimeout(timeout);
  if(session!==current){await res.body?.cancel();return;}
  if(!phone&&(res.status===401||res.status===403))return authorizationExpired();
  if(!res.ok)throw Error('监听连接失败');
  current.connected=true;current.received=false;current.missed=0;
  if(phone){
   const key=res.headers?.get('X-Lan-Resume')||'';
   const format=res.headers?.get('X-Audio-Format')||'';
   if(!/^[0-9a-f]{64}$/.test(key)||(phone.resumeKey&&phone.resumeKey!==key))
    return phoneFailure('手机共享授权无效，请重新开始一次共享。');
   if(!/^s16le;\s*rate=48000;\s*channels=1$/.test(format)||!res.body)
    return phoneFailure('不支持手机返回的音频格式，请检查两端版本。');
   phone.resumeKey=key;
   try{localStorage.setItem(addressStorageKey,phone.address);}catch{/* Playing does not require storage. */}
   $('state').textContent='已连接';
   $('phone-note').textContent='已连接 '+phone.address+'，只接收声音。';
   $('status').textContent='监听已开启';message('手机已允许，正在等待音频。');
  }else{
   $('status').textContent='监听已开启';message('监听已开启。建议戴上耳机，避免麦克风产生回声。');
  }
  const reader=res.body.getReader();let tail=new Uint8Array();
  while(session===current){
   const {done,value}=await reader.read();if(done||session!==current)break;
   const joined=new Uint8Array(tail.length+value.length);joined.set(tail);joined.set(value,tail.length);
   const length=joined.length-joined.length%2;const packet=joined.slice(0,length).buffer;tail=joined.slice(length);
   if(length){
    if(phone){
     if(!current.received){
      $('state').textContent='正在传音';$('visual').classList.add('active');
      message('正在播放手机声音。点“停止”可断开连接。');
     }
     phone.bytes+=length;
     $('traffic').textContent=(phone.bytes/1024).toFixed(0)+' KB';
    }
    current.received=true;current.delay=500;current.player.port.postMessage(packet,[packet]);
   }
  }
 }catch{
  if(session!==current)return;
  if(phone&&!phone.resumeKey)return phoneFailure(controller.signal.aborted?'等待手机允许超时。':'无法连接手机。',true);
 }
 finally{clearTimeout(timeout);controller.abort();}
 if(session!==current)return;
 if(current.connected)current.player.port.postMessage({type:'reset'});
 current.connected=false;current.source=null;
 $('visual').classList.remove('active');$('status').textContent='正在重连';
 if(phone){
  $('state').textContent='已断开';
  $('phone-note').textContent='网络中断，正在用本次授权自动重连。请保持手机共享开启。';
 }
 message('监听连接中断，正在自动重试。点击“停止”可取消重连。');
 current.retry=setTimeout(()=>void receiveAudio(current),current.delay);
 current.delay=Math.min(5000,current.delay*2);
}
$('listen').onclick=()=>startListening();
function configureBuffer(){
 session?.player?.port.postMessage({type:'config',bufferMs:Number($('buffer').value)||40});
}
$('buffer').onchange=configureBuffer;
$('stop').onclick=()=>stop();
$('volume').oninput=()=>{$('vol').textContent=`${$('volume').value}%`;if(session?.gain)session.gain.gain.value=$('volume').value/100;};
window.addEventListener('pagehide',()=>{
 closed=true;cancelGuideRequest();decision?.controller.abort();stopMonitoring();clearInterval(guideTimer);stop();
});
