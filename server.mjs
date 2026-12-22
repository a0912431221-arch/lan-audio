import http from 'node:http';
import dgram from 'node:dgram';
import {createHmac,randomBytes,randomInt,timingSafeEqual} from 'node:crypto';
import {mkdir,readFile,rename,rm,stat,writeFile} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {execFile} from 'node:child_process';
import {homedir,networkInterfaces} from 'node:os';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {createPhonePull} from './phone-stream.mjs';

const randomHex=size=>randomBytes(size).toString('hex');
const equal=(a,b)=>typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
const peerOf=req=>req.socket.remoteAddress?.replace(/^::ffff:/i,'');
const isNonce=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
const sameSender=(a,b)=>a===b||Boolean(a.deviceId&&a.deviceId===b.deviceId);

async function readPayload(req,res,reject){
 let body='';
 try{
  for await(const chunk of req){
   body+=chunk;
   if(body.length>1024){if(reject)reject(413,'请求过长');else json(res,413,{});return;}
  }
  const value=JSON.parse(body);
  if(value&&typeof value==='object'&&!Array.isArray(value))return value;
 }catch{if(req.destroyed&&!req.complete)return;}
 if(reject)reject(400,'请发送有效的 JSON 对象');else json(res,400,{error:'无效请求'});
}

