import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {networkInterfaces} from 'node:os';
import {createRelay} from '../server.mjs';

function get(port,{host=`localhost:${port}`,address='127.0.0.1',headers={}}={}){
 return new Promise((resolve,reject)=>{
  const req=http.get({hostname:address,port,path:'/api/connection-info',headers:{Host:host,...headers}},res=>{
   let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body,json:JSON.parse(body)}));
  });req.on('error',reject);
 });
}

test('local operator can read correct connection guide but rebinding and foreign origins cannot read pairing code',async()=>{
 const {server}=createRelay({code:'246810'});await new Promise(resolve=>server.listen(0,'0.0.0.0',resolve));const port=server.address().port;
 try{
  const allowed=await get(port);assert.equal(allowed.status,200);assert.equal(allowed.json.pairingCode,'246810');assert.equal(allowed.json.port,port);
  assert.equal(allowed.headers['cache-control'],'no-store');assert.equal('token' in allowed.json,false);
  assert.ok(Array.isArray(allowed.json.lanUrls));for(const url of allowed.json.lanUrls)assert.equal(new URL(url).port,String(port));
  assert.equal((await get(port,{host:`127.0.0.1:${port}`})).status,200);
  for(const host of [`evil.example:${port}`,`localhost.evil.example:${port}`,`localhost:${port+1}`,`localhost`,`127.0.0.2:${port}`]){
   const denied=await get(port,{host});assert.equal(denied.status,403,host);assert.equal(denied.body.includes('246810'),false);
  }
  for(const headers of [{Origin:'http://evil.example'},{'Sec-Fetch-Site':'cross-site'}]){
   const denied=await get(port,{headers});assert.equal(denied.status,403);assert.equal(denied.body.includes('246810'),false);
  }
  const address=Object.values(networkInterfaces()).flat().find(item=>item.family==='IPv4'&&!item.internal)?.address;
  if(address){const denied=await get(port,{address,headers:{'X-Forwarded-For':'127.0.0.1','X-Forwarded-Host':`localhost:${port}`}});assert.equal(denied.status,403);assert.equal(denied.body.includes('246810'),false);}
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
