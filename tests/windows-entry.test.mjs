import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';

test('packaged Electron flags do not start or break an imported relay inside a Windows portable temp path',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'lan-audio-portable-'));
 try{
  const directory=path.join(root,'Portable app # % 中文','resources','app.asar','app');await mkdir(directory,{recursive:true});
  const modulePath=path.join(directory,'server.mjs');await copyFile(new URL('../server.mjs',import.meta.url),modulePath);
  for(const flag of ['--smoke-test','--user-data-dir=C:\\Temp\\Lan Audio']){
   const script=`process.argv[1]=${JSON.stringify(flag)};const {createRelay}=await import(${JSON.stringify(pathToFileURL(modulePath).href)});const {server}=createRelay();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/status');if(response.status!==401)throw Error('Authentication changed');server.closeAllConnections();await new Promise(resolve=>server.close(resolve));console.log('relay-import-ok');`;
   const result=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:10000,windowsHide:true});
   assert.equal(result.status,0,result.stderr||result.error?.message);assert.equal(result.stdout.trim(),'relay-import-ok');
  }
 }finally{if(!path.resolve(root).startsWith(path.resolve(tmpdir())+path.sep))throw Error('Unsafe temporary cleanup path');await rm(root,{recursive:true,force:true});}
});
