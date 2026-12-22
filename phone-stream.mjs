import {createConnection,isIPv4} from 'node:net';
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';

const networkHelp='请在手机开启等待连接，让两端连同一 Wi-Fi，或让电脑连手机热点，再填写手机新显示的地址。';

function phoneHost(address){
 if(typeof address!=='string')return;
 // Match before parsing: URL normalization also accepts abbreviated, octal
 // and integer hosts. The phone protocol never resolves names or redirects.
 const host=/^(?:http:\/\/)?([\d.]+)(?::8790)?\/?$/i.exec(address.trim())?.[1];
 if(host&&isIPv4(host)&&/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host))return host;
}

export function createPhonePull({dialPhone=createConnection,localAddresses,maxBacklog,timeouts={}}){
 const {handshake:handshakeMs=5000,approval:approvalMs=45000,idle:idleMs=7000}=timeouts;
 let current;
 function start({address,resumeKey},res,reject){
  const host=phoneHost(address);
  if(!host)return reject(400,'请填写手机显示的局域网 IPv4 地址，端口固定为 8790');
  if(resumeKey!==undefined&&(typeof resumeKey!=='string'||!/^[a-f0-9]{64}$/.test(resumeKey)))return reject(400,'本次共享凭据无效，请重新连接');
  if(localAddresses().includes(host))return reject(422,'这是电脑本机地址，请填写手机显示的 Wi-Fi 或热点地址');
  if(current)return reject(409,'电脑正在连接或监听手机，请先停止原连接',Boolean(resumeKey));
  let socket;
  try{socket=dialPhone({host,port:8790,family:4});}catch{return reject(502,'无法连接手机。'+networkHelp,true);}
  const clientNonce=randomBytes(16).toString('hex');
  let stage='challenge',pending=Buffer.alloc(0),expectedProof,deadline;
  const connection={res,finish};
  current=connection;
  function finish(status=502,message='手机连接中断。'+networkHelp,retryable=true){
   if(current!==connection)return;
   current=undefined;
   clearTimeout(deadline);
   socket.destroy();
   if(res.destroyed)return;
   if(res.headersSent)res.end();
   else reject(status,message,retryable);
  }
  // Absolute handshake deadlines cannot be extended by a trickle of bytes.
  function armDeadline(duration){
   clearTimeout(deadline);
   deadline=setTimeout(()=>{
    if(stage==='approval')finish(504,'手机确认超时，请重试并在手机上点允许',false);
    else finish(504,'连接手机超时。'+networkHelp,true);
   },duration);
   deadline.unref();
  }
  const invalid=()=>finish(422,'手机返回的音频协议不匹配，请更新两端后重试',false);
  function handshake(line){
   switch(line){
    case 'ERROR BUSY':return finish(409,'手机正在向另一台电脑传音，请先断开原连接',Boolean(resumeKey));
    case 'ERROR DENIED':return finish(403,'手机拒绝了连接，请重新发起并在手机上允许',false);
    case 'ERROR EXPIRED':return finish(403,'本次共享已结束，请在手机重新开启等待连接',false);
    case 'ERROR INVALID':return finish(403,'手机未通过连接验证，请重新连接',false);
    case 'ERROR TIMEOUT':return finish(504,'手机确认超时，请重新连接并在手机上点允许',false);
   }
   if(stage==='challenge'){
    if(!/^CHALLENGE [a-f0-9]{32}$/.test(line))return invalid();
    if(resumeKey){
     const serverNonce=line.slice('CHALLENGE '.length);
     const sign=label=>createHmac('sha256',Buffer.from(resumeKey,'hex'))
      .update([label,clientNonce,serverNonce].join(':'),'ascii').digest();
     expectedProof=sign('ready');
     stage='resume';
     armDeadline(handshakeMs);
     socket.write('RESUME '+sign('resume').toString('hex')+'\n');
    }else{
     stage='pair';
     armDeadline(approvalMs);
     socket.write('PAIR\n');
    }
    return;
   }
   if(stage==='pair'&&line==='WAIT'){stage='approval';return;}
   const ready=/^(READY|RESUMED) ([a-f0-9]{64}) 48000 1 s16le$/.exec(line);
   if(stage==='resume'){
    if(ready?.[1]!=='RESUMED'||!timingSafeEqual(expectedProof,Buffer.from(ready[2],'hex')))
     return finish(403,'无法确认手机身份，请检查地址并重新连接',false);
   }else if(stage!=='approval'||ready?.[1]!=='READY')return invalid();
   stage='audio';
   clearTimeout(deadline);
   socket.setTimeout(idleMs,()=>finish());
   res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store',
    'X-Audio-Format':'s16le; rate=48000; channels=1','X-Lan-Resume':resumeKey??ready[2]});
   res.flushHeaders();
  }
  function receive(chunk){
   // Never decode PCM as text. It may start in the very same TCP read as READY.
   while(current===connection&&chunk.length&&stage!=='audio'){
    const lf=chunk.indexOf(10);
    const part=lf<0?chunk:chunk.subarray(0,lf);
    if(pending.length+part.length>200)return invalid();
    pending=Buffer.concat([pending,part]);
    if(lf<0)return;
    handshake(pending.toString('latin1').replace(/\r$/,''));
    pending=Buffer.alloc(0);
    chunk=chunk.subarray(lf+1);
   }
   if(current!==connection||!chunk.length)return;
   if(res.writableLength+chunk.length>maxBacklog){
    res.destroy();
    return finish();
   }
   res.write(chunk);
  }
  socket.setNoDelay(true);
  armDeadline(handshakeMs);
  socket.once('connect',()=>socket.write('LAN_AUDIO_PULL_V1 '+clientNonce+'\n'));
  socket.on('data',receive);
  socket.on('error',()=>finish());
  socket.once('close',()=>finish());
  res.once('close',()=>finish());
 }
 // An approval prompt cannot reserve the audio source. After approval, the
 // dedicated response owns it until the browser or phone disconnects.
 function allowUpload(){
  if(current?.res.headersSent)return false;
  current?.finish(409,'已有手机开始传音，请先停止原音源',false);
  return true;
 }
 return {start,allowUpload};
}
