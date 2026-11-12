// Read-only example. Run inside an authorized backend environment, never a browser bundle.
import{readFile}from'node:fs/promises';import{StaffFinderClient}from'./staff-finder-client.mjs';
const client=new StaffFinderClient({baseURL:process.env.STAFF_FINDER_BASE_URL||'https://wiseliang.cloud/staff-finder/api/'});
if(!process.env.STAFF_FINDER_USERNAME||!process.env.STAFF_FINDER_PASSWORD)throw new Error('请通过运行环境配置独立账号，不要把密码写入源码');
const{user,session}=await client.login(process.env.STAFF_FINDER_USERNAME,process.env.STAFF_FINDER_PASSWORD);
try{
 console.log('服务版本：',(await client.health()).version);
 console.log('当前账号角色：',user.role);
 const scope=await client.searchScope(session);console.log('可识别库数：',scope.libraryCount,'，人员数：',scope.peopleCount);
 if(process.env.STAFF_FINDER_QUERY_PHOTO){
  const bytes=await readFile(process.env.STAFF_FINDER_QUERY_PHOTO),photo=new Blob([bytes],{type:process.env.STAFF_FINDER_PHOTO_MIME||'image/jpeg'});
  const result=await client.search(session,photo);console.log('结果状态：',result.status,'，候选人数：',result.matches.length);
 }
}finally{await client.logout(session).catch(()=>{});}