// The standalone Windows CLI uses the current user's DPAPI. Only a fixed
// command is passed on the command line. Data travels over anonymous pipes.
function windowsProtect(data,encrypt){
 const powershell=resolve(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const script=`$ErrorActionPreference='Stop'
 Add-Type -AssemblyName System.Security
 $buffer=New-Object System.IO.MemoryStream
 [Console]::OpenStandardInput().CopyTo($buffer)
 $result=[Security.Cryptography.ProtectedData]::${encrypt?'Protect':'Unprotect'}($buffer.ToArray(),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 [Console]::OpenStandardOutput().Write($result,0,$result.Length)`;
 return new Promise((accept,reject)=>{
  const child=execFile(powershell,['-NoLogo','-NonInteractive','-NoProfile','-Command',script],
   {windowsHide:true,timeout:8000,encoding:'buffer',maxBuffer:65536},(error,output)=>{
    if(error||!output.length)reject(Error('设备存储不可用'));
    else accept(output);
   });
  child.stdin.on('error',reject);
  child.stdin.end(data);
 });
}

export async function openDeviceStore(directory,safeStorage){
 const file=resolve(directory,'trusted-devices.dat');
 const transform=async(data,encrypt)=>{
  if(safeStorage){
   if(!safeStorage.isEncryptionAvailable())throw Error('设备存储不可用');
   return encrypt?safeStorage.encryptString(data.toString('utf8')):Buffer.from(safeStorage.decryptString(data));
  }
  return process.platform==='win32'?windowsProtect(data,encrypt):data;
 };
 let entries=[],readable=true;
 try{
  if((await stat(file)).size>65536)throw Error('设备存储异常');
  const decoded=await transform(await readFile(file),false);
  const data=JSON.parse(decoded.toString('utf8'));
  if(!Array.isArray(data)||data.length>64||!data.every(row=>Array.isArray(row)&&row.length===2&&isNonce(row[0])&&typeof row[1]==='string'&&/^[a-f0-9]{64}$/.test(row[1])))throw Error('设备存储异常');
  entries=data;
 }catch(error){readable=error.code==='ENOENT';}
 return {
  entries,
  async save(rows){
   // Never replace an unreadable or temporarily locked file with a new list.
   if(!readable)throw Error('设备存储不可读');
   const bytes=await transform(Buffer.from(JSON.stringify(rows)),true);
   await mkdir(directory,{recursive:true,mode:0o700});
   const temp=file+'.'+randomHex(8)+'.tmp';
   try{
    await writeFile(temp,bytes,{flag:'wx',mode:0o600,flush:true});
    await rename(temp,file);
   }finally{await rm(temp,{force:true}).catch(()=>{});}
  },
  async clear(){await rm(file,{force:true});readable=true;}
 };
}

function createTrustRegistry(now,store){
 const devices=new Map(store?.entries),challenges=new Map();
 const revoked=new Map();
 let generation=0,writes=Promise.resolve();
 const enqueue=operation=>{
  const result=writes.then(operation);
  writes=result.catch(()=>{});
  return result;
 };
 const sign=(secret,...parts)=>createHmac('sha256',Buffer.from(secret,'hex')).update(parts.join(':')).digest('hex');
 return {
  get count(){return devices.size;},
  forget(){
   const previous=[...devices];
   generation++;
   challenges.clear();
   return enqueue(async()=>{
    // Persistence is the source of truth. Do not clear memory or report
    // success until the durable record has been removed.
    await store?.clear();
    const expires=now()+10*60*1000;
    for(const [deviceId,secret] of previous)revoked.set(deviceId,{proof:sign(secret,'revoked',deviceId),expires});
    devices.clear();challenges.clear();
   });
  },
  revocation(deviceId){
   const item=revoked.get(deviceId);
   if(!item||item.expires<=now()){if(item)revoked.delete(deviceId);return null;}
   return item.proof;
  },
  remember(){
   const epoch=generation;
   return enqueue(async()=>{
    if(epoch!==generation)return null;
    if(devices.size>=64)return {};
    const deviceId=randomHex(16),deviceSecret=randomHex(32);
    try{await store?.save([...devices,[deviceId,deviceSecret]]);}
    catch{return epoch===generation?{}:null;}
    if(epoch!==generation)return null;
    devices.set(deviceId,deviceSecret);
    return {deviceId,deviceSecret};
   });
  },
  reconnect(payload,peer,issue){
   const {deviceId,clientNonce,serverNonce,proof}=payload;
   const secret=devices.get(deviceId);
   if(!secret||!isNonce(clientNonce))return;
   for(const [key,item] of challenges)if(item.expires<=now())challenges.delete(key);
   if(!('serverNonce' in payload)&&!('proof' in payload)){
    if(challenges.size>=128)return;
    const nonce=randomHex(16);
    challenges.set(nonce,{deviceId,clientNonce,peer,expires:now()+15000});
    return {serverNonce:nonce,proof:sign(secret,'server',deviceId,clientNonce,nonce)};
   }
   if(!isNonce(serverNonce))return;
   const pending=challenges.get(serverNonce);
   if(!pending||pending.peer!==peer||pending.deviceId!==deviceId||pending.clientNonce!==clientNonce)return;
   challenges.delete(serverNonce);
   if(!equal(proof,sign(secret,'phone',deviceId,clientNonce,serverNonce)))return;
   const result=issue({deviceId});
   return {...result,proof:sign(secret,'token',deviceId,clientNonce,serverNonce,result.token)};
  }
 };
}

function ipv4Addresses(includeLoopback=false,interfaces=networkInterfaces){
 try{
  const priorities=new Map();
  const rank=ip=>ip.startsWith('192.168.')?0:/^(10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)?1:/^(198\.1[89]\.|169\.254\.)/.test(ip)?3:2;
  for(const [name,entries] of Object.entries(interfaces())){
   // Prefer physical adapters in the guide, but keep virtual networks available
   // for discovery and reject their own addresses as phone destinations too.
   const virtual=/^(?:u?tun|tap|wg)\d*\b|vEthernet|VirtualBox|VMware|Hyper-V|VPN|Tailscale|ZeroTier|Docker|WSL/i.test(name);
   for(const item of entries??[]){
    if(item?.family!=='IPv4'||(!includeLoopback&&item.internal))continue;
    const ip=item.address,priority=rank(ip)+(virtual?4:0);
    priorities.set(ip,Math.min(priority,priorities.get(ip)??Infinity));
   }
  }
  return [...priorities.keys()].sort((a,b)=>priorities.get(a)-priorities.get(b)||a.localeCompare(b));
 }catch{return [];}
}

// Broadcast and HTTP remain available when one adapter cannot join the group.
// Refresh memberships on Wi-Fi changes and retry a failed bind independently.
function attachDiscovery(server,port,registerRequest){
 const group='239.255.87.89';
 const memberships=new Set();
 let current,ready=false,timer;
 const stop=socket=>{
  if(!socket||socket!==current)return;
  current=undefined;ready=false;memberships.clear();
  try{socket.close();}catch{}
 };
 const joinInterfaces=()=>{
  const addresses=new Set(ipv4Addresses(true));
  for(const ip of memberships)if(!addresses.has(ip)){
   try{current.dropMembership(group,ip);}catch{}
   memberships.delete(ip);
  }
  for(const ip of addresses)if(!memberships.has(ip)){
   try{current.addMembership(group,ip);memberships.add(ip);}catch{}
  }
 };
 const refresh=()=>{
  if(!server.listening)return;
  if(current){if(ready)joinInterfaces();return;}
  let socket;
  try{
   socket=dgram.createSocket('udp4');current=socket;
   socket.on('error',()=>stop(socket));
   socket.on('message',(message,remote)=>{
    if(message.length>96||current!==socket)return;
    const parts=message.toString('utf8').split(':');
    if(parts[0]!=='LAN_AUDIO_DISCOVER_V1'||parts.length>2)return;
    const address=server.address();if(!address||typeof address==='string')return;
    const requestId=parts[1];
    const suffix=requestId&&registerRequest(requestId,remote.address)===200?':'+requestId:'';
    try{socket.send(`LAN_AUDIO_HERE_V1:${address.port}${suffix}`,remote.port,remote.address,()=>{});}catch{}
   });
   socket.bind(port,'0.0.0.0',()=>{
    if(current!==socket||!server.listening){stop(socket);return;}
    socket.unref();ready=true;joinInterfaces();
    server.emit('discovery-listening',socket.address().port);
   });
  }catch{stop(socket);}
 };
 if(port!==null){
  server.on('listening',()=>{refresh();timer=setInterval(refresh,5000);timer.unref();});
  server.on('close',()=>{clearInterval(timer);stop(current);});
 }
 return ()=>ready;
}

export function createRelay({code=String(randomInt(100000,1000000)),discovery=false,discoveryPort=discovery?8789:null,
 now=Date.now,deviceStore,dialPhone,interfaces=networkInterfaces,phoneTimeouts}={}) {
  const sessions=new Map(),latestByDevice=new Map();
 const trust=createTrustRegistry(now,deviceStore);
 const issue=session=>{
  const token=randomHex(24);
  sessions.set(token,session);
   if(session.deviceId)latestByDevice.set(session.deviceId,token);
  return {token,sampleRate:48000,channels:1,format:'s16le'};
 };
 const maxListenerBacklogBytes=48000;
 const maxPairRequests=64;
 const listeners=new Set(); let source=null,activeStreamId=null,bytes=0,started=0;
 const phonePull=createPhonePull({dialPhone,localAddresses:()=>ipv4Addresses(true,interfaces),
  timeouts:phoneTimeouts,maxBacklog:maxListenerBacklogBytes});
 const attempts=new Map(),pendingPairRequests=new Map();
 const requestIdPattern=/^[A-Za-z0-9_-]{16,64}$/;
 const isLocalOperator=(req)=>{
  const peer=req.socket.remoteAddress,port=server.address()?.port;
  const localPeer=peer==='127.0.0.1'||peer==='::1'||peer==='::ffff:127.0.0.1';
  const localHosts=['localhost','127.0.0.1','[::1]'].map(host=>port?host+':'+port:host);
  const localHost=typeof req.headers.host==='string'&&localHosts.includes(req.headers.host.toLowerCase());
  const fetchSite=req.headers['sec-fetch-site'];
  return localPeer&&localHost&&(!fetchSite||fetchSite==='same-origin'||fetchSite==='none');
 };
 const prunePairRequests=()=>{const expiry=now()-60000;for(const [id,item] of pendingPairRequests)if(item.createdAt<=expiry)pendingPairRequests.delete(id);};
 const registerRequest=(requestId,address)=>{
  if(typeof requestId!=='string'||!requestIdPattern.test(requestId))return 400;
  prunePairRequests();
  const existing=pendingPairRequests.get(requestId);
  if(existing)return existing.address===address&&existing.state!=='closed'?200:403;
  if(pendingPairRequests.size>=maxPairRequests)return 429;
  pendingPairRequests.set(requestId,{address,createdAt:now(),state:'pending'});
  return 200;
 };
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(url.pathname==='/api/phone-stream'){
   const reject=(status,error,retryable=false)=>json(res,status,{error,retryable});
   res.setHeader('Cross-Origin-Resource-Policy','same-origin');
   if(!isLocalOperator(req)||req.headers.origin!==`http://${req.headers.host}`)return reject(403,'请从电脑本机的监听页连接手机');
   if(req.method!=='POST')return reject(405,'请使用 POST 连接手机');
   if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']||''))return reject(415,'请使用 JSON 请求');
   const payload=await readPayload(req,res,reject);if(!payload||res.destroyed)return;
   if(source)return reject(409,'已有手机正在传音，请先停止原音源');
   return phonePull.start(payload,res,reject);
  }
  // Browsers must use this origin; no cross-origin API access.
  if(req.headers.origin && req.headers.origin!==`http://${req.headers.host}`) return json(res,403,{error:'Origin rejected'});
  if(req.method==='GET'&&url.pathname==='/api/connection-info'){
   // A real loopback peer AND an exact loopback Host are required. Never trust
   // forwarded headers: they are supplied by clients on this direct LAN server.
   const port=server.address()?.port;
   if(!isLocalOperator(req))return json(res,403,{error:'连接信息仅供电脑本机查看'});
   prunePairRequests();
   const addresses=ipv4Addresses(false,interfaces);
   res.setHeader('Cross-Origin-Resource-Policy','same-origin');
   const pendingRequests=[...pendingPairRequests].filter(([,item])=>item.state==='pending')
    .map(([requestId,item])=>({requestId,address:item.address,createdAt:item.createdAt}));
   return json(res,200,{pairingCode:code,port,lanUrls:addresses.map(address=>`http://${address}:${port}`),pendingRequests,trustedCount:trust.count,discoveryReady:discoveryReady()});
  }
  if(req.method==='POST'&&url.pathname==='/api/forget-devices'){
   if(!isLocalOperator(req))return json(res,403,{error:'仅电脑本机可以忘记设备'});
   const oldCode=code;
   do{code=String(randomInt(100000,1000000));}while(code===oldCode);
   try{await trust.forget();}catch{return json(res,503,{error:'本机配对记录删除失败，尚未完成忘记，请重试'});}
   for(const pending of pendingPairRequests.values())pending.state='closed';
   for(const [token,session] of sessions)if(session.deviceId)sessions.delete(token);
   latestByDevice.clear();
   if(source?.session.deviceId){
    const previous=source;
    source=null;activeStreamId=null;started=0;bytes=0;
    previous.req.destroy();
   }
   return json(res,200,{ok:true});
  }
  if(req.method==='POST'&&url.pathname==='/api/connection-requests'){
   const payload=await readPayload(req,res);if(!payload)return;
   const {requestId}=payload;
   const status=registerRequest(requestId,peerOf(req));
   return json(res,status,status===200?{requestId}:{error:'无法建立连接请求'});
  }
  if(req.method==='POST'&&(url.pathname==='/api/connection-requests/approve'||url.pathname==='/api/connection-requests/reject')) {
   if(!isLocalOperator(req))return json(res,403,{error:'仅电脑本机可以确认手机连接'});
   const payload=await readPayload(req,res);if(!payload)return;
   const {requestId}=payload;
   prunePairRequests();const pending=pendingPairRequests.get(requestId);
   if(pending?.state!=='pending')return json(res,404,{error:'连接请求已失效'});
   pending.state=url.pathname.endsWith('/approve')?'approved':'closed';
   return json(res,200,{ok:true});
  }
  if(req.method==='POST'&&url.pathname==='/api/reconnect'){
   const payload=await readPayload(req,res);if(!payload)return;
    const result=trust.reconnect(payload,peerOf(req),issue);
    if(result)return json(res,200,result);
    const revocationProof=trust.revocation(payload.deviceId);
    return json(res,401,{error:'设备认证已失效',...(revocationProof?{revocationProof}: {})});
  }
  if(req.method==='POST'&&url.pathname==='/api/pair') {
   const parsed=await readPayload(req,res);if(!parsed)return;
   if('requestId' in parsed){
    prunePairRequests();
    const pending=pendingPairRequests.get(parsed.requestId);
    const peer=peerOf(req);
    if(!pending||pending.address!==peer||pending.state==='closed')return json(res,403,{error:'连接请求已失效'});
    if(pending.state==='pending')return json(res,202,{pending:true});
    pending.state='closed';
   }else{
    const key=req.socket.remoteAddress, now=Date.now();let a=attempts.get(key);
    if(!a||now-a.time>60000){a={count:0,time:now};attempts.set(key,a);}
    if(++a.count>10)return json(res,429,{error:'尝试过多，请一分钟后重试'});
    if(!equal(String(parsed.code||''),code))return json(res,401,{error:'配对码错误'});
   }
   const credentials=parsed.remember===true?await trust.remember():{};
   if(!credentials)return json(res,403,{error:'连接请求已撤销'});
   const local=parsed.remember!==true&&!('requestId' in parsed)&&isLocalOperator(req);
   return json(res,200,{...issue({deviceId:credentials.deviceId,local}),...credentials});
  }
  if(req.method==='GET'&&url.pathname==='/download/android'){
   const apk=new URL('./dist/lan-audio-debug.apk',import.meta.url);
   try{const info=await stat(apk);if(!info.isFile())return json(res,404,{error:'安卓安装包尚未构建完成'});
    res.writeHead(200,{'Content-Type':'application/vnd.android.package-archive','Content-Length':info.size,'Content-Disposition':'attachment; filename="lan-audio-debug.apk"','Cache-Control':'no-store'});
    const file=createReadStream(apk);file.on('error',()=>res.destroy());res.on('close',()=>file.destroy());file.pipe(res);return;
   }catch{return json(res,404,{error:'安卓安装包尚未构建完成'});}
  }
  if(url.pathname.startsWith('/api/')) {
    const token=/^Bearer ([a-f0-9]{48})$/.exec(req.headers.authorization||'')?.[1];
    const session=sessions.get(token);
    if(session?.deviceId&&latestByDevice.get(session.deviceId)!==token)return json(res,401,{error:'旧的配对会话已失效，请重新核验设备'});
   if(!session)return json(res,401,{error:'请先配对'});
   const local=session.local&&isLocalOperator(req);
   if(req.method==='GET'&&url.pathname==='/api/status'){
    const visible=local||!source||sameSender(session,source.session);
    return json(res,200,{streaming:!!source,activeStreamId:visible?activeStreamId:null,listeners:listeners.size,bytes:visible?bytes:0,seconds:visible&&started?Math.floor((Date.now()-started)/1000):0});
   }
   if(req.method==='GET'&&url.pathname==='/api/listen'){
    if(!local)return json(res,403,{error:'仅电脑本机可以监听'});
    res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store','X-Audio-Format':'s16le; rate=48000; channels=1'});res.flushHeaders();listeners.add(res);
    res.on('close',()=>listeners.delete(res));return;
   }
   if(req.method==='POST'&&url.pathname==='/api/audio'){
    const streamId=req.headers['x-stream-id'];
    if(streamId!==undefined&&(typeof streamId!=='string'||!/^[-A-Za-z0-9_]{1,64}$/.test(streamId)))return json(res,400,{error:'无效传输标识'});
    if(source&&(!streamId||streamId!==activeStreamId||!sameSender(session,source.session)))return json(res,409,{error:'已有手机正在传音'});
    if(!phonePull.allowUpload())return json(res,409,{error:'电脑正在主动监听手机，请先停止监听'});
    const previous=source;
    source={req,session};activeStreamId=streamId??null;bytes=0;started=Date.now();req.setTimeout(15000,()=>req.destroy());
    previous?.req.destroy();
    // TCP may split one signed 16-bit sample. A trailing half sample belongs
    // only to this upload, even if the next sender uses the same stream ID.
    let tail;
    req.on('data',chunk=>{
     if(source?.req!==req)return;
     bytes+=chunk.length;
     if(tail!==undefined)chunk=Buffer.concat([Buffer.from([tail]),chunk]);
     tail=chunk.length%2?chunk[chunk.length-1]:undefined;
     if(tail!==undefined)chunk=chunk.subarray(0,-1);
     if(chunk.length===0)return;
     for(const client of listeners){
      if(client.writableLength>maxListenerBacklogBytes){client.destroy();listeners.delete(client);}
      else client.write(chunk);
     }
    });
    const done=()=>{if(source?.req===req){source=null;activeStreamId=null;started=0;}};
    req.on('error',done);req.on('close',done);req.on('end',()=>{done();json(res,200,{ok:true});});return;
   }
   return json(res,404,{error:'Not found'});
  }
  const files={'/':'index.html','/app.js':'app.js','/player.js':'player.js','/style.css':'style.css'};
  if(req.method!=='GET'||!files[url.pathname])return json(res,404,{});
  try{const content=await readFile(new URL(`./web/${files[url.pathname]}`,import.meta.url));res.writeHead(200,{'Content-Type':url.pathname.endsWith('.js')?'text/javascript':url.pathname.endsWith('.css')?'text/css':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'"});res.end(content);}catch{json(res,500,{error:'页面读取失败'});}
 });
 server.requestTimeout=0;
 const discoveryReady=attachDiscovery(server,discoveryPort,registerRequest);
 server.on('close',()=>{for(const r of listeners)r.destroy();source?.req.destroy();sessions.clear();pendingPairRequests.clear();});
 return {server,get code(){return code;}};
}
// Electron's packaged argv[1] may be a flag, not a script filename. Construct
// file URLs from actual paths so Windows drive letters, spaces, # and % work.
if(process.argv[1]&&!process.argv[1].startsWith('-')&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const directory=process.env.LAN_AUDIO_DATA_DIR||resolve(process.env.LOCALAPPDATA||resolve(homedir(),'.local','share'),'LanAudio');
 const deviceStore=await openDeviceStore(resolve(directory,'cli'));
 const {server,code}=createRelay({discovery:true,deviceStore});let port=Number(process.env.PORT||8787),retries=0;
 if(!Number.isInteger(port)||port<1||port>65535){console.error('PORT 必须是 1–65535 范围内的端口号。');process.exitCode=1;}
 else{
  server.on('error',error=>{if(error.code==='EADDRINUSE'&&!process.env.PORT&&retries++<10){console.log(`端口 ${port} 已占用，尝试 ${port+1}…`);port++;server.listen(port,'0.0.0.0');}else{console.error(`服务启动失败：${error.code||error.message}。请关闭旧窗口或换一个 PORT。`);process.exitCode=1;}});
  server.on('listening',()=>{console.log(`\n局域听 LAN Audio\n电脑监听：http://localhost:${port}\n配对码：${code}\n手机填写以下局域网地址之一：`);for(const ip of ipv4Addresses())console.log(`http://${ip}:${port}`);console.log('手机浏览器访问同一地址，点击“下载安卓 APK”即可安装。\n保持此窗口打开；关闭窗口会停止传音。');});
  server.listen(port,'0.0.0.0');
 }
}
