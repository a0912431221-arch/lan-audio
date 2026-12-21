import http from 'node:http';
import dgram from 'node:dgram';
import {randomBytes,randomInt,timingSafeEqual} from 'node:crypto';
import {readFile,stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {networkInterfaces} from 'node:os';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

export function createRelay({code=String(randomInt(100000,1000000)),discovery=false,discoveryPort=discovery?8789:null,now=Date.now}={}) {
 const token=randomBytes(24).toString('hex');
 const maxListenerBacklogBytes=48000;
 const maxPairRequests=64;
 const listeners=new Set(); let source=null,activeStreamId=null,bytes=0,started=0,discoverySocket=null;
 const attempts=new Map(),pendingPairRequests=new Map();
 const requestIdPattern=/^[A-Za-z0-9_-]{16,64}$/;
 const equal=(a,b)=>Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
 const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
 const isLocalOperator=(req)=>{
  const peer=req.socket.remoteAddress,port=server.address()?.port;
  const localPeer=peer==='127.0.0.1'||peer==='::1'||peer==='::ffff:127.0.0.1';
  const localHosts=[`localhost:${port}`,`127.0.0.1:${port}`,`[::1]:${port}`];
  const localHost=typeof req.headers.host==='string'&&localHosts.includes(req.headers.host.toLowerCase());
  const fetchSite=req.headers['sec-fetch-site'];
  return localPeer&&localHost&&(!fetchSite||fetchSite==='same-origin'||fetchSite==='none');
 };
 const prunePairRequests=()=>{const expiry=now()-60000;for(const [id,item] of pendingPairRequests)if(item.createdAt<=expiry)pendingPairRequests.delete(id);};
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  res.setHeader('X-Content-Type-Options','nosniff');
  // Browsers must use this origin; no cross-origin API access.
  if(req.headers.origin && req.headers.origin!==`http://${req.headers.host}`) return json(res,403,{error:'Origin rejected'});
  if(req.method==='GET'&&url.pathname==='/api/connection-info'){
   // A real loopback peer AND an exact loopback Host are required. Never trust
   // forwarded headers: they are supplied by clients on this direct LAN server.
   const port=server.address()?.port;
   if(!isLocalOperator(req))return json(res,403,{error:'连接信息仅供电脑本机查看'});
   prunePairRequests();
   const addresses=[...new Set(Object.values(networkInterfaces()).flat().filter(item=>item.family==='IPv4'&&!item.internal).map(item=>item.address))];
   addresses.sort((a,b)=>Number(b.startsWith('192.168.'))-Number(a.startsWith('192.168.'))||a.localeCompare(b));
   res.setHeader('Cross-Origin-Resource-Policy','same-origin');
   const pendingRequests=[...pendingPairRequests].filter(([,item])=>item.state==='pending')
    .map(([requestId,item])=>({requestId,address:item.address,createdAt:item.createdAt}));
   return json(res,200,{pairingCode:code,port,lanUrls:addresses.map(address=>`http://${address}:${port}`),pendingRequests});
  }
  if(req.method==='POST'&&(url.pathname==='/api/connection-requests/approve'||url.pathname==='/api/connection-requests/reject')) {
   if(!isLocalOperator(req))return json(res,403,{error:'仅电脑本机可以确认手机连接'});
   let body='';try{for await(const chunk of req){body+=chunk;if(body.length>1024){json(res,413,{});return;}}}catch{return;}
   let requestId='';try{requestId=String(JSON.parse(body).requestId||'');}catch{return json(res,400,{error:'无效请求'});}
   prunePairRequests();const pending=pendingPairRequests.get(requestId);
   if(pending?.state!=='pending')return json(res,404,{error:'连接请求已失效'});
   pending.state=url.pathname.endsWith('/approve')?'approved':'closed';
   return json(res,200,{ok:true});
  }
  if(req.method==='POST'&&url.pathname==='/api/pair') {
   let body='';try{for await(const chunk of req){body+=chunk;if(body.length>1024){json(res,413,{});return;}}}catch{return;}
   let parsed;try{parsed=JSON.parse(body);}catch{return json(res,400,{error:'无效请求'});}
   if(!parsed||typeof parsed!=='object')return json(res,400,{error:'无效请求'});
   if('requestId' in parsed){
    prunePairRequests();
    const pending=pendingPairRequests.get(parsed.requestId);
    const peer=req.socket.remoteAddress?.replace(/^::ffff:/i,'');
    if(!pending||pending.address!==peer||pending.state==='closed')return json(res,403,{error:'连接请求已失效'});
    if(pending.state==='pending')return json(res,202,{pending:true});
    pending.state='closed';
   }else{
    const key=req.socket.remoteAddress, now=Date.now();let a=attempts.get(key);
    if(!a||now-a.time>60000){a={count:0,time:now};attempts.set(key,a);}
    if(++a.count>10)return json(res,429,{error:'尝试过多，请一分钟后重试'});
    if(!equal(String(parsed.code||''),code))return json(res,401,{error:'配对码错误'});
   }
   return json(res,200,{token,sampleRate:48000,channels:1,format:'s16le'});
  }
  if(req.method==='GET'&&url.pathname==='/download/android'){
   const apk=new URL('./dist/lan-audio-debug.apk',import.meta.url);
   try{const info=await stat(apk);if(!info.isFile())return json(res,404,{error:'安卓安装包尚未构建完成'});
    res.writeHead(200,{'Content-Type':'application/vnd.android.package-archive','Content-Length':info.size,'Content-Disposition':'attachment; filename="lan-audio-debug.apk"','Cache-Control':'no-store'});
    const file=createReadStream(apk);file.on('error',()=>res.destroy());res.on('close',()=>file.destroy());file.pipe(res);return;
   }catch{return json(res,404,{error:'安卓安装包尚未构建完成'});}
  }
  if(url.pathname.startsWith('/api/')) {
   if(!equal(req.headers.authorization||'',`Bearer ${token}`))return json(res,401,{error:'请先配对'});
   if(req.method==='GET'&&url.pathname==='/api/status')return json(res,200,{streaming:!!source,activeStreamId,listeners:listeners.size,bytes,seconds:started?Math.floor((Date.now()-started)/1000):0});
   if(req.method==='GET'&&url.pathname==='/api/listen'){
    res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store','X-Audio-Format':'s16le; rate=48000; channels=1'});res.flushHeaders();listeners.add(res);
    res.on('close',()=>listeners.delete(res));return;
   }
   if(req.method==='POST'&&url.pathname==='/api/audio'){
    if(source)return json(res,409,{error:'已有手机正在传音'});
    const streamId=req.headers['x-stream-id'];
    if(streamId!==undefined&&(typeof streamId!=='string'||!/^[-A-Za-z0-9_]{1,64}$/.test(streamId)))return json(res,400,{error:'无效传输标识'});
    source=req;activeStreamId=streamId??null;bytes=0;started=Date.now();req.setTimeout(15000,()=>req.destroy());
   req.on('data',chunk=>{bytes+=chunk.length;for(const client of listeners){if(client.writableLength>maxListenerBacklogBytes){client.destroy();listeners.delete(client);}else client.write(chunk);}});
    const done=()=>{if(source===req){source=null;activeStreamId=null;started=0;}};
    req.on('error',done);req.on('close',done);req.on('end',()=>{done();json(res,200,{ok:true});});return;
   }
   return json(res,404,{error:'Not found'});
  }
  const files={'/':'index.html','/app.js':'app.js','/player.js':'player.js','/style.css':'style.css'};
  if(req.method!=='GET'||!files[url.pathname])return json(res,404,{});
  try{const content=await readFile(new URL(`./web/${files[url.pathname]}`,import.meta.url));res.writeHead(200,{'Content-Type':url.pathname.endsWith('.js')?'text/javascript':url.pathname.endsWith('.css')?'text/css':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'"});res.end(content);}catch{json(res,500,{error:'页面读取失败'});}
 });
 server.requestTimeout=0;
 if(discoveryPort!==null){
  server.on('listening',()=>{
   if(discoverySocket)return;
   const socket=dgram.createSocket('udp4');discoverySocket=socket;
   socket.on('message',(message,remote)=>{
    const parts=message.toString('utf8').split(':');if(parts[0]!=='LAN_AUDIO_DISCOVER_V1')return;
    const address=server.address();if(!address||typeof address==='string')return;
    const requestId=parts[1]||'';
    let suffix='';
    if(requestIdPattern.test(requestId)){
     prunePairRequests();
     // Keep terminal decisions until expiry so delayed UDP packets cannot reopen them.
     if(!pendingPairRequests.has(requestId)&&pendingPairRequests.size<maxPairRequests){
      pendingPairRequests.set(requestId,{address:remote.address,createdAt:now(),state:'pending'});
     }
     if(pendingPairRequests.get(requestId)?.address===remote.address)suffix=':'+requestId;
    }
    socket.send(Buffer.from(`LAN_AUDIO_HERE_V1:${address.port}${suffix}`),remote.port,remote.address);
   });
   socket.on('error',()=>{try{socket.close();}catch{}if(discoverySocket===socket)discoverySocket=null;});
   socket.bind(discoveryPort,'0.0.0.0',()=>{
    socket.unref();
    server.emit('discovery-listening',socket.address().port);
   });
  });
 }
 server.on('close',()=>{for(const r of listeners)r.destroy();source?.destroy();pendingPairRequests.clear();if(discoverySocket){try{discoverySocket.close();}catch{}discoverySocket=null;}});
 return {server,code};
}
// Electron's packaged argv[1] may be a flag, not a script filename. Construct
// file URLs from actual paths so Windows drive letters, spaces, # and % work.
if(process.argv[1]&&!process.argv[1].startsWith('-')&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const {server,code}=createRelay({discovery:true});let port=Number(process.env.PORT||8787),retries=0;
 if(!Number.isInteger(port)||port<1||port>65535){console.error('PORT 必须是 1–65535 范围内的端口号。');process.exitCode=1;}
 else{
  server.on('error',error=>{if(error.code==='EADDRINUSE'&&!process.env.PORT&&retries++<10){console.log(`端口 ${port} 已占用，尝试 ${port+1}…`);port++;server.listen(port,'0.0.0.0');}else{console.error(`服务启动失败：${error.code||error.message}。请关闭旧窗口或换一个 PORT。`);process.exitCode=1;}});
  server.on('listening',()=>{console.log(`\n局域听 LAN Audio\n电脑监听：http://localhost:${port}\n配对码：${code}\n手机填写以下局域网地址之一：`);for(const items of Object.values(networkInterfaces()))for(const i of items||[])if(i.family==='IPv4'&&!i.internal)console.log(`http://${i.address}:${port}`);console.log('手机浏览器访问同一地址，点击“下载安卓 APK”即可安装。\n保持此窗口打开；关闭窗口会停止传音。');});
  server.listen(port,'0.0.0.0');
 }
}
