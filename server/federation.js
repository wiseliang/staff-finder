import {createHmac,createHash,timingSafeEqual,randomUUID,randomBytes} from 'node:crypto';
import express from 'express';
import {verifyPassword} from './accounts.js';
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const hash=v=>createHash('sha256').update(v).digest('hex');
export function federation({app,db,env,transaction,signIn,getLibrary,personValues,readPhotos,createRecord,syncPerson,savePhoto,setState,removeFromCloud,write,publicPerson}){
 db.exec(`CREATE TABLE IF NOT EXISTS external_identities(id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,user_id TEXT NOT NULL,library_id TEXT NOT NULL,scope_revision INTEGER NOT NULL DEFAULT 0,scope_ids TEXT NOT NULL DEFAULT '[]',UNIQUE(issuer,subject));
 CREATE TABLE IF NOT EXISTS external_members(identity_id TEXT NOT NULL,student_id TEXT NOT NULL,person_id TEXT UNIQUE NOT NULL,photo_id TEXT,photo_hash TEXT NOT NULL DEFAULT '',allowed INTEGER NOT NULL DEFAULT 1,consent_ref TEXT NOT NULL,PRIMARY KEY(identity_id,student_id));
 CREATE TABLE IF NOT EXISTS bridge_nonces(nonce TEXT PRIMARY KEY,expires_at INTEGER NOT NULL);`);
 const secret=env.SCHOOL_BRIDGE_SECRET,issuer=env.SCHOOL_BRIDGE_ISSUER||'student-recorder';
 const router=express.Router();
 router.use(express.json({limit:'8mb'}));
 router.use((req,res,next)=>{
  try{
   if(!secret||Buffer.byteLength(secret)<32)throw fail('学校接入尚未配置',503);
   const token=req.get('X-School-Assertion')||'';if(token.length>3000)throw fail('接入凭据无效',401);
   const [payload,signature,...extra]=token.split('.'),expected=createHmac('sha256',secret).update(payload||'').digest('hex');
   if(extra.length||!signature||!/^[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(expected,'hex')))throw fail('接入凭据无效',401);
   let c;try{c=JSON.parse(Buffer.from(payload,'base64url').toString());}catch{throw fail('接入凭据无效',401);}
   const time=Math.floor(Date.now()/1000);
   if(c.iss!==issuer||c.aud!=='staff-finder'||!/^[a-f0-9]{64}$/.test(c.sub||'')||!Number.isInteger(c.iat)||!Number.isInteger(c.exp)||c.exp<=time||c.iat>time+5||c.iat<time-60||c.exp-c.iat>60||!/^[-a-zA-Z0-9]{36,64}$/.test(c.jti||'')||c.method!==req.method||c.path!==req.originalUrl||c.bodyHash!==hash(JSON.stringify(req.body||{})))throw fail('接入凭据过期或请求不匹配',401);
   db.prepare('DELETE FROM bridge_nonces WHERE expires_at<?').run(time);
   try{db.prepare('INSERT INTO bridge_nonces VALUES(?,?)').run(c.jti,c.exp);}catch{throw fail('接入凭据已使用',401);}
   req.externalClaims=c;next();
  }catch(e){next(e);}
 });
 function identity(req){
  const c=req.externalClaims,m=db.prepare('SELECT * FROM external_identities WHERE issuer=? AND subject=?').get(c.iss,c.sub);
  const u=m&&db.prepare('SELECT * FROM users WHERE id=?').get(m.user_id);
  if(!u||u.status!=='active')throw fail('学校关联不存在或账号已停用',403);
  req.session={id:u.id,username:u.username,role:u.role};req.bridgeWrite=true;return m;
 }
 router.post('/exchange',(req,res)=>{
  const c=req.externalClaims;let m=db.prepare('SELECT * FROM external_identities WHERE issuer=? AND subject=?').get(c.iss,c.sub);
  if(!m){transaction(()=>{
   let user;
   if(req.body.bind){const {username,password}=req.body.bind;user=typeof username==='string'&&db.prepare('SELECT * FROM users WHERE username=?').get(username.toLowerCase().trim());if(!user||!verifyPassword(password,user.password_hash)||user.status!=='active')throw fail('原识同事账号验证失败',401);if(db.prepare('SELECT id FROM external_identities WHERE user_id=?').get(user.id))throw fail('该账号已关联学校身份',409);}
   else{const id=randomUUID(),username='school_'+randomBytes(12).toString('hex');db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?)').run(id,username,'学校用户','!external','user','active',new Date().toISOString());user=db.prepare('SELECT * FROM users WHERE id=?').get(id);}
   const libraryId='lib_'+randomUUID().replaceAll('-','');
   db.prepare('INSERT INTO libraries VALUES(?,?,?,?,?,?,?,0)').run(libraryId,'students','所带学生识别库',user.id,'sf_'+randomUUID().replaceAll('-',''),'uninitialized',new Date().toISOString());
   m={id:randomUUID(),issuer:c.iss,subject:c.sub,user_id:user.id,library_id:libraryId};db.prepare('INSERT INTO external_identities(id,issuer,subject,user_id,library_id) VALUES(?,?,?,?,?)').run(m.id,c.iss,c.sub,user.id,libraryId);
  });}else if(req.body.bind){
   const {username,password}=req.body.bind,old=db.prepare('SELECT * FROM users WHERE id=?').get(m.user_id),user=typeof username==='string'&&db.prepare('SELECT * FROM users WHERE username=?').get(username.toLowerCase().trim());
   if(!old||old.password_hash!=='!external')throw fail('学校身份已绑定本地账号，不能覆盖',409);
   if(!user||!verifyPassword(password,user.password_hash)||user.status!=='active')throw fail('原识同事账号验证失败',401);
   if(db.prepare('SELECT id FROM external_identities WHERE user_id=?').get(user.id))throw fail('该账号已关联学校身份',409);
   transaction(()=>{db.prepare('UPDATE external_identities SET user_id=? WHERE id=?').run(user.id,m.id);db.prepare('UPDATE libraries SET owner_id=? WHERE id=?').run(user.id,m.library_id);db.prepare('DELETE FROM sessions WHERE user_id=?').run(old.id);db.prepare("UPDATE users SET status='disabled' WHERE id=?").run(old.id);});m.user_id=user.id;
  }
  identity(req);const u=db.prepare('SELECT * FROM users WHERE id=?').get(m.user_id);signIn(res,u);res.json({userId:m.user_id,libraryId:m.library_id});
 });
 // Complete authorized scope is committed before any photo is sent. Older jobs cannot restore removed members.
 router.post('/scope',write(async(req,res)=>{
  const m=identity(req),{revision,studentIds}=req.body;
  if(!Number.isSafeInteger(revision)||revision<1||!Array.isArray(studentIds)||studentIds.length>10000||new Set(studentIds).size!==studentIds.length||studentIds.some(id=>typeof id!=='string'||!/^\d{8,16}$/.test(id)))throw fail('同步范围无效');
  if(revision<m.scope_revision)throw fail('同步范围版本已变化',409);
  if(revision===m.scope_revision&&JSON.stringify([...studentIds].sort())!==JSON.stringify(JSON.parse(m.scope_ids).sort()))throw fail('相同版本不能更换范围',409);
  const allowed=new Set(studentIds),removed=db.prepare('SELECT * FROM external_members WHERE identity_id=?').all(m.id).filter(x=>!allowed.has(x.student_id)&&db.prepare('SELECT status FROM people WHERE id=?').get(x.person_id)?.status!=='disabled');
  transaction(()=>{db.prepare('UPDATE external_identities SET scope_revision=?,scope_ids=? WHERE id=?').run(revision,JSON.stringify(studentIds),m.id);for(const row of removed){db.prepare('UPDATE external_members SET allowed=0 WHERE person_id=?').run(row.person_id);setState(row.person_id,'cleanup');}});
  res.json({removed:removed.length,cleanupPending:removed.length});
 }));
 router.post('/revoke',write(async(req,res)=>{
  const m=identity(req),{revision,studentIds}=req.body;
  if(!Number.isSafeInteger(revision)||revision<m.scope_revision||!Array.isArray(studentIds)||studentIds.length>1000||studentIds.some(id=>typeof id!=='string'||!/^\d{8,16}$/.test(id)))throw fail('撤销范围无效',409);
  const removed=db.prepare('SELECT * FROM external_members WHERE identity_id=?').all(m.id).filter(x=>studentIds.includes(x.student_id)&&db.prepare('SELECT status FROM people WHERE id=?').get(x.person_id)?.status!=='disabled');
  transaction(()=>{
   db.prepare('UPDATE external_identities SET scope_revision=?,scope_ids=? WHERE id=?').run(revision,JSON.stringify(JSON.parse(m.scope_ids).filter(id=>!studentIds.includes(id))),m.id);
   for(const r of removed){db.prepare('UPDATE external_members SET allowed=0 WHERE person_id=?').run(r.person_id);setState(r.person_id,'cleanup');}
  });
  res.json({removed:removed.length,cleanupPending:removed.length});
 }));
 // Cloud cleanup never delays the local permission change and is bounded per request.
 router.post('/cleanup',write(async(req,res)=>{
  const m=identity(req);if(req.body.revision!==m.scope_revision)throw fail('范围版本已变化',409);
  const rows=db.prepare("SELECT e.person_id FROM external_members e JOIN people p ON p.id=e.person_id WHERE e.identity_id=? AND e.allowed=0 AND p.status='cleanup'").all(m.id);
  let cleaned=0;for(const r of rows.slice(0,3)){try{await removeFromCloud(r.person_id);setState(r.person_id,'disabled');cleaned++;}catch{}}
  res.json({cleanupPending:rows.length-cleaned,cleaned});
 }));
 router.post('/members',write(async(req,res)=>{
  const m=identity(req),{revision,studentId,values,photo,consentRef}=req.body;
  if(revision!==m.scope_revision||!JSON.parse(m.scope_ids).includes(studentId))throw fail('该生不在本次已授权同步范围',409);
  if(typeof consentRef!=='string'||consentRef.length<3||consentRef.length>160)throw fail('缺少该人员人脸识别用途授权记录');
  if(typeof photo!=='string'||photo.length>7*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(photo))throw fail('照片格式无效');
  const bytes=Buffer.from(photo,'base64'),photoHash=hash(bytes),l=getLibrary(req,m.library_id,'write');
  if(db.prepare('SELECT student_id FROM external_members WHERE identity_id=? AND photo_hash=? AND student_id<>? AND allowed=1').get(m.id,photoHash,studentId))throw fail('与已同步学生照片完全相同，请核对学校默认图',422);
  const v=personValues(l,{...values,employeeNo:studentId,details:values});
  let member=db.prepare('SELECT * FROM external_members WHERE identity_id=? AND student_id=?').get(m.id,studentId);
  if(member){
   const p=db.prepare('SELECT * FROM people WHERE id=?').get(member.person_id);if(!p)throw fail('来源档案已丢失，请维护者核对',409);
   if(!member.allowed)throw fail('该人员已停用；重新授权需开始新的完整范围任务',409);
   if(p.status==='active'&&member.photo_hash===photoHash){db.prepare('UPDATE people SET name=?,department=?,details=?,consent_at=? WHERE id=?').run(v.name,v.department,JSON.stringify(v.details),new Date().toISOString(),p.id);db.prepare('UPDATE external_members SET consent_ref=? WHERE person_id=?').run(consentRef,p.id);return res.json({id:p.id,status:'active',unchanged:true});}
   const buffers=member.photo_hash===photoHash?null:await readPhotos([{buffer:bytes,mimetype:'image/jpeg'}]);
   setState(p.id,'pending');await removeFromCloud(p.id);
   transaction(()=>{
    if(buffers){db.prepare('DELETE FROM photos WHERE id=? AND person_id=?').run(member.photo_id,p.id);const photoId=savePhoto(p.id,buffers[0]);db.prepare('UPDATE external_members SET photo_id=?,photo_hash=? WHERE person_id=?').run(photoId,photoHash,p.id);}
    db.prepare('UPDATE people SET name=?,department=?,details=?,consent_at=? WHERE id=?').run(v.name,v.department,JSON.stringify(v.details),new Date().toISOString(),p.id);
    db.prepare('UPDATE external_members SET consent_ref=? WHERE person_id=?').run(consentRef,p.id);
   });await syncPerson(p.id);return res.json({id:p.id,status:'active',unchanged:false});
  }
  const buffers=await readPhotos([{buffer:bytes,mimetype:'image/jpeg'}]);
  const result=await createRecord(req,l,v,buffers,id=>{const photoId=db.prepare('SELECT id FROM photos WHERE person_id=? ORDER BY rowid LIMIT 1').get(id).id;db.prepare('INSERT INTO external_members(identity_id,student_id,person_id,photo_id,photo_hash,consent_ref) VALUES(?,?,?,?,?,?)').run(m.id,studentId,id,photoId,photoHash,consentRef);});
  res.status(201).json({id:result.id,status:'active',unchanged:false});
 }));
 // Re-authorization is possible only through a fresh, signed full scope, never the generic enable button.
 router.post('/reauthorize',write(async(req,res)=>{
  const m=identity(req),{revision,studentId}=req.body;if(revision!==m.scope_revision||!JSON.parse(m.scope_ids).includes(studentId))throw fail('范围已变化',409);
  db.prepare('UPDATE external_members SET allowed=1 WHERE identity_id=? AND student_id=?').run(m.id,studentId);res.json({ok:true});
 }));
 app.use('/internal/v1/school',router);
 return {isManagedLibrary:id=>!!db.prepare('SELECT id FROM external_identities WHERE library_id=?').get(id)};
}
