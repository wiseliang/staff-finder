import { createApp } from './app.js';
process.umask(0o077);
const {app,db}=createApp();
const server=app.listen(Number(process.env.PORT||3086),process.env.HOST||'127.0.0.1',()=>console.log('识同事服务已启动'));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>{db.close();process.exit(0);}));
