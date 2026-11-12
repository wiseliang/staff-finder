import test from'node:test';import assert from'node:assert/strict';import{mkdtempSync,rmSync,mkdirSync,writeFileSync}from'node:fs';import{tmpdir}from'node:os';import path from'node:path';import sharp from'sharp';import{createApp}from'../server/app.js';
async function fixture(t){
 const dir=mkdtempSync(path.join(tmpdir(),'staff-isolated-')),remote=new Map(),calls=[];let n=0;
 const provider={ready:true,group:'legacy_group',async call(method,p){calls.push({method,p});if(method==='GetGroupInfo')return{FaceModelVersion:'3.0'};if(method==='DetectFace')return{FaceInfos:[{}]};if(method==='CreatePerson'){remote.set(p.PersonId,{group:p.GroupId,faces:['f'+(++n)]});return{FaceId:'f'+n};}if(method==='SearchPersons')return{Results:[{RetCode:0,Candidates:[...remote].filter(([id,x])=>p.GroupIds.includes(x.group)).map(([id])=>({PersonId:id,Score:96}))}]};if(method==='DeletePerson'){remote.delete(p.PersonId);return{};}if(method==='CreateFace')return{SucFaceNum:1,SucFaceIds:['f'+(++n)]};throw new Error(method);}};
 const env={BOOTSTRAP_ADMIN_USERNAME:'wiseliang',BOOTSTRAP_ADMIN_PASSWORD:'test-root-password',PHOTO_KEY:'aa'.repeat(32),COOKIE_SECURE:'false'};
 const{app,db}=createApp({provider,env,dataDir:dir});const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(async()=>{await new Promise(r=>server.close(r));db.close();rmSync(dir,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${server.address().port}/api`,j=(body,method='POST')=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 async function req(url,options={},cookie=''){return fetch(base+url,{...options,headers:{...options.headers,...(cookie?{cookie}:{})}});}
 async function login(username,password='test-password'){const r=await req('/login',j({username,password}));assert.equal(r.status,200);return{user:await r.json(),cookie:r.headers.get('set-cookie').split(';')[0]};}
 async function register(username){const r=await req('/register',j({username,password:'test-password'}));assert.equal(r.status,201);return{user:await r.json(),cookie:r.headers.get('set-cookie').split(';')[0]};}
 const admin=await login('wiseliang','test-root-password'),alice=await register('alice'),bob=await register('bob');
 const libs=async a=>req('/libraries',{},a.cookie).then(r=>r.json());
 const image=await sharp({create:{width:300,height:400,channels:3,background:'#aaccee'}}).jpeg().toBuffer();
 const enroll=async(a,l,name='测试',extra={})=>{const f=new FormData();for(const[k,v]of Object.entries({libraryId:l,name,consent:'true',...extra}))f.append(k,v);f.append('photos',new Blob([image],{type:'image/jpeg'}),'face.jpg');const r=await req('/people',{method:'POST',body:f},a.cookie);return{r,data:await r.json()};};
 return{req,j,admin,alice,bob,libs,enroll,db,calls,login,image,remote,provider,dir,env};
}
test('self-registration creates independent libraries; cross-user reads, photos and writes are denied',async t=>{
 const f=await fixture(t),al=await f.libs(f.alice),bl=await f.libs(f.bob);assert.equal(al.length,2);assert.equal(bl.length,2);assert.ok(al.every(l=>l.ownerId===f.alice.user.id));assert.ok(!al.some(a=>bl.some(b=>b.id===a.id)));
 const a=al.find(l=>l.moduleId==='employees'),created=await f.enroll(f.alice,a.id);assert.equal(created.r.status,201,'optional employee fields may be empty');const id=created.data.id;
 for(const url of ['/people?libraryId='+a.id,'/status?libraryId='+a.id,`/people/${id}/photo`,`/people/${id}/photos`])assert.equal((await f.req(url,{},f.bob.cookie)).status,404,url);
 assert.equal((await f.req(`/people/${id}`,f.j({name:'越权'},'PATCH'),f.bob.cookie)).status,404);
 assert.equal((await f.enroll(f.bob,a.id)).r.status,404);
 assert.equal((await f.req('/people?libraryId='+a.id,{},f.admin.cookie)).status,200);
 const hash=f.db.prepare('SELECT password_hash FROM users WHERE username=?').get('wiseliang').password_hash;assert.notEqual(hash,'test-root-password');
});
test('sharing is administrator-controlled; read, write and revoke are checked on every endpoint',async t=>{
 const f=await fixture(t),l=(await f.libs(f.alice)).find(l=>l.moduleId==='employees'),created=await f.enroll(f.alice,l.id),id=created.data.id;
 const grant=permission=>f.req(`/libraries/${l.id}/shares`,f.j({shares:permission?[{userId:f.bob.user.id,permission}]:[]},'PUT'),f.admin.cookie);
 assert.equal((await f.req(`/libraries/${l.id}/shares`,f.j({shares:[]},'PUT'),f.alice.cookie)).status,403);
 await grant('read');assert.equal((await f.req('/people?libraryId='+l.id,{},f.bob.cookie)).status,200);assert.equal((await f.req(`/people/${id}`,f.j({name:'不允许'},'PATCH'),f.bob.cookie)).status,404);
 await grant('write');assert.equal((await f.req(`/people/${id}`,f.j({name:'共享修改'},'PATCH'),f.bob.cookie)).status,200);assert.equal((await f.req(`/people/${id}`,{method:'DELETE'},f.bob.cookie)).status,404,'shared writers do not delete whole records');
 await grant(null);assert.equal((await f.req(`/people/${id}/photo`,{},f.bob.cookie)).status,404);assert.ok(!(await f.libs(f.bob)).some(x=>x.id===l.id));
});
test('student and employee modules use separate groups; custom required fields are enforced',async t=>{
 const f=await fixture(t),libs=await f.libs(f.alice),staff=libs.find(l=>l.moduleId==='employees'),students=libs.find(l=>l.moduleId==='students');
 assert.equal((await f.enroll(f.alice,staff.id,'员工',{employeeNo:'001'})).r.status,201);
 assert.equal((await f.enroll(f.alice,students.id,'学生',{employeeNo:'001',details:JSON.stringify({grade:'一年级',school:'学校'})})).r.status,201);
 const creates=f.calls.filter(c=>c.method==='CreatePerson');assert.notEqual(creates[0].p.GroupId,creates[1].p.GroupId);
 const fd=new FormData();fd.append('libraryId',students.id);fd.append('photo',new Blob([f.image],{type:'image/jpeg'}),'query.jpg');const searched=await f.req('/search',{method:'POST',body:fd},f.alice.cookie).then(r=>r.json());assert.equal(searched.matches.length,2);assert.deepEqual(new Set(searched.matches.map(p=>p.name)),new Set(['学生','员工']));assert.equal(searched.searchedLibraryCount,2);assert.deepEqual(new Set(searched.matches.map(p=>p.moduleName)),new Set(['学生','员工']));
 const m=await f.req('/modules',{},f.admin.cookie).then(r=>r.json()),student=m.find(x=>x.id==='students');student.fields.find(x=>x.key==='grade').required=true;
 assert.equal((await f.req('/modules/students',f.j({fields:student.fields},'PATCH'),f.alice.cookie)).status,403);
 assert.equal((await f.req('/modules/students',f.j({fields:student.fields},'PATCH'),f.admin.cookie)).status,200);
 const bad=await f.enroll(f.alice,students.id,'缺少年级');assert.equal(bad.r.status,400);assert.match(bad.data.error,/年级/);
});
test('admin resets passwords and disables sessions; root cannot be disabled',async t=>{
 const f=await fixture(t);assert.equal((await f.req('/admin/users',{},f.alice.cookie)).status,403);
 assert.equal((await f.req('/admin/users/'+f.alice.user.id,f.j({password:'changed-password'},'PATCH'),f.admin.cookie)).status,200);
 assert.equal((await f.req('/me',{},f.alice.cookie)).status,401);await f.login('alice','changed-password');
 assert.equal((await f.req('/admin/users/'+f.bob.user.id,f.j({status:'disabled'},'PATCH'),f.admin.cookie)).status,200);assert.equal((await f.req('/me',{},f.bob.cookie)).status,401);
 assert.equal((await f.req('/admin/users/'+f.admin.user.id,f.j({status:'disabled'},'PATCH'),f.admin.cookie)).status,400);
 assert.equal((await f.req('/register',f.j({username:'alice',password:'test-password'}))).status,409);
});

test('duplicate numbers point to the authorized existing record without overwriting it',async t=>{
 const f=await fixture(t),l=(await f.libs(f.alice)).find(l=>l.moduleId==='employees');const first=await f.enroll(f.alice,l.id,'原始记录',{employeeNo:'DUP001'});assert.equal(first.r.status,201);
 const duplicate=await f.enroll(f.alice,l.id,'不应覆盖',{employeeNo:'DUP001'});assert.equal(duplicate.r.status,409);assert.equal(duplicate.data.existing.id,first.data.id);assert.equal(duplicate.data.existing.name,'原始记录');
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people WHERE library_id=?').get(l.id).n,1);
 const denied=await f.enroll(f.bob,l.id,'越权',{employeeNo:'DUP001'});assert.equal(denied.r.status,404);assert.equal(denied.data.existing,undefined);
});

test('all available libraries are searched while unshared private libraries stay excluded',async t=>{
 const f=await fixture(t),al=await f.libs(f.alice),bl=await f.libs(f.bob),employee=al.find(l=>l.moduleId==='employees'),student=al.find(l=>l.moduleId==='students'),privateBob=bl.find(l=>l.moduleId==='employees');
 await f.enroll(f.alice,employee.id,'我的员工');await f.enroll(f.alice,student.id,'我的学生');const hidden=await f.enroll(f.bob,privateBob.id,'不可访问');
 async function search(){const fd=new FormData();fd.append('photo',new Blob([f.image],{type:'image/jpeg'}),'query.jpg');return f.req('/search',{method:'POST',body:fd},f.alice.cookie);}
 let r=await search().then(r=>r.json());assert.equal(r.searchedLibraryCount,2);assert.equal(r.searchedPersonCount,2);assert.ok(!r.matches.some(p=>p.id===hidden.data.id));assert.ok(r.matches.every(p=>p.libraryName&&p.moduleName&&p.fields));
 const hiddenGroup=f.remote.get(hidden.data.id).group;assert.ok(!f.calls.filter(c=>c.method==='SearchPersons').at(-1).p.GroupIds.includes(hiddenGroup));
 await f.req(`/libraries/${privateBob.id}/shares`,f.j({shares:[{userId:f.alice.user.id,permission:'read'}]},'PUT'),f.admin.cookie);r=await search().then(r=>r.json());assert.equal(r.searchedLibraryCount,3);assert.equal(r.searchedPersonCount,3);assert.ok(r.matches.some(p=>p.id===hidden.data.id));
});
test('more than 100 available groups are batched and merged',async t=>{
 const f=await fixture(t);
 f.db.exec('BEGIN');for(let i=0;i<101;i++){const lib='batch-lib-'+i,person='batch-person-'+i,group='batch-group-'+i;f.db.prepare('INSERT INTO libraries VALUES(?,?,?,?,?,?,?,0)').run(lib,'employees','批次库'+i,f.alice.user.id,group,'ready',new Date().toISOString());f.db.prepare('INSERT INTO people VALUES(?,?,?,?,?,?,?,?,?,?)').run(person,'测试'+i,'','','','active','now','now',lib,'{}');f.remote.set(person,{group,faces:[]});}f.db.exec('COMMIT');
 const fd=new FormData();fd.append('photo',new Blob([f.image],{type:'image/jpeg'}),'query.jpg');const r=await f.req('/search',{method:'POST',body:fd},f.alice.cookie).then(r=>r.json());assert.equal(r.searchedLibraryCount,101);assert.equal(r.searchedPersonCount,101);const calls=f.calls.filter(c=>c.method==='SearchPersons');assert.deepEqual(calls.map(c=>c.p.GroupIds.length),[100,1]);assert.equal(r.matches.length,3);
});
test('sharing revoked while a cloud query is pending is not returned',async t=>{
 const f=await fixture(t),lib=(await f.libs(f.alice)).find(l=>l.moduleId==='employees');await f.enroll(f.alice,lib.id,'被撤销的记录');await f.req(`/libraries/${lib.id}/shares`,f.j({shares:[{userId:f.bob.user.id,permission:'read'}]},'PUT'),f.admin.cookie);
 let release,arrived;const gate=new Promise(r=>{release=r;}),entered=new Promise(r=>{arrived=r;}),original=f.provider.call;f.provider.call=async(method,p)=>{if(method==='SearchPersons'){arrived();await gate;}return original(method,p);};
 const fd=new FormData();fd.append('photo',new Blob([f.image],{type:'image/jpeg'}),'query.jpg');const pending=f.req('/search',{method:'POST',body:fd},f.bob.cookie);await entered;await f.req(`/libraries/${lib.id}/shares`,f.j({shares:[]},'PUT'),f.admin.cookie);release();const r=await pending.then(r=>r.json());assert.deepEqual(r.matches,[]);assert.equal(r.scopeChanged,true);assert.equal(r.searchedLibraryCount,0);
});

test('account-wide quota is administrator-only, sanitized and independent of selected library',async t=>{
 const f=await fixture(t);let calls=0;const original=f.provider.call;f.provider.call=async(method,args)=>{if(method!=='DescribePidOrders')return original(method,args);calls++;return{TotalCount:1,PidOrders:[{Name:'人脸搜索免费套餐包',TotalNum:10000,RestNum:9996,EffectiveTime:'2020-01-01 00:00:00',ExpiryTime:'2099-12-31 23:59:59',OrderId:'do-not-expose',Uin:'do-not-expose'}]};};
 assert.equal((await f.req('/admin/quota')).status,401);assert.equal((await f.req('/admin/quota',{},f.alice.cookie)).status,403);assert.equal(calls,0);
 const r=await f.req('/admin/quota?libraryId=nonexistent',{},f.admin.cookie);assert.equal(r.status,200);const data=await r.json();assert.equal(data.packages[0].remaining,9996);assert.ok(!JSON.stringify(data).includes('do-not-expose'));await f.req('/admin/quota',{},f.admin.cookie);assert.equal(calls,1);await f.req('/admin/quota?refresh=1',{},f.admin.cookie);assert.equal(calls,2);
});

test('full personnel profiles use source-module fields and current read/write permissions',async t=>{
 const f=await fixture(t),lib=(await f.libs(f.alice)).find(l=>l.moduleId==='students'),created=await f.enroll(f.alice,lib.id,'档案学生',{details:JSON.stringify({grade:'一年级'})}),id=created.data.id;
 assert.equal((await f.req('/people/'+id,{},f.bob.cookie)).status,404);
 const own=await f.req('/people/'+id,{},f.alice.cookie).then(r=>r.json());assert.equal(own.canWrite,true);assert.equal(own.libraryName,lib.name);assert.equal(own.moduleName,'学生');assert.equal(own.details.grade,'一年级');assert.equal(own.photos.length,1);assert.ok(own.fields.some(f=>f.key==='grade'));assert.ok(!own.fields.some(f=>f.key==='title'));
 await f.req('/libraries/'+lib.id+'/shares',f.j({shares:[{userId:f.bob.user.id,permission:'read'}]},'PUT'),f.admin.cookie);
 const read=await f.req('/people/'+id,{},f.bob.cookie).then(r=>r.json());assert.equal(read.canWrite,false);assert.equal((await f.req(read.photos[0].url.replace('/api',''),{},f.bob.cookie)).status,200);
 await f.req('/libraries/'+lib.id+'/shares',f.j({shares:[]},'PUT'),f.admin.cookie);assert.equal((await f.req('/people/'+id,{},f.bob.cookie)).status,404);
 assert.equal((await f.req('/people/export.csv?libraryId='+lib.id,{},f.alice.cookie)).status,200,'detail route does not shadow CSV exports');
});
async function importFixture(t,rows){const f=await fixture(t),lib=(await f.libs(f.alice)).find(l=>l.moduleId==='employees');const r=await f.req('/import-jobs',f.j({libraryId:lib.id,name:'断点导入.csv',rows:rows||[{row:2,values:{name:'导入甲',employeeNo:'JOB001'},photoNames:['JOB001.jpg'],errors:[]},{row:3,values:{name:'导入乙',employeeNo:'JOB002'},photoNames:['JOB002.jpg'],errors:[]}]}),f.alice.cookie);assert.equal(r.status,201);const job=await r.json();const read=()=>f.req('/import-jobs/'+job.id,{},f.alice.cookie).then(r=>r.json());const run=async(row,{cookie=f.alice.cookie,photo=true}={})=>{const fd=new FormData();fd.append('consent','true');if(photo)fd.append('photos',new Blob([f.image],{type:'image/jpeg'}),'person.jpg');const r=await f.req('/import-jobs/'+job.id+'/rows/'+row+'/run',{method:'POST',body:fd},cookie);return{r,data:await r.json()};};return{...f,lib,job,read,run};}

test('import jobs survive reloads; repeat submissions reuse successful records including empty numbers',async t=>{
 const f=await importFixture(t,[{row:2,values:{name:'无编号'},photoNames:['无编号.jpg'],errors:[]}]);const first=await f.run(2);assert.equal(first.r.status,200);const repeated=await f.run(2);assert.equal(repeated.data.id,first.data.id);assert.equal(repeated.data.reused,true);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people').get().n,1);
 const restored=await f.read();assert.equal(restored.rows[0].status,'success');assert.equal(restored.rows[0].personId,first.data.id);assert.equal((await f.req('/import-jobs?libraryId='+f.lib.id,{},f.alice.cookie).then(r=>r.json()))[0].counts[0].n,1);
});

test('failed imports reuse retained personnel and retry only the selected failed row',async t=>{
 const f=await importFixture(t),original=f.provider.call;let failed=true;
 f.provider.call=async(method,args)=>{if(method==='CreatePerson'&&failed){failed=false;throw Object.assign(new Error('云端暂时不可用'),{status:502});}return original(method,args);};
 const bad=await f.run(2);assert.equal(bad.r.status,502);let job=await f.read();const savedId=job.rows[0].personId;assert.ok(savedId);assert.equal(job.rows[0].status,'failed');assert.equal(job.rows[1].status,'ready');
 const good=await f.run(3);assert.equal(good.r.status,200);const retry=await f.run(2,{photo:false});assert.equal(retry.r.status,200);assert.equal(retry.data.id,savedId);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people').get().n,2);assert.equal(f.remote.size,2);assert.ok((await f.read()).rows.every(r=>r.status==='success'));
});

test('photo failures before record creation are fixable, and duplicate existing IDs are never overwritten',async t=>{
 const f=await importFixture(t),original=f.provider.call;let noFace=true;f.provider.call=async(method,args)=>method==='DetectFace'&&noFace?{FaceInfos:[]}:original(method,args);
 assert.equal((await f.run(2)).r.status,400);let job=await f.read();assert.equal(job.rows[0].category,'photo');assert.equal(job.rows[0].personId,null);noFace=false;assert.equal((await f.run(2)).r.status,200);
 const existing=await f.enroll(f.alice,f.lib.id,'应保留原资料',{employeeNo:'JOB002'});assert.equal((await f.run(3)).r.status,409);job=await f.read();assert.equal(job.rows[1].category,'duplicate');assert.equal(job.rows[1].existingId,existing.data.id);assert.equal(job.rows[1].personId,null);assert.equal((await f.run(3)).r.status,409);assert.equal(f.db.prepare('SELECT name FROM people WHERE id=?').get(existing.data.id).name,'应保留原资料');
});

test('import job data is isolated, revalidation preserves completed rows and revoked write access stops continuation',async t=>{
 const f=await importFixture(t);assert.equal((await f.req('/import-jobs/'+f.job.id,{},f.bob.cookie)).status,404);assert.equal((await f.req('/import-jobs?libraryId='+f.lib.id,{},f.bob.cookie)).status,404);assert.equal((await f.run(2,{cookie:f.bob.cookie})).r.status,404);
 const success=await f.run(2);const patch=await f.req('/import-jobs/'+f.job.id,f.j({rows:[{row:2,values:{name:'不应覆盖'},errors:[]},{row:3,values:{name:'修正乙',employeeNo:'JOB003'},photoNames:['JOB003.jpg'],errors:[]}]},'PATCH'),f.alice.cookie);assert.equal(patch.status,200);const after=await f.read();assert.equal(after.rows[0].values.name,'导入甲');assert.equal(after.rows[0].personId,success.data.id);assert.equal(after.rows[1].values.name,'修正乙');
 await f.req('/libraries/'+f.lib.id+'/shares',f.j({shares:[{userId:f.bob.user.id,permission:'write'}]},'PUT'),f.admin.cookie);const bjob=await f.req('/import-jobs',f.j({libraryId:f.lib.id,name:'共享任务',rows:[{row:2,values:{name:'共享录入'},errors:[]}]}),f.bob.cookie).then(r=>r.json());await f.req('/libraries/'+f.lib.id+'/shares',f.j({shares:[]},'PUT'),f.admin.cookie);assert.equal((await f.req('/import-jobs/'+bjob.id,{},f.bob.cookie)).status,404);
});

test('server restart marks interrupted import rows resumable and preserves record links',async t=>{
 const f=await importFixture(t);f.db.prepare("UPDATE import_rows SET status='working' WHERE job_id=? AND row_no=2").run(f.job.id);
 const restarted=createApp({provider:f.provider,env:f.env,dataDir:f.dir});restarted.db.close();const job=await f.read();assert.equal(job.rows[0].status,'failed');assert.equal(job.rows[0].category,'interrupted');assert.equal((await f.run(2)).r.status,200);
});

test('administrator server scan is persistent; ordinary users cannot scan or forge filesystem sources',async t=>{
 const f=await fixture(t),lib=(await f.libs(f.admin)).find(l=>l.moduleId==='students'),source=path.join(f.dir,'所带学生照片导出');mkdirSync(source);writeFileSync(path.join(source,'20260001_目录学生.jpg'),f.image);
 assert.equal((await f.req('/import-jobs/server-scan',f.j({libraryId:lib.id,directory:source}),f.alice.cookie)).status,403);
 const scanned=await f.req('/import-jobs/server-scan',f.j({libraryId:lib.id,directory:source,defaults:{major:'计算机应用',classNo:'01'}}),f.admin.cookie);assert.equal(scanned.status,201);const job=await scanned.json();assert.equal(job.photoCount,1);assert.equal(job.rows[0].values.classNo,'01');assert.ok(job.rows[0].serverSource);assert.equal(f.calls.filter(c=>c.method==='CreatePerson').length,0,'scan alone must not enroll');
 const get=await f.req('/import-jobs/'+job.id,{},f.admin.cookie).then(r=>r.json());assert.equal(get.rows[0].serverSource.photos.length,1);
 const body=new FormData();body.append('consent','true');const imported=await f.req('/import-jobs/'+job.id+'/rows/2/run',{method:'POST',body},f.admin.cookie);assert.equal(imported.status,200);const result=await imported.json();const profile=await f.req('/people/'+result.id,{},f.admin.cookie).then(r=>r.json());assert.equal(profile.details.major,'计算机应用');assert.equal(profile.details.classNo,'01');
 const again=new FormData();again.append('consent','true');assert.equal((await f.req('/import-jobs/'+job.id+'/rows/2/run',{method:'POST',body:again},f.admin.cookie)).status,200);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people').get().n,1);
 const aliceLib=(await f.libs(f.alice))[0],fake=await f.req('/import-jobs',f.j({libraryId:aliceLib.id,name:'伪造服务器来源',rows:[{row:2,values:{name:'伪造'},errors:[],serverSource:{directory:source,photos:[]}}]}),f.alice.cookie).then(r=>r.json());assert.equal(fake.rows[0].serverSource,undefined);
});
test('server task photo revalidation repairs filename-only rows and refreshes source snapshots',async t=>{
 const f=await fixture(t),lib=(await f.libs(f.admin)).find(l=>l.moduleId==='students'),source=path.join(f.dir,'server');mkdirSync(source);writeFileSync(path.join(source,'20260002.jpg'),f.image);const job=await f.req('/import-jobs/server-scan',f.j({libraryId:lib.id,directory:source}),f.admin.cookie).then(r=>r.json());assert.equal(job.rows[0].status,'invalid');
 const r=job.rows[0];r.values.name='补充姓名';const updated=await f.req('/import-jobs/'+job.id,f.j({rows:[{row:r.row,values:r.values,photoNames:r.photoNames,errors:[]}]},'PATCH'),f.admin.cookie);assert.equal(updated.status,200);const data=await updated.json();assert.equal(data.rows[0].status,'ready');assert.equal(data.rows[0].serverSource.photos.length,1);const fd=new FormData();fd.append('consent','true');assert.equal((await f.req('/import-jobs/'+job.id+'/rows/2/run',{method:'POST',body:fd},f.admin.cookie)).status,200);
});
test('server filesystem task becomes inaccessible when its creator loses the administrator role',async t=>{
 const f=await fixture(t),lib=(await f.libs(f.alice)).find(l=>l.moduleId==='students'),source=path.join(f.dir,'role-test');mkdirSync(source);writeFileSync(path.join(source,'20263399_角色测试.jpg'),f.image);
 await f.req('/admin/users/'+f.alice.user.id,f.j({role:'admin'},'PATCH'),f.admin.cookie);const adminAlice=await f.login('alice');const scanned=await f.req('/import-jobs/server-scan',f.j({libraryId:lib.id,directory:source}),adminAlice.cookie);assert.equal(scanned.status,201);const job=await scanned.json();await f.req('/admin/users/'+f.alice.user.id,f.j({role:'user'},'PATCH'),f.admin.cookie);const normalAlice=await f.login('alice');assert.equal((await f.req('/import-jobs/'+job.id,{},normalAlice.cookie)).status,403);const fd=new FormData();fd.append('consent','true');assert.equal((await f.req('/import-jobs/'+job.id+'/rows/2/run',{method:'POST',body:fd},normalAlice.cookie)).status,403);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people').get().n,0);
});
