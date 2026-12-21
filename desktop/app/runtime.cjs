'use strict';

async function startRelay({createRelay,preferredPort=8787,deviceStore}) {
  const {server}=createRelay({discovery:true,deviceStore});
  let attempts=0;
  const port=await new Promise((resolve,reject)=>{
    const listen=candidate=>server.listen(candidate,'0.0.0.0');
    const onError=error=>{
      if(error.code==='EADDRINUSE'&&attempts<10){attempts++;listen(preferredPort+attempts<=65535?preferredPort+attempts:0);}
      else {server.off('error',onError);reject(error);}
    };
    server.on('error',onError);
    server.once('listening',()=>{server.off('error',onError);resolve(server.address().port);});
    listen(preferredPort);
  });
  let closing;
  return {
    server,port,origin:`http://127.0.0.1:${port}`,
    close(){
      if(!closing)closing=new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
      return closing;
    }
  };
}

module.exports={startRelay};
