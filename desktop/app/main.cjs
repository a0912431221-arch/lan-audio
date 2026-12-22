'use strict';

const {app,BrowserWindow,Menu,dialog,session,safeStorage}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {startRelay}=require('./runtime.cjs');

app.setName('LanAudio');
if(process.env.LAN_AUDIO_DATA_DIR){fs.mkdirSync(process.env.LAN_AUDIO_DATA_DIR,{recursive:true});app.setPath('userData',process.env.LAN_AUDIO_DATA_DIR);}
app.enableSandbox();
app.commandLine.appendSwitch('autoplay-policy','document-user-activation-required');
const primary=app.requestSingleInstanceLock();
let window,relay,shuttingDown=false,smokeTimer;
const smokeReport=process.argv.includes('--smoke-test')?process.env.LAN_AUDIO_SMOKE_REPORT:null;
const smoke={startedAt:new Date().toISOString(),pid:process.pid,version:app.getVersion(),packaged:app.isPackaged};
function writeSmoke(extra){if(!smokeReport)return;Object.assign(smoke,extra);fs.mkdirSync(path.dirname(smokeReport),{recursive:true});fs.writeFileSync(smokeReport,JSON.stringify(smoke,null,2));}

if(!primary)app.quit();
else {
  app.on('second-instance',()=>{if(window&&!window.isDestroyed()){if(window.isMinimized())window.restore();window.show();window.focus();}});
  app.on('before-quit',event=>{
    if(shuttingDown)return;
    event.preventDefault();shuttingDown=true;clearTimeout(smokeTimer);
    void Promise.resolve(relay?.close()).finally(()=>{writeSmoke({closed:true,closedAt:new Date().toISOString()});app.quit();});
  });
  app.on('window-all-closed',()=>app.quit());
  app.whenReady().then(async()=>{
    const {createRelay,openDeviceStore}=await import(pathToFileURL(path.join(__dirname,'server.mjs')).href);
    const dataRoot=process.env.LAN_AUDIO_DATA_DIR||(process.env.LOCALAPPDATA?path.join(process.env.LOCALAPPDATA,'LanAudio'):app.getPath('userData'));
    const deviceStore=await openDeviceStore(path.join(dataRoot,'desktop'),safeStorage);
    relay=await startRelay({createRelay,deviceStore});
    const origin=relay.origin;
    const localUrl=value=>{try{return new URL(value).origin===origin;}catch{return false;}};
    const navigationAllowed=value=>{try{const u=new URL(value);return u.origin===origin&&u.pathname==='/';}catch{return false;}};
    const permissions=session.fromPartition('persist:lan-audio',{cache:false});
    permissions.setPermissionRequestHandler((contents,permission,callback,details)=>callback(permission==='clipboard-sanitized-write'&&localUrl(details.requestingUrl||contents.getURL())));
    permissions.setPermissionCheckHandler((contents,permission,requestingOrigin)=>permission==='clipboard-sanitized-write'&&localUrl(requestingOrigin)&&localUrl(contents?.getURL()));
    permissions.setDisplayMediaRequestHandler((_request,callback)=>callback({}));
    permissions.webRequest.onBeforeRequest((details,callback)=>callback({cancel:!localUrl(details.url)}));
    permissions.on('will-download',(event,item)=>{if(item.getURL()!==origin+'/download/android')event.preventDefault();});
    Menu.setApplicationMenu(null);
    window=new BrowserWindow({
      width:1180,height:900,minWidth:370,minHeight:640,show:false,title:'局域听 · LAN Audio',backgroundColor:'#0c1115',autoHideMenuBar:true,
      webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,backgroundThrottling:false,allowRunningInsecureContent:false,webviewTag:false,devTools:false,spellcheck:false,session:permissions}
    });
    window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    window.on('closed',()=>{window=null;});
    window.webContents.on('will-navigate',(event,url)=>{if(!navigationAllowed(url))event.preventDefault();});
    window.webContents.on('will-redirect',(event,url)=>{if(!navigationAllowed(url))event.preventDefault();});
    window.webContents.on('will-attach-webview',event=>event.preventDefault());
    window.webContents.on('render-process-gone',(_event,details)=>{writeSmoke({rendererError:details.reason});app.quit();});
    window.once('ready-to-show',()=>window.show());
    window.webContents.once('did-finish-load',()=>{
      const prefs=window.webContents.getLastWebPreferences();
      writeSmoke({origin,loaded:true,title:window.getTitle(),security:{nodeIntegration:prefs.nodeIntegration,contextIsolation:prefs.contextIsolation,sandbox:prefs.sandbox,webSecurity:prefs.webSecurity}});
      if(smokeReport)smokeTimer=setTimeout(()=>app.quit(),15000);
    });
    await window.loadURL(origin+'/');
  }).catch(error=>{writeSmoke({error:error.message});if(!smokeReport)dialog.showErrorBox('局域听启动失败',error.message);app.quit();});
}
