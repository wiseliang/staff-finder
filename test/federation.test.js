import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import sharp from 'sharp';
import {createApp} from '../server/app.js';
const secret='school-bridge-testing-secret-at-least-32-bytes';
const h=v=>createHash('sha256').update(v).digest('hex');
function assertion(path,body,subject='a'.repeat(64),adjust={}){const time=Math.floor(Date.now()/1000),c={iss:'student-recorder',aud:'staff-finder',sub:subject,iat:time,exp:time+45,jti:randomUUID(),method:'POST',path,bodyHash:h(JSON.stringify(body)),...adjust};const p=Buffer.from(JSON.stringify(c)).toString('base64url');return p+'.'+createHmac('sha256',secret).update(p).digest('hex');}
test('school federation isolation, idempotency, revoke-first cleanup and protected managed records',async t=>{
 const dir=mkdtempSync(tmpdir()+'/federation-');let deletesFail=false,candidates=[],creates=0;
 const provider={ready:true,group:'test',async call(method,args){if(method==='GetGroupInfo')return {};if(method==='DetectFace')return {FaceInfos:[{}]};if(method==='CreatePerson'){creates++;return {FaceId:'face-'+creates};}if(method==='DeletePerson'){if(deletesFail)throw Error('offline');return {};}if(method==='SearchPersons')return {Results:[{Candidates:candidates}]};throw Error(method);}};
 const {app,db}=createApp({dataDir:dir,env:{ADMIN_PASSWORD:'testing-admin-password',PHOTO_KEY:'aa'.repeat(32),COOKIE_SECURE:'false',SCHOOL_BRIDGE_SECRET:secret},provider});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(async()=>{await new Promise(r=>server.close(r));db.close();rmSync(dir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port;
 async function call(path,body={},subject,token){return fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-School-Assertion':token||assertion(path,body,subject)},body:JSON.stringify(body)});}
 const path='/internal/v1/school/exchange',token=assertion(path,{});
 const first=await call(path,{},undefined,token);assert.equal(first.status,200);const a=await first.json(),cookieA=first.headers.get('set-cookie').split(';')[0];
 assert.equal((await call(path,{},undefined,token)).status,401,'reject replay');
 const second=await call(path);assert.deepEqual(await second.json(),a,'same identity and library');
 const bResponse=await call(path,{},'b'.repeat(64));const b=await bResponse.json(),cookieB=bResponse.headers.get('set-cookie').split(';')[0];assert.notEqual(a.userId,b.userId);
 assert.equal((await call(path,{},undefined,assertion(path,{},undefined,{exp:1}))).status,401);
 assert.equal((await call(path,{bind:true},undefined,assertion(path,{}))).status,401,'body bound to signature');
 assert.equal((await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:db.prepare('SELECT username FROM users WHERE id=?').get(a.userId).username,password:'any'})})).status,401);
 const scope='/internal/v1/school/scope';assert.equal((await call(scope,{revision:1,studentIds:['0012345678']})).status,200);
 const bytes=await sharp({create:{width:200,height:200,channels:3,background:'white'}}).jpeg().toBuffer();
 const member={revision:1,studentId:'0012345678',values:{name:'合成测试',grade:'2026',classNo:'01'},photo:bytes.toString('base64'),consentRef:'test-individual-consent'};
 assert.equal((await call('/internal/v1/school/members',{...member,consentRef:''})).status,400);
 const result=await call('/internal/v1/school/members',member);assert.equal(result.status,201,await result.clone().text());const p=await result.json();
 assert.equal((await call('/internal/v1/school/members',member)).status,200);assert.equal(creates,1,'do not index unchanged photo twice');
 assert.equal((await fetch(base+'/api/people/'+p.id,{headers:{cookie:cookieB}})).status,404);
 assert.equal((await fetch(base+'/api/people/'+p.id+'/enable',{method:'POST',headers:{cookie:cookieA}})).status,403,'cannot bypass managed source');
 candidates=[{PersonId:p.id,Score:99}];const search=async()=>{const f=new FormData();f.append('photo',new Blob([bytes],{type:'image/jpeg'}),'q.jpg');return fetch(base+'/api/search',{method:'POST',headers:{cookie:cookieA},body:f});};assert.equal((await (await search()).json()).matches.length,1);
 deletesFail=true;const removed=await call(scope,{revision:2,studentIds:[]});assert.equal((await removed.json()).cleanupPending,1);
 assert.equal(db.prepare('SELECT status FROM people WHERE id=?').get(p.id).status,'cleanup');
 const found=await search();assert.equal(found.status,400,'no active scope after local revoke despite cloud error');
 assert.equal((await call('/internal/v1/school/members',member)).status,409,'old job cannot restore membership');
 assert.equal((await call(scope,{revision:1,studentIds:['0012345678']})).status,409);
 const cleanup=await call('/internal/v1/school/cleanup',{revision:2});assert.equal(cleanup.status,200);assert.equal((await cleanup.json()).cleanupPending,1);
 deletesFail=false;const done=await call('/internal/v1/school/cleanup',{revision:2});assert.equal((await done.json()).cleanupPending,0);assert.equal(db.prepare('SELECT status FROM people WHERE id=?').get(p.id).status,'disabled');
 const revokedAgain=await call('/internal/v1/school/revoke',{revision:3,studentIds:['0012345678']});assert.equal(revokedAgain.status,200);assert.equal((await revokedAgain.json()).cleanupPending,0);

});
