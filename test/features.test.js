import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createApp } from '../server/app.js';
import { describeCloudError } from '../server/cloud.js';

async function fixture(t){
 const dataDir=mkdtempSync(path.join(tmpdir(),'staff-features-'));
 const remote=new Map(),calls=[];let serial=0;
 const modes={fail:'',badQuality:false,noFaceResponses:[],scores:[],rejectExtra:false,rejectPrimary:false};
 const provider={ready:true,group:'test',async call(method,args){
  calls.push({method,args});
  if(modes.fail===method){modes.fail='';throw Object.assign(new Error('测试网络失败'),{status:502,code:'ClientError.RequestTimeout'});}
  if(method==='DetectFace')return {FaceInfos:[{FaceQualityInfo:{Score:modes.scores.shift()??null}}]};
  if(method==='GetGroupInfo')return {FaceModelVersion:'3.0'};
  if(method==='CreatePerson'){if(modes.rejectPrimary)throw Object.assign(new Error('质量检查未通过'),{status:422,code:'InvalidParameterValue.ImageFaceQualityNotQualified'});assert.equal(remote.has(args.PersonId),false);const id='face-'+(++serial);remote.set(args.PersonId,[id]);return {FaceId:id};}
  if(method==='CreateFace'){if(modes.rejectExtra){modes.rejectExtra=false;return {SucFaceNum:0,SucFaceIds:[],RetCode:[-1601]};}const id='face-'+(++serial);remote.get(args.PersonId).push(id);return {SucFaceNum:1,SucFaceIds:[id],RetCode:[0]};}
  if(method==='DeleteFace'){const current=remote.get(args.PersonId)||[];remote.set(args.PersonId,current.filter(id=>!args.FaceIds.includes(id)));return {SucDeletedNum:args.FaceIds.length,SucFaceIds:args.FaceIds};}
  if(method==='DeletePerson'){if(!remote.has(args.PersonId))throw Object.assign(new Error('不存在'),{status:502,code:'InvalidParameterValue.PersonIdNotExist'});remote.delete(args.PersonId);return {};}
  if(method==='SearchPersons'){
   const outcome=modes.noFaceResponses.shift();
   if(outcome==='provider')throw Object.assign(new Error('测试没有检测到人脸'),{status:422,code:'FailedOperation.ImageNoFace'});
   if(outcome==='empty')return {Results:[]};
   if(Array.isArray(outcome))return {Results:[{RetCode:0,Candidates:outcome}]};
   return {Results:[{RetCode:modes.badQuality?-1601:0,Candidates:[...remote.keys()].map(id=>({PersonId:id,Score:96}))}]};
  }
  throw new Error('Unexpected method '+method);
 }};
 const{app,db}=createApp({provider,dataDir,env:{ADMIN_PASSWORD:'feature-admin-password',VIEWER_PASSWORD:'feature-viewer-password',PHOTO_KEY:'cc'.repeat(32),COOKIE_SECURE:'false'}});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 t.after(async()=>{await new Promise(r=>server.close(r));db.close();rmSync(dataDir,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${server.address().port}/api`;
 const json=(body,method='POST')=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 async function request(url,options={},cookie=admin){return fetch(base+url,{...options,headers:{...options.headers,...(cookie?{cookie}:{})}});}
 const login=async role=>(await fetch(base+'/login',json({username:role,password:role==='admin'?'feature-admin-password':'feature-viewer-password'}))).headers.get('set-cookie').split(';')[0];
 const admin=await login('admin');const registered=await fetch(base+'/register',json({username:'viewer',password:'feature-viewer-password'}));const registeredUser=await registered.clone().json();const viewer=registered.headers.get('set-cookie').split(';')[0];await request('/libraries/legacy_employees/shares',{...json({shares:[{userId:registeredUser.id,permission:'read'}]}),method:'PUT'});
 const image=await sharp({create:{width:300,height:400,channels:3,background:'#a0bbd1'}}).jpeg().toBuffer();
 function files(count,fields={}){const form=new FormData();for(const[k,v]of Object.entries(fields))form.append(k,v);for(let i=0;i<count;i++)form.append('photos',new Blob([image],{type:'image/jpeg'}),`face-${i}.jpg`);return {method:'POST',body:form};}
 async function enroll(count=1,no='F001'){const r=await request('/people',files(count,{name:'测试同事',employeeNo:no,department:'技术部',consent:'true'}));return {r,...await r.json()};}
 return {request,files,enroll,db,remote,modes,calls,viewer,json,image};
}

test('photo management retains person ID and syncs cloud face IDs; disabled personnel can be restored',async t=>{
 const f=await fixture(t),created=await f.enroll(2);assert.equal(created.r.status,201);const id=created.id;
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM photos WHERE face_id IS NOT NULL').get().n,2);
 assert.equal((await f.request(`/people/${id}/photos`,{},f.viewer)).status,200);
 let photos=await f.request(`/people/${id}/photos`).then(r=>r.json());assert.equal(photos.length,2);
 assert.equal((await f.request(`/people/${id}/photos/${photos[1].id}/image`)).status,200);
 assert.equal((await f.request(`/people/${id}/photos`,f.files(1,{consent:'true'}))).status,201);
 assert.equal(f.remote.get(id).length,3);
 assert.equal((await f.request(`/people/${id}/photos`,f.files(1,{consent:'true'}))).status,400);
 photos=await f.request(`/people/${id}/photos`).then(r=>r.json());
 assert.equal((await f.request(`/people/${id}/photos/${photos[0].id}`,{method:'DELETE'})).status,200);
 assert.equal((await f.request(`/people/${id}/photos/${photos[1].id}`,{method:'DELETE'})).status,200);
 assert.equal((await f.request(`/people/${id}/photos/${photos[2].id}`,{method:'DELETE'})).status,409);
 assert.equal(f.remote.get(id).length,1);
 assert.equal((await f.request(`/people/${id}/disable`,{method:'POST'})).status,200);assert.equal(f.remote.has(id),false);
 assert.equal((await f.request(`/people/${id}/photo`,{},f.viewer)).status,404);
 assert.equal((await f.request(`/people/${id}/enable`,{method:'POST'})).status,200);
 assert.equal(f.db.prepare('SELECT status FROM people WHERE id=?').get(id).status,'active');assert.equal(f.remote.get(id).length,1);
 assert.equal((await f.request('/people').then(r=>r.json()))[0].photoCount,1);
 assert.equal((await f.request(`/people/${id}/enable`,{method:'POST'})).status,409);
});

test('failed photo mutation is excluded from search and can be repaired without deleting personnel',async t=>{
 const f=await fixture(t),{id}=await f.enroll();
 f.modes.fail='CreateFace';assert.equal((await f.request(`/people/${id}/photos`,f.files(1,{consent:'true'}))).status,502);
 assert.equal(f.db.prepare('SELECT status FROM people WHERE id=?').get(id).status,'photo_pending');
 assert.equal((await f.request('/status').then(r=>r.json())).count,0);
 const photos=await f.request(`/people/${id}/photos`).then(r=>r.json());assert.equal(photos.length,2);
 assert.equal((await f.request(`/people/${id}/photos/${photos[1].id}`,{method:'DELETE'})).status,200);
 assert.equal((await f.request(`/people/${id}/enable`,{method:'POST'})).status,200);
 assert.equal((await f.request('/status').then(r=>r.json())).count,1);
 assert.equal(f.remote.get(id).length,1);
});

test('initial cloud failure retains encrypted photos and can retry enrollment',async t=>{
 const f=await fixture(t);f.modes.fail='CreatePerson';const r=await f.enroll();assert.equal(r.r.status,502);
 const pending=f.db.prepare('SELECT * FROM people').get();assert.equal(pending.status,'pending');assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM photos').get().n,1);
 assert.equal((await f.request(`/people/${pending.id}/enable`,{method:'POST'})).status,200);
 assert.equal(f.db.prepare('SELECT status FROM people').get().status,'active');
});

test('quality failure is not reported as an unknown person; search includes measured processing time',async t=>{
 const f=await fixture(t);await f.enroll();const search=()=>{const fd=new FormData();fd.append('photo',new Blob([f.image],{type:'image/jpeg'}),'query.jpg');return {method:'POST',body:fd};};
 f.modes.badQuality=true;const bad=await f.request('/search',search());assert.equal(bad.status,422);assert.match((await bad.json()).error,/质量/);
 f.modes.badQuality=false;const ok=await f.request('/search',search()).then(r=>r.json());assert.equal(ok.status,'candidate');assert.equal(typeof ok.processingMs,'number');
 const searches=f.calls.filter(c=>c.method==='SearchPersons');
 assert.equal(searches.length,2);
 assert(searches.every(({args})=>args.QualityControl===0&&args.MinFaceSize===34&&args.MaxFaceNum===2));
 assert.equal(f.calls.find(c=>c.method==='CreatePerson').args.QualityControl,2,'enrollment retains its quality setting');
 assert.equal(f.calls.filter(c=>c.method==='DetectFace').length,1,'queries must not send photo twice');
});

test('CSV exports have Chinese headers, escape formulas and quotes, and are administrator-only',async t=>{
 const f=await fixture(t),{id}=await f.enroll();assert.equal((await f.request(`/people/${id}`,f.json({name:'=1+1',department:'部门,甲',title:'含"引号"'},'PATCH'))).status,200);
 assert.equal((await f.request('/people/export.csv?libraryId=legacy_employees',{},f.viewer)).status,200);
 const r=await f.request('/people/export.csv');assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/text\/csv/);
 const b=Buffer.from(await r.arrayBuffer());assert.deepEqual([...b.subarray(0,3)],[239,187,191]);const csv=b.toString('utf8');assert.match(csv,/姓名/);assert.ok(csv.includes('"\'=1+1"'));assert.ok(csv.includes('"部门,甲"'));assert.ok(csv.includes('"含""引号"""'));
 assert.equal((await f.request('/admin/users',{},f.viewer)).status,403);assert.equal((await f.request('/admin/service-check').then(r=>r.json())).connected,true);
});

test('legacy photo table is migrated without losing stored records',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'staff-legacy-'));let db=new DatabaseSync(path.join(dir,'staff.sqlite'));
 db.exec("CREATE TABLE photos(id TEXT PRIMARY KEY,person_id TEXT NOT NULL,image BLOB NOT NULL); INSERT INTO photos VALUES('legacy','person',x'010203')");db.close();
 const created=createApp({dataDir:dir,env:{ADMIN_PASSWORD:'legacy-admin-password',PHOTO_KEY:'dd'.repeat(32)}});db=created.db;
 assert.equal(db.prepare('SELECT * FROM photos').get().id,'legacy');assert.equal(db.prepare('PRAGMA table_info(photos)').all().some(c=>c.name==='face_id'),true);db.close();rmSync(dir,{recursive:true,force:true});
});

test('cloud errors distinguish authorization, image quality and timeout issues',()=>{
 assert.match(describeCloudError('AuthFailure.SignatureFailure'),/凭证/);assert.match(describeCloudError('UnauthorizedOperation'),/权限/);assert.match(describeCloudError('InvalidParameterValue.NoFaceInPhoto'),/人脸/);assert.match(describeCloudError('ClientError.RequestTimeout'),/超时/);
});

test('best-quality image is primary; a rejected extra does not block a valid personnel record',async t=>{
 const f=await fixture(t);f.modes.scores=[35,90,65];f.modes.rejectExtra=true;const created=await f.enroll(3);assert.equal(created.r.status,201);assert.equal(created.used,2);assert.equal(created.skipped,1);assert.match(created.warning,/1张未通过/);
 const primary=f.db.prepare("SELECT quality_score FROM photos WHERE face_id='face-1'").get();assert.equal(primary.quality_score,90);
 assert.equal(f.calls.find(c=>c.method==='CreatePerson').args.QualityControl,2);assert.ok(f.calls.filter(c=>c.method==='CreateFace').every(c=>c.args.FaceMatchThreshold===80));
 const rejected=f.db.prepare('SELECT id FROM photos WHERE sync_error IS NOT NULL').get(),before=f.calls.filter(c=>c.method==='DeleteFace').length;
 assert.equal((await f.request(`/people/${created.id}/photos/${rejected.id}`,{method:'DELETE'})).status,200);assert.equal(f.calls.filter(c=>c.method==='DeleteFace').length,before);assert.equal(f.db.prepare('SELECT status FROM people').get().status,'active');
});
test('rejecting every primary keeps record pending instead of disabling quality checks',async t=>{
 const f=await fixture(t);f.modes.rejectPrimary=true;const created=await f.enroll(2);assert.equal(created.r.status,422);assert.match(created.error,/所有照片/);assert.equal(f.db.prepare('SELECT status FROM people').get().status,'pending');assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM photos WHERE face_id IS NOT NULL').get().n,0);
});


test('enhanced-only results need the same clear lead and require manual review',async t=>{
 const f=await fixture(t);
 const first=await f.enroll(),second=await f.enroll(1,'F002');
 assert.equal(first.r.status,201);assert.equal(second.r.status,201);
 const dots=Buffer.from(Array.from({length:80*80},(_,i)=>((i%80+Math.floor(i/80))%2?235:50)+Math.floor(i/800)));
 const photo=await sharp(dots,{raw:{width:80,height:80,channels:1}}).jpeg().toBuffer();
 const search=()=>{
  const fd=new FormData();
  fd.append('photo',new Blob([photo],{type:'image/jpeg'}),'query.jpg');
  return f.request('/search',{method:'POST',body:fd});
 };
 const a=[{PersonId:first.id,Score:96},{PersonId:second.id,Score:80}];
 const b=[{PersonId:second.id,Score:97},{PersonId:first.id,Score:80}];
 f.modes.noFaceResponses.push('provider',a,a);
 const agreement=await search();
 assert.equal(agreement.status,200);
 const match=await agreement.json();
 assert.equal(match.status,'review');assert.deepEqual(match.matches.map(person=>person.id),[first.id]);
 const calls=f.calls.filter(call=>call.method==='SearchPersons');
 assert.equal(calls.length,3);
 assert.equal(new Set(calls.map(call=>call.args.Image)).size,3);
 assert(calls.every(call=>call.args.QualityControl===0));
 f.modes.noFaceResponses.push('empty',a,b);
 const disagreement=await search();
 assert.equal(disagreement.status,422);
 assert.match((await disagreement.json()).error,/无法可靠辨识/);
 f.modes.noFaceResponses.push('empty','empty');
 const empty=await search();
 assert.equal(empty.status,400);assert.equal((await empty.json()).code,'NO_FACE');
 assert.equal(f.calls.filter(call=>call.method==='SearchPersons').length,8);
 assert.equal(f.calls.filter(call=>call.method==='DetectFace').length,2);
});
