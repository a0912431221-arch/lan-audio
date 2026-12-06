import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough,Writable} from 'node:stream';
import {createRelay} from '../server.mjs';
class Response extends Writable {
 constructor(){super();this.chunks=[];this.status=200;this.headers={};}
 _write(chunk,encoding,callback){this.chunks.push(Buffer.from(chunk));callback();}
 setHeader(k,v){this.headers[k]=v;}
 writeHead(status,headers){this.status=status;Object.assign(this.headers,headers);}
 flushHeaders(){}
 json(){return JSON.parse(Buffer.concat(this.chunks).toString());}
}
function request(server,path,{method='GET',headers={},body,open=false}={}){
 const req=new PassThrough();Object.assign(req,{method,url:path,headers:{host:'localhost',...headers},socket:{remoteAddress:'127.0.0.1'},setTimeout(){}});const res=new Response();server.emit('request',req,res);if(!open)req.end(body);return {req,res};
}
const completed=res=>new Promise(r=>res.writableFinished?r():res.once('finish',r));
test('in-process pairing, authentication, byte-exact relay, conflict and stop',async()=>{
 const {server}=createRelay({code:'123456'});
 let response=request(server,'/api/status').res;await completed(response);assert.equal(response.status,401);
 response=request(server,'/api/pair',{method:'POST',body:'{"code":"123456"}'}).res;await completed(response);const {token}=response.json();assert.equal(token.length,48);
 const headers={authorization:`Bearer ${token}`};const listener=request(server,'/api/listen',{headers,open:true});
 const sender=request(server,'/api/audio',{headers,method:'POST',open:true});const packet=Buffer.from([0,0,255,127,0,128,1,0]);sender.req.write(packet);assert.deepEqual(Buffer.concat(listener.res.chunks),packet);
 response=request(server,'/api/audio',{headers,method:'POST'}).res;await completed(response);assert.equal(response.status,409);
 sender.req.end();await completed(sender.res);
 response=request(server,'/api/status',{headers}).res;await completed(response);assert.equal(response.json().streaming,false);assert.equal(response.json().bytes,8);
 listener.req.destroy();listener.res.destroy();
});
test('in-process pairing rejection, rate limit and origin rejection',async()=>{
 const {server}=createRelay({code:'123456'});
 for(let i=0;i<11;i++){const res=request(server,'/api/pair',{method:'POST',body:'{"code":"000000"}'}).res;await completed(res);assert.equal(res.status,i===10?429:401);}
 const res=request(server,'/api/status',{headers:{origin:'http://foreign'}}).res;await completed(res);assert.equal(res.status,403);
});
