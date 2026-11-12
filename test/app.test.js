import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createApp, selectMatches } from '../server/app.js';
import { cloudProvider } from '../server/cloud.js';

test('SDK can initialize without network access',()=>{assert.equal(cloudProvider({}).ready,false);assert.equal(cloudProvider({TENCENT_SECRET_ID:'x',TENCENT_SECRET_KEY:'y',TENCENT_GROUP_ID:'test'}).ready,true);});
test('threshold, close candidates, disabled filtering and invalid scores',()=>{
 const people=new Map([['a',{name:'A'}],['b',{name:'B'}]]);
 assert.equal(selectMatches([{PersonId:'a',Score:84}],people,85,8).status,'none');
 assert.equal(selectMatches([{PersonId:'a',Score:93},{PersonId:'b',Score:90}],people,85,8).status,'review');
 assert.equal(selectMatches([{PersonId:'a',Score:93},{PersonId:'b',Score:80}],people,85,8).status,'candidate');
 assert.equal(selectMatches([{PersonId:'disabled',Score:100},{PersonId:'a',Score:NaN}],people,85,8).status,'none');
});
test('authenticated enrollment, encrypted photo, search, role restrictions and cloud cleanup failure',async(t)=>{
 const dir=mkdtempSync(path.join(tmpdir(),'staff-test-'));let faceCount=1,searchFaces=1,deleteFails=false,candidates=[];
 const provider={ready:true,group:'test',async call(method,args){if(method==='GetGroupInfo')return {FaceModelVersion:'3.0'};if(method==='DetectFace')return {FaceInfos:Array(faceCount).fill({})};if(method==='CreatePerson')return {FaceId:'face'};if(method==='CreateFace')return {SucFaceNum:args.Images.length};if(method==='SearchPersons')return {Results:Array.from({length:searchFaces},()=>({Candidates:candidates}))};if(method==='DeletePerson'){if(deleteFails)throw Object.assign(new Error('云端删除失败'),{status:502});return {};}throw new Error(method);}};
 const env={ADMIN_PASSWORD:'test-admin-password',VIEWER_PASSWORD:'test-viewer-password',PHOTO_KEY:'ab'.repeat(32),COOKIE_SECURE:'false'};
 const {app,db}=createApp({env,provider,dataDir:dir});const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 t.after(async()=>{await new Promise(r=>server.close(r));db.close();rmSync(dir,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${server.address().port}`;
 async function req(url,options={},cookie=''){return fetch(base+'/api'+url,{...options,headers:{...options.headers,...(cookie?{cookie}:{})}});}
 const j=(body,method='POST')=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await req('/people')).status,401);
 assert.equal((await req('/login',j({username:'admin',password:'wrong'}))).status,401);
 const adminResponse=await req('/login',j({username:'admin',password:env.ADMIN_PASSWORD}));assert.equal(adminResponse.status,200);const admin=adminResponse.headers.get('set-cookie').split(';')[0];
 const registered=await req('/register',j({username:'viewer',password:env.VIEWER_PASSWORD}));const who=await registered.clone().json();const viewer=registered.headers.get('set-cookie').split(';')[0];await req('/libraries/legacy_employees/shares',{...j({shares:[{userId:who.id,permission:'read'}]}),method:'PUT'},admin);
 assert.equal((await req('/people',{},viewer)).status,200);assert.deepEqual(await req('/people',{},viewer).then(r=>r.json()),[]);
 assert.equal((await req('/people',{...j({}),headers:{...j({}).headers,Origin:'https://evil.example'}},admin)).status,403);
 const image=await sharp({create:{width:300,height:300,channels:3,background:'#abcdef'}}).jpeg().toBuffer();
 function enrollment(no='A001'){const fd=new FormData();for(const[k,v]of Object.entries({name:'测试同事',employeeNo:no,department:'技术部',title:'工程师',consent:'true'}))fd.append(k,v);fd.append('photos',new Blob([image],{type:'image/jpeg'}),'test.jpg');return {method:'POST',body:fd};}
 const created=await req('/people',enrollment(),admin);assert.equal(created.status,201,await created.clone().text());const {id}=await created.json();
 const row=db.prepare('SELECT image FROM photos WHERE person_id=?').get(id);assert.notDeepEqual(Buffer.from(row.image),image);
 assert.equal((await req(`/people/${id}/photo`,{},viewer)).status,200);
 assert.equal((await req('/people',enrollment(),admin)).status,409);
 faceCount=2;assert.equal((await req('/people',enrollment('A002'),admin)).status,400);faceCount=1;
 candidates=[{PersonId:id,Score:96}];const search=()=>{const fd=new FormData();fd.append('libraryId','legacy_employees');fd.append('photo',new Blob([image],{type:'image/jpeg'}),'query.jpg');return {method:'POST',body:fd};};
 const found=await req('/search',search(),viewer);assert.equal(found.status,200);assert.equal((await found.json()).matches[0].name,'测试同事');
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM photos').get().n,1,'query photo must not be stored');
 searchFaces=2;const multi=await req('/search',search(),viewer);assert.equal(multi.status,400);assert.equal((await multi.json()).code,'MULTIPLE_FACES');searchFaces=0;const empty=await req('/search',search(),viewer);assert.equal(empty.status,400);assert.equal((await empty.json()).code,'NO_FACE');searchFaces=1;
 deleteFails=true;assert.equal((await req(`/people/${id}/disable`,{method:'POST'},admin)).status,502);
 assert.equal(db.prepare('SELECT status FROM people WHERE id=?').get(id).status,'cleanup');
 assert.equal((await req(`/people/${id}/photo`,{},viewer)).status,404);
 assert.equal((await req('/status?libraryId=legacy_employees',{},viewer).then(r=>r.json())).count,0);
 deleteFails=false;assert.equal((await req(`/people/${id}/disable`,{method:'POST'},admin)).status,200);
 assert.equal((await req(`/people/${id}`,{method:'DELETE'},admin)).status,200);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM photos').get().n,0);
 assert.equal((await req('/logout',{method:'POST'},viewer)).status,200);assert.equal((await req('/status?libraryId=legacy_employees',{},viewer)).status,401);
});
test('unconfigured service is explicit and secrets are not returned',async(t)=>{
 const dir=mkdtempSync(path.join(tmpdir(),'staff-test-'));const{app,db}=createApp({env:{ADMIN_PASSWORD:'test-admin-password',PHOTO_KEY:'12'.repeat(32),COOKIE_SECURE:'false'},dataDir:dir});const s=app.listen(0,'127.0.0.1');await new Promise(r=>s.once('listening',r));t.after(async()=>{await new Promise(r=>s.close(r));db.close();rmSync(dir,{recursive:true,force:true});});const base=`http://127.0.0.1:${s.address().port}/api`;
 const login=await fetch(base+'/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'test-admin-password'})});const cookie=login.headers.get('set-cookie').split(';')[0];const r=await fetch(base+'/status',{headers:{cookie}});assert.equal((await r.json()).configured,false);
 const fd=new FormData();const search=await fetch(base+'/search',{method:'POST',headers:{cookie},body:fd});assert.equal(search.status,503);
});
