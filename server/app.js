import express from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto';
import path from 'node:path';
import { cloudProvider, isNoFace } from './cloud.js';
import { serverImportSource } from './server-import.js';
import { registerImportJobs } from './import-jobs.js';
import { quotaReader } from './quota.js';
import { accountSystem } from './accounts.js';
import { federation } from './federation.js';
import { defaultModules, validateFields } from './catalog.js';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const now = () => new Date().toISOString();
export function selectMatches(candidates, people, threshold, gap) {
  const valid = candidates.filter(c => people.has(c.PersonId) && Number.isFinite(c.Score)).sort((a,b) => b.Score-a.Score);
  const first = valid[0];
  if (!first || first.Score < threshold) return { status: 'none', matches: [] };
  const ambiguous = valid[1] && first.Score-valid[1].Score < gap;
  return {
    status: ambiguous ? 'review' : 'candidate',
    matches: valid.filter(c => c.Score >= threshold).slice(0,3).map(c => ({ ...people.get(c.PersonId), score: Math.round(c.Score*10)/10 })),
  };
}

export function createApp({ env = process.env, provider = cloudProvider(env), dataDir = path.resolve('data') } = {}) {
  if (!/^[a-f0-9]{64}$/i.test(env.PHOTO_KEY || '')) throw new Error('PHOTO_KEY 必须为32字节十六进制密钥');
  const threshold = Number(env.MATCH_THRESHOLD || 85), gap = Number(env.MATCH_GAP || 8);
  const qualityControl=Number(env.PHOTO_QUALITY_CONTROL||2);
  if(!Number.isInteger(qualityControl)||qualityControl<1||qualityControl>4)throw new Error('PHOTO_QUALITY_CONTROL需为1～4，建议日常标准2');
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100 || !Number.isFinite(gap) || gap < 0 || gap > 100) throw new Error('匹配阈值配置无效');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 }); chmodSync(dataDir, 0o700);
  const db = new DatabaseSync(path.join(dataDir, 'staff.sqlite'));
  chmodSync(path.join(dataDir, 'staff.sqlite'), 0o600);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS people(id TEXT PRIMARY KEY, name TEXT NOT NULL, employee_no TEXT UNIQUE NOT NULL, department TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, consent_at TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY, person_id TEXT NOT NULL, image BLOB NOT NULL, face_id TEXT);
    CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at TEXT NOT NULL, role TEXT NOT NULL, action TEXT NOT NULL, person_id TEXT);`);
  if (!db.prepare('PRAGMA table_info(photos)').all().some(c => c.name === 'face_id')) db.exec('ALTER TABLE photos ADD COLUMN face_id TEXT');
  for(const[name,type]of [['quality_score','REAL'],['sync_error','TEXT']])if(!db.prepare('PRAGMA table_info(photos)').all().some(c=>c.name===name))db.exec(`ALTER TABLE photos ADD COLUMN ${name} ${type}`);
  db.exec('CREATE INDEX IF NOT EXISTS photos_person ON photos(person_id)');
  const transaction = fn => { db.exec('BEGIN'); try { const v=fn(); db.exec('COMMIT'); return v; } catch(e) { db.exec('ROLLBACK'); throw e; } };
  const key = Buffer.from(env.PHOTO_KEY, 'hex');
  const encrypt = buffer => {
    const iv=randomBytes(12), c=createCipheriv('aes-256-gcm',key,iv);
    const body=Buffer.concat([c.update(buffer),c.final()]);
    return Buffer.concat([iv,c.getAuthTag(),body]);
  };
  const decrypt = blob => {
    const b=Buffer.from(blob), c=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
    c.setAuthTag(b.subarray(12,28)); return Buffer.concat([c.update(b.subarray(28)),c.final()]);
  };
  const publicPath = env.APP_BASE_PATH || '/';
  if (!/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(publicPath)) throw new Error('APP_BASE_PATH 必须为安全的绝对目录路径并以斜线结尾');
  const quotas=new Map();
  const app=express(); app.set('trust proxy','loopback'); app.disable('x-powered-by');
  app.use((req,res,next) => {
    res.set({ 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer', 'X-Frame-Options':'DENY',
      'Content-Security-Policy':"default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" });
    next();
  });
  app.use('/api/import-jobs',express.json({limit:'5mb'}));
  app.use('/internal/v1/school',express.json({limit:'8mb'}));
  app.use(express.json({limit:'16kb'}));
  db.exec(`CREATE TABLE IF NOT EXISTS modules(id TEXT PRIMARY KEY,name TEXT NOT NULL,fields TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS libraries(id TEXT PRIMARY KEY,module_id TEXT NOT NULL,name TEXT NOT NULL,owner_id TEXT NOT NULL,group_id TEXT UNIQUE NOT NULL,state TEXT NOT NULL,created_at TEXT NOT NULL,is_default INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS library_shares(library_id TEXT NOT NULL,user_id TEXT NOT NULL,permission TEXT NOT NULL,PRIMARY KEY(library_id,user_id));`);
  for(const m of defaultModules)db.prepare('INSERT OR IGNORE INTO modules VALUES(?,?,?,?)').run(m.id,m.name,JSON.stringify(m.fields),now());
  function createLibraries(userId){
    for(const m of db.prepare('SELECT * FROM modules').all()){
      if(!db.prepare('SELECT id FROM libraries WHERE owner_id=? AND module_id=? AND is_default=1').get(userId,m.id)){
        const id='lib_'+randomUUID().replaceAll('-','');
        db.prepare('INSERT INTO libraries VALUES(?,?,?,?,?,?,?,1)').run(id,m.id,m.name+'库',userId,'sf_'+randomUUID().replaceAll('-',''),'uninitialized',now());
      }
    }
  }
  const {root,admin,signIn}=accountSystem({app,db,env,publicPath,createLibraries});
  if(!db.prepare("SELECT id FROM libraries WHERE id='legacy_employees'").get())db.prepare('INSERT INTO libraries VALUES(?,?,?,?,?,?,?,1)').run('legacy_employees','employees','员工库',root.id,provider.group||env.TENCENT_GROUP_ID||'staff_finder_v1','uninitialized',now());
  createLibraries(root.id);
  if(!db.prepare('PRAGMA table_info(people)').all().some(c=>c.name==='library_id')){
    transaction(()=>{
      db.exec(`ALTER TABLE people RENAME TO people_legacy_v1;
      CREATE TABLE people(id TEXT PRIMARY KEY,name TEXT NOT NULL,employee_no TEXT NOT NULL,department TEXT NOT NULL,title TEXT NOT NULL,status TEXT NOT NULL,consent_at TEXT NOT NULL,created_at TEXT NOT NULL,library_id TEXT NOT NULL,details TEXT NOT NULL DEFAULT '{}');
      INSERT INTO people SELECT id,name,employee_no,department,title,status,consent_at,created_at,'legacy_employees','{}' FROM people_legacy_v1;
      DROP TABLE people_legacy_v1;`);
    });
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS people_library_number ON people(library_id,employee_no) WHERE employee_no<>''; CREATE INDEX IF NOT EXISTS people_library ON people(library_id);");
  db.exec("CREATE TABLE IF NOT EXISTS external_identities(id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,user_id TEXT NOT NULL,library_id TEXT NOT NULL,scope_revision INTEGER NOT NULL DEFAULT 0,scope_ids TEXT NOT NULL DEFAULT '[]',UNIQUE(issuer,subject));");
  const publicModule=m=>({id:m.id,name:m.name,fields:JSON.parse(m.fields)});
  function getLibrary(req,id,mode='read'){
    if(!id){createLibraries(req.session.id);id=db.prepare("SELECT id FROM libraries WHERE owner_id=? AND module_id='employees' AND is_default=1").get(req.session.id)?.id;}
    const l=db.prepare('SELECT l.*,m.name AS module_name,m.fields,u.username,u.display_name FROM libraries l JOIN modules m ON l.module_id=m.id JOIN users u ON l.owner_id=u.id WHERE l.id=?').get(id);
    const share=l&&db.prepare('SELECT permission FROM library_shares WHERE library_id=? AND user_id=?').get(id,req.session.id)?.permission;
    const own=l&&(l.owner_id===req.session.id||req.session.role==='admin');
    if(mode!=='read'&&!req.bridgeWrite&&db.prepare('SELECT 1 FROM external_identities WHERE library_id=?').get(id))throw fail('该库由学校同步管理，请在学工助手维护授权和来源',403);
    if(!l||(!own&&!share)||(mode==='write'&&!own&&share!=='write')||(mode==='owner'&&!own))throw fail('人脸库不存在或没有相应权限',404);
    const managed=!!db.prepare('SELECT 1 FROM external_identities WHERE library_id=?').get(l.id);
    return {...l,canWrite:(!managed||!!req.bridgeWrite)&&(own||share==='write'),canDelete:!managed&&!!own,shared:l.owner_id!==req.session.id,fields:JSON.parse(l.fields)};
  }
  const libraryFor=req=>getLibrary(req,req.query.libraryId||req.body?.libraryId);
  function accessibleLibraries(req){
    const result=[];for(const x of db.prepare('SELECT id FROM libraries ORDER BY created_at,id').all()){
      try{const l=getLibrary(req,x.id);result.push({...l,activeCount:db.prepare("SELECT COUNT(*) AS n FROM people WHERE library_id=? AND status='active'").get(l.id).n});}
      catch(e){if(e.status!==404)throw e;}
    }return result;
  }
  app.get('/api/search-scope',(req,res)=>{
    const all=accessibleLibraries(req),active=all.filter(l=>l.activeCount>0);
    res.json({configured:provider.ready,libraryCount:active.length,accessibleLibraryCount:all.length,peopleCount:active.reduce((sum,l)=>sum+l.activeCount,0),moduleCount:new Set(active.map(l=>l.module_id)).size});
  });

  const publicLibrary=l=>({id:l.id,moduleId:l.module_id,moduleName:l.module_name,name:l.name,ownerId:l.owner_id,ownerName:l.display_name||l.username,state:l.state,canWrite:!!l.canWrite,canDelete:!!l.canDelete,shared:!!l.shared,fields:l.fields,count:db.prepare("SELECT COUNT(*) AS n FROM people WHERE library_id=? AND status='active'").get(l.id).n});
  async function provision(l){
    try{await provider.call('GetGroupInfo',{GroupId:l.group_id});}
    catch(e){if(e.code!=='InvalidParameterValue.GroupIdNotExist'&&!String(e.code||'').startsWith('ResourceNotFound.')){db.prepare("UPDATE libraries SET state='error' WHERE id=?").run(l.id);throw e;}await provider.call('CreateGroup',{GroupId:l.group_id,GroupName:l.module_name+'-'+l.id.slice(-12),FaceModelVersion:'3.0'});}
    db.prepare("UPDATE libraries SET state='ready' WHERE id=?").run(l.id);
  }
  app.get('/api/health',(req,res)=>res.json({ok:true,version:'3.4.3'}));
  app.get('/api/modules',(req,res)=>res.json(db.prepare('SELECT * FROM modules ORDER BY created_at,id').all().map(publicModule)));
  app.post('/api/modules',admin,(req,res)=>{
    const {name,fields}=req.body;if(typeof name!=='string'||!name.trim()||name.length>30)throw fail('模块名称需要1～30个字');
    let valid;try{valid=validateFields(fields);}catch(e){throw fail(e.message);}
    const id='module_'+randomUUID().replaceAll('-','');db.prepare('INSERT INTO modules VALUES(?,?,?,?)').run(id,name.trim(),JSON.stringify(valid),now());res.status(201).json({id});
  });
  app.patch('/api/modules/:id',admin,(req,res)=>{
    const m=db.prepare('SELECT * FROM modules WHERE id=?').get(req.params.id);if(!m)throw fail('模块不存在',404);
    const {name=m.name,fields=JSON.parse(m.fields)}=req.body;if(typeof name!=='string'||!name.trim()||name.length>30)throw fail('模块名称需要1～30个字');let valid;try{valid=validateFields(fields);}catch(e){throw fail(e.message);}
    db.prepare('UPDATE modules SET name=?,fields=? WHERE id=?').run(name.trim(),JSON.stringify(valid),m.id);res.json({ok:true});
  });
  app.get('/api/libraries',(req,res)=>{
    createLibraries(req.session.id);const all=db.prepare('SELECT id FROM libraries ORDER BY created_at,id').all();const list=[];
    for(const x of all){try{const l=getLibrary(req,x.id);list.push({...publicLibrary(l),shared:l.owner_id!==req.session.id,own:l.owner_id===req.session.id});}catch{}}
    res.json(list);
  });
  app.post('/api/libraries',(req,res)=>{
    const {moduleId,name}=req.body;if(!db.prepare('SELECT id FROM modules WHERE id=?').get(moduleId)||typeof name!=='string'||!name.trim()||name.length>40)throw fail('请选择模块并填写库名称');
    const id='lib_'+randomUUID().replaceAll('-','');db.prepare('INSERT INTO libraries VALUES(?,?,?,?,?,?,?,0)').run(id,moduleId,name.trim(),req.session.id,'sf_'+randomUUID().replaceAll('-',''),'uninitialized',now());res.status(201).json({id});
  });
  app.post('/api/libraries/:id/provision',async(req,res)=>{const l=getLibrary(req,req.params.id,'write');await provision(l);res.json({ok:true});});
  app.get('/api/libraries/:id/shares',admin,(req,res)=>{getLibrary(req,req.params.id);res.json(db.prepare('SELECT user_id AS userId,permission FROM library_shares WHERE library_id=?').all(req.params.id));});
  app.put('/api/libraries/:id/shares',admin,(req,res)=>{
    const l=getLibrary(req,req.params.id),{shares}=req.body;if(!Array.isArray(shares)||shares.length>500)throw fail('共享设置不正确');
    const seen=new Set();for(const s of shares){if(!s||!['read','write'].includes(s.permission)||seen.has(s.userId)||!db.prepare("SELECT id FROM users WHERE id=? AND status='active'").get(s.userId))throw fail('共享用户或权限不正确');seen.add(s.userId);}
    transaction(()=>{db.prepare('DELETE FROM library_shares WHERE library_id=?').run(l.id);for(const s of shares)if(s.userId!==l.owner_id)db.prepare('INSERT INTO library_shares VALUES(?,?,?)').run(l.id,s.userId,s.permission);});res.json({ok:true});
  });
  const audit=(role,action,id=null)=>db.prepare('INSERT INTO audit(at,role,action,person_id) VALUES(?,?,?,?)').run(now(),role,action,id);
  const getPerson = (id,req,mode='write') => { const p=db.prepare('SELECT * FROM people WHERE id=?').get(id); if (!p) throw fail('人员不存在，可能已被删除',404); getLibrary(req,p.library_id,mode);return p; };
  const personPhotos = id => db.prepare('SELECT id,face_id,quality_score,sync_error FROM photos WHERE person_id=? ORDER BY rowid').all(id);
  const publicPerson = row => ({ id:row.id, name:row.name, employeeNo:row.employee_no, department:row.department, title:row.title, status:row.status,
    recognitionPhotoCount:personPhotos(row.id).filter(p=>p.face_id).length,libraryId:row.library_id,details:JSON.parse(row.details||'{}'),photoCount:personPhotos(row.id).length, photoUrl:`${publicPath}api/people/${row.id}/photo` });
  const setState = (id,state) => db.prepare('UPDATE people SET status=? WHERE id=?').run(state,id);
  let writeBusy=false;
  // Hold the lock until cloud work actually finishes, even if the client disconnects.
  const write = handler => async (req,res) => {
    if (writeBusy) throw fail('另一项人员操作正在进行，请稍后重试',409);
    writeBusy=true; try { await handler(req,res); } finally { writeBusy=false; }
  };
  app.get('/api/status',(req,res)=>{const l=libraryFor(req);res.json({configured:provider.ready,count:db.prepare("SELECT COUNT(*) AS n FROM people WHERE status='active' AND library_id=?").get(l.id).n,threshold,gap,library:publicLibrary(l)});});
  const readQuota=quotaReader(provider);
  app.get('/api/admin/quota',admin,async(req,res)=>res.json(await readQuota({refresh:req.query.refresh==='1'})));
  app.get('/api/admin/service-check',async(req,res)=>{
    const l=libraryFor(req);try{const info=await provider.call('GetGroupInfo',{GroupId:l.group_id});db.prepare("UPDATE libraries SET state='ready' WHERE id=?").run(l.id);res.json({connected:true,initialized:true,checkedAt:now(),modelVersion:info.FaceModelVersion||'3.0'});}
    catch(e){if(e.code==='InvalidParameterValue.GroupIdNotExist')return res.json({connected:true,initialized:false,checkedAt:now()});throw e;}
  });
  app.get('/api/people',(req,res)=>{const l=libraryFor(req);res.json(db.prepare('SELECT * FROM people WHERE library_id=? ORDER BY created_at DESC').all(l.id).map(publicPerson));});
  app.get('/api/people/export.csv',(req,res)=>{
    const l=libraryFor(req),cell=value=>{let text=String(value??'');if(/^[\s]*[=+@-]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';};
    const labels={active:'可查询',disabled:'已停用',pending:'录入待处理',cleanup:'云端待清理',photo_pending:'照片待同步'};
    const rows=db.prepare('SELECT * FROM people WHERE library_id=? ORDER BY employee_no,name').all(l.id);
    const values=p=>({name:p.name,employeeNo:p.employee_no,department:p.department,title:p.title,...JSON.parse(p.details||'{}')});
    const csv=[[...l.fields.map(f=>f.label),'状态','照片数量','录入时间'],...rows.map(p=>[...l.fields.map(f=>values(p)[f.key]||''),labels[p.status]||p.status,personPhotos(p.id).length,p.created_at])].map(r=>r.map(cell).join(',')).join('\r\n');
    res.set('Content-Disposition',`attachment; filename="directory.csv"; filename*=UTF-8''${encodeURIComponent(l.name+'名册.csv')}`).type('text/csv; charset=utf-8').send('\ufeff'+csv);
  });
  app.get('/api/people/:id/photos',(req,res) => {
    getPerson(req.params.id,req,'read');const list=personPhotos(req.params.id),synced=list.filter(p=>p.face_id).length;res.json(list.map(p=>({id:p.id,canDelete:list.length>1&&(!p.face_id||synced>1),synced:!!p.face_id,message:p.sync_error||'',url:`${publicPath}api/people/${req.params.id}/photos/${p.id}/image`})));
  });
  app.get('/api/people/:id',(req,res)=>{
    const p=getPerson(req.params.id,req,'read'),l=getLibrary(req,p.library_id);
    res.json({...publicPerson(p),createdAt:p.created_at,consentAt:p.consent_at,libraryName:l.name,moduleName:l.module_name,ownerName:l.display_name||l.username,fields:l.fields,canWrite:!!l.canWrite,canDelete:!!l.canDelete,
      photos:personPhotos(p.id).map(photo=>({id:photo.id,synced:!!photo.face_id,message:photo.sync_error||'',url:`${publicPath}api/people/${p.id}/photos/${photo.id}/image`}))});
  });
  async function sendPhoto(req,res,photoId) {
    const person=getPerson(req.params.id,req,'read');
    if (person.status!=='active' && !getLibrary(req,person.library_id).canWrite) return res.sendStatus(404);
    const row=photoId?db.prepare('SELECT image FROM photos WHERE person_id=? AND id=?').get(person.id,photoId):db.prepare('SELECT image FROM photos WHERE person_id=? ORDER BY (face_id IS NOT NULL) DESC,quality_score DESC,rowid LIMIT 1').get(person.id);
    if (!row) return res.sendStatus(404);
    const thumbnail=await sharp(decrypt(row.image)).resize({width:240,height:300,fit:'inside',withoutEnlargement:true}).jpeg({quality:78}).toBuffer();
    res.type('jpeg').send(thumbnail);
  }
  app.get('/api/people/:id/photo',(req,res)=>sendPhoto(req,res));
  app.get('/api/people/:id/photos/:photoId/image',(req,res)=>sendPhoto(req,res,req.params.photoId));
  const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:3,fields:10,fieldSize:1024},fileFilter:(req,file,cb)=>cb(null,['image/jpeg','image/png','image/webp'].includes(file.mimetype))});
  async function normalize(file) {
    if (!file) throw fail('请选择 JPG、PNG 或 WebP 照片，每张不超过5MB');
    try { return await sharp(file.buffer,{limitInputPixels:25e6,animated:false}).rotate().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).jpeg({quality:88}).toBuffer(); }
    catch { throw fail('图片无法读取或尺寸过大，请换一张清晰照片'); }
  }
  async function singleFace(buffer) {
    const r=await provider.call('DetectFace',{Image:buffer.toString('base64'),MaxFaceNum:2,NeedFaceAttributes:0,NeedQualityDetection:1});
    if (r.FaceInfos?.length!==1) throw fail('请上传恰好包含一张清晰人脸的照片');
    return r.FaceInfos[0].FaceQualityInfo?.Score??null;
  }
  async function readPhotos(files) {
    if (!files?.length) throw fail('至少上传一张照片');
    const buffers=[];
    for (const file of files) { const b=await normalize(file);b.qualityScore=await singleFace(b);buffers.push(b); }
    return buffers;
  }
  const savePhoto = (id,b) => { const photoId=randomUUID(); db.prepare('INSERT INTO photos(id,person_id,image,quality_score) VALUES(?,?,?,?)').run(photoId,id,encrypt(b),b.qualityScore??null); return photoId; };
  async function removeFromCloud(id) {
    try { await provider.call('DeletePerson',{PersonId:id}); }
    catch(e) { if (!['ResourceNotFound.ErrorPersonNotExisted','InvalidParameterValue.PersonIdNotExist'].includes(e.code)) throw e; }
  }
  const photoRejection=e=>e.photoRejected||/Quality/.test(e.code||'');
  const markRejected=(id,message)=>db.prepare('UPDATE photos SET face_id=NULL,sync_error=? WHERE id=?').run(message,id);
  async function addCloudFace(id,b) {
    const r=await provider.call('CreateFace',{PersonId:id,Images:[b.toString('base64')],QualityControl:qualityControl,FaceMatchThreshold:80});
    if(r.SucFaceNum===1&&r.SucFaceIds?.[0])return r.SucFaceIds[0];
    const code=Number(r.RetCode?.[0]);
    const messages={[-1604]:'与主照片相似度不足，未加入识别，请确认是同一人',[-1601]:'照片清晰度、光线或遮挡未通过检查，未加入识别',[-1101]:'未检测到清晰人脸，未加入识别',[-1102]:'照片无法解码，未加入识别',[-1109]:'照片尺寸不合适，未加入识别'};
    if(messages[code])throw Object.assign(fail(messages[code],422),{photoRejected:true});
    throw fail('云端未确认照片录入，请稍后重试',502);
  }
  async function syncPerson(id,clearExisting=false) {
    if(clearExisting)await removeFromCloud(id);
    const photos=db.prepare('SELECT id,image,quality_score FROM photos WHERE person_id=? ORDER BY quality_score DESC,rowid').all(id);
    if(!photos.length)throw fail('该人员没有可用照片，请先添加照片');
    for(const p of photos)if(clearExisting&&p.quality_score===null){p.quality_score=await singleFace(decrypt(p.image));db.prepare('UPDATE photos SET quality_score=? WHERE id=?').run(p.quality_score,p.id);}
    photos.sort((a,b)=>(b.quality_score??-1)-(a.quality_score??-1));
    db.prepare('UPDATE photos SET face_id=NULL,sync_error=NULL WHERE person_id=?').run(id);
    const person=db.prepare('SELECT library_id FROM people WHERE id=?').get(id),lib=db.prepare('SELECT l.*,m.name AS module_name FROM libraries l JOIN modules m ON l.module_id=m.id WHERE l.id=?').get(person.library_id);
    await provision(lib);let primary=null,used=0,skipped=0;
    for(const p of photos){
      try{
        const first=await provider.call('CreatePerson',{GroupId:lib.group_id,PersonId:id,PersonName:id,Image:decrypt(p.image).toString('base64'),QualityControl:qualityControl,UniquePersonControl:0});
        if(!first.FaceId)throw fail('云端未完成录入，请在人员列表重试录入',502);
        db.prepare('UPDATE photos SET face_id=?,sync_error=NULL WHERE id=?').run(first.FaceId,p.id);primary=p.id;used++;break;
      }catch(e){if(!photoRejection(e))throw e;markRejected(p.id,'未通过主照片质量检查，请更换清晰正面照');skipped++;}
    }
    if(!primary)throw fail('所有照片均未通过质量检查，请至少更换一张清晰、光线正常的正面照片后重试',422);
    for(const p of photos){
      if(p.id===primary||db.prepare('SELECT sync_error FROM photos WHERE id=?').get(p.id).sync_error)continue;
      try{const faceId=await addCloudFace(id,decrypt(p.image));db.prepare('UPDATE photos SET face_id=?,sync_error=NULL WHERE id=?').run(faceId,p.id);used++;}
      catch(e){if(!photoRejection(e))throw e;markRejected(p.id,e.message);skipped++;}
    }
    setState(id,'active');return {used,skipped,warning:skipped?`人员已可查询，${used}张照片用于识别，${skipped}张未通过检查；可在“照片”中查看并替换。`:''};
  }
  function personValues(l,body,existing={}){
    let details=existing.details?JSON.parse(existing.details):{};if(typeof body.details==='string'){try{details={...details,...JSON.parse(body.details)};}catch{throw fail('附加信息格式不正确');}}else if(body.details&&typeof body.details==='object')details={...details,...body.details};
    for(const k of ['name','employeeNo','department','title','id','status','libraryId','photos','consent','__proto__','constructor','prototype'])delete details[k];
    const values={name:existing.name||'',employeeNo:existing.employee_no||'',department:existing.department||'',title:existing.title||'',...details};
    for(const f of l.fields){const v=body[f.key]??details[f.key]??values[f.key]??'';if(typeof v!=='string'||v.length>200)throw fail(f.label+'需为200字以内的文本');values[f.key]=v.trim();if(f.required&&!values[f.key])throw fail('请填写'+f.label);}
    for(const f of l.fields)if(!['name','employeeNo','department','title'].includes(f.key))details[f.key]=values[f.key];
    return {...values,details};
  }
  app.post('/api/people',upload.array('photos',3),write(async(req,res)=>{
    const l=getLibrary(req,req.body.libraryId,'write'),v=personValues(l,req.body);
    if(req.body.consent!=='true')throw fail('请确认人员照片已获授权');
    if(!provider.ready)throw fail('请先配置腾讯云服务',503);
    if(v.employeeNo){const existing=db.prepare('SELECT * FROM people WHERE library_id=? AND employee_no=?').get(l.id,v.employeeNo);if(existing)throw Object.assign(fail(existing.status==='active'?'该编号已建档，请打开原记录编辑':'该编号已有保留记录，请打开原记录处理，无需重复新增',409),{code:'PERSON_EXISTS',existing:publicPerson(existing)});}
    const result=await createRecord(req,l,v,await readPhotos(req.files));res.status(201).json(result);
  }));
  async function createRecord(req,l,v,buffers,link=()=>{}){
    const id='sf_'+randomUUID().replaceAll('-',''),at=now();
    transaction(()=>{db.prepare('INSERT INTO people(id,name,employee_no,department,title,status,consent_at,created_at,library_id,details) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,v.name,v.employeeNo,v.department,v.title,'pending',at,at,l.id,JSON.stringify(v.details));for(const b of buffers)savePhoto(id,b);link(id);});
    try{const result=await syncPerson(id);audit(req.session.username,'create',id);return{id,...result};}
    catch(e){audit(req.session.username,'enroll_pending',id);e.message+='；资料已保留，请打开原记录处理，无需重复新增。';e.existing=publicPerson(db.prepare('SELECT * FROM people WHERE id=?').get(id));throw e;}
  }
  federation({app,db,env,transaction,signIn,getLibrary,personValues,readPhotos,createRecord,syncPerson,savePhoto,setState,removeFromCloud,write,publicPerson});
  registerImportJobs({app,db,getLibrary,getPerson,publicPerson,personValues,readPhotos,createRecord,syncPerson,upload,write,transaction,admin,serverSource:serverImportSource({roots:env.SERVER_IMPORT_ROOTS?env.SERVER_IMPORT_ROOTS.split(path.delimiter).filter(Boolean):[path.resolve(dataDir),path.resolve(process.cwd(),'../data')]})});
  app.patch('/api/people/:id',write(async(req,res)=>{
    const p=getPerson(req.params.id,req),l=getLibrary(req,p.library_id,'write'),v=personValues(l,req.body,p);
    if(v.employeeNo&&db.prepare('SELECT id FROM people WHERE library_id=? AND employee_no=? AND id<>?').get(l.id,v.employeeNo,p.id))throw fail('本库编号已存在',409);
    db.prepare('UPDATE people SET name=?,employee_no=?,department=?,title=?,details=? WHERE id=?').run(v.name,v.employeeNo,v.department,v.title,JSON.stringify(v.details),p.id);audit(req.session.username,'edit',p.id);res.json({ok:true});
  }));
  app.post('/api/people/:id/photos',upload.array('photos',3),write(async(req,res) => {
    const p=getPerson(req.params.id,req), existing=personPhotos(p.id);
    if (req.body.consent!=='true') throw fail('请先确认新增照片已获本人授权');
    if (!req.files?.length || existing.length+req.files.length>3) throw fail('每人保留1～3张照片，请先移除多余照片');
    const buffers=await readPhotos(req.files), wasActive=p.status==='active';
    const ids=transaction(()=>{ if(wasActive)setState(p.id,'photo_pending'); return buffers.map(b=>savePhoto(p.id,b)); });
    if (wasActive) {
      for (const [i,b] of buffers.entries()) {
        try{const faceId=await addCloudFace(p.id,b);db.prepare('UPDATE photos SET face_id=? WHERE id=?').run(faceId,ids[i]);}
        catch(e){if(!photoRejection(e))throw e;markRejected(ids[i],e.message);}
      }
      setState(p.id,'active');
    }
    audit(req.session.username,'add_photos',p.id); res.status(201).json({ok:true,needsSync:!wasActive,warning:wasActive&&personPhotos(p.id).some(x=>x.sync_error)?'部分照片未通过检查，人员仍可查询；请查看照片旁的原因。':''});
  }));
  app.delete('/api/people/:id/photos/:photoId',write(async(req,res) => {
    const p=getPerson(req.params.id,req), photos=personPhotos(p.id), photo=photos.find(x=>x.id===req.params.photoId);
    if (!photo) throw fail('照片不存在',404);
    if (photos.length<=1) throw fail('至少保留一张照片，请先添加新照片再删除旧照片',409);
    if(p.status==='active'&&photo.face_id&&photos.filter(x=>x.face_id).length<=1)throw fail('至少保留一张用于识别的照片，请先添加通过检查的新照片再删除主照片',409);
    if (p.status==='active'&&!photo.sync_error) {
      if (!photo.face_id) throw fail('旧照片需要重新同步，请先停用再恢复人员',409);
      setState(p.id,'photo_pending');
      const r=await provider.call('DeleteFace',{PersonId:p.id,FaceIds:[photo.face_id]});
      if (!r.SucFaceIds?.includes(photo.face_id)) throw fail('云端未确认照片删除，请重试录入同步人员状态',502);
    }
    transaction(()=>{ db.prepare('DELETE FROM photos WHERE id=? AND person_id=?').run(photo.id,p.id); if(p.status==='active')setState(p.id,'active'); });
    audit(req.session.username,'remove_photo',p.id); res.json({ok:true});
  }));
  app.post('/api/people/:id/enable',write(async(req,res) => {
    const p=getPerson(req.params.id,req);
    if(p.status==='active')throw fail('该人员已经可以查询',409);
    if(!personPhotos(p.id).length)throw fail('请先添加至少一张人员照片');
    setState(p.id,'pending'); const result=await syncPerson(p.id,true); audit(req.session.username,'enable',p.id); res.json({ok:true,...result});
  }));
  app.post('/api/people/:id/disable',write(async(req,res) => {
    const p=getPerson(req.params.id,req); setState(p.id,'cleanup'); await removeFromCloud(p.id);
    transaction(()=>{setState(p.id,'disabled');db.prepare('UPDATE photos SET face_id=NULL WHERE person_id=?').run(p.id);});
    audit(req.session.username,'disable',p.id); res.json({ok:true});
  }));
  app.delete('/api/people/:id',write(async(req,res) => {
    const p=getPerson(req.params.id,req,'owner'); setState(p.id,'cleanup'); await removeFromCloud(p.id);
    transaction(()=>{db.prepare('DELETE FROM photos WHERE person_id=?').run(p.id);db.prepare('DELETE FROM people WHERE id=?').run(p.id);audit(req.session.username,'delete',p.id);}); res.json({ok:true});
  }));
  let searchBusy=0;
  app.post('/api/search',(req,res,next) => {
    for(const[k,v]of quotas)if(v.until<Date.now())quotas.delete(k);let q=quotas.get(req.tokenHash); if(!q){q={count:0,until:Date.now()+60e3};quotas.set(req.tokenHash,q);}
    if(++q.count>10)return res.status(429).json({error:'查询较频繁，请一分钟后重试'});
    if(searchBusy>=2)return res.status(429).json({error:'正在处理其他查询，请稍后再试'}); next();
  },upload.single('photo'),async(req,res) => {
    if(!provider.ready)throw fail('识别服务尚未配置，请联系管理员',503);
    const initial=accessibleLibraries(req).filter(l=>l.activeCount>0);
    if(!initial.length)throw fail('当前没有可用于识别的人员，请先录入人员或获得人脸库共享权限');
    if(searchBusy>=2)throw fail('正在处理其他查询，请稍后再试',429);
    const started=Date.now(); searchBusy++;
    try {
      const original = await normalize(req.file);
      const searchLibraries = async buffer => {
        const image = buffer.toString('base64');
        const candidates = [];
        // Tencent accepts at most 100 groups per search.
        for (let index = 0; index < initial.length; index += 100) {
          const result = await provider.call('SearchPersons', {
            GroupIds: initial.slice(index, index + 100).map(library => library.group_id),
            Image: image, MaxFaceNum: 2, MaxPersonNum: 10, MinFaceSize: 34, QualityControl: 0,
          });
          const faces = result.Results || [];
          if (faces.length > 1) throw Object.assign(fail('检测到多张人脸，请先框选要查询的一人', 400), { code: 'MULTIPLE_FACES' });
          if (!faces.length) throw Object.assign(fail('未检测到清晰人脸，请换一张照片或框选清晰的头部区域', 400), { code: 'NO_FACE' });
          const face = faces[0];
          if (face.RetCode === -1601) throw fail('照片未通过质量检查，请改善光线、靠近人脸并避免遮挡后重试', 422);
          if (face.RetCode && face.RetCode !== 0) throw fail('照片暂时无法识别，请换一张清晰的正面照', 422);
          candidates.push(...(face.Candidates || []));
        }
        return candidates;
      };
      let candidates, crossCheck;
      try {
        candidates = await searchLibraries(original);
      } catch (error) {
        if (!isNoFace(error.code)) throw error;
        // A second, in-memory image can suppress fine print dots and low contrast.
        const enhanced = await sharp(original).median(3).normalise().jpeg({ quality: 92 }).toBuffer();
        candidates = await searchLibraries(enhanced);
        // An enhanced-only hit is weaker evidence. Compare a second version with
        // the original detail retained, before presenting the lead for review.
        const contrastOnly = await sharp(original).normalise().jpeg({ quality: 92 }).toBuffer();
        if (enhanced.equals(contrastOnly)) throw fail('翻拍照片暂时无法可靠辨识，请框选完整头部或使用原始照片', 422);
        try {
          crossCheck = await searchLibraries(contrastOnly);
        } catch (verificationError) {
          if (!isNoFace(verificationError.code)) throw verificationError;
          throw fail('翻拍照片暂时无法可靠辨识，请框选完整头部或使用原始照片', 422);
        }
      }
      // Re-check live authorization after the network call; revoked libraries must not leak results.
      const account=db.prepare('SELECT role,status FROM users WHERE id=?').get(req.session.id);
      if(!account||account.status!=='active')throw fail('账号状态已变化，请重新登录',401);
      req.session.role=account.role;
      const current=accessibleLibraries(req),allowed=new Map(current.map(l=>[l.id,l]));
      const searched=initial.filter(l=>allowed.has(l.id)),people=new Map();
      for(const library of searched){const l=allowed.get(library.id);for(const p of db.prepare("SELECT * FROM people WHERE status='active' AND library_id=?").all(l.id)){
        people.set(p.id,{...publicPerson(p),libraryName:l.name,moduleId:l.module_id,moduleName:l.module_name,ownerName:l.display_name||l.username,fields:l.fields});
      }}
      const rank = results => {
        const unique = new Map();
        for (const candidate of results) {
          if (!unique.has(candidate.PersonId) || candidate.Score > unique.get(candidate.PersonId).Score) unique.set(candidate.PersonId, candidate);
        }
        return selectMatches([...unique.values()], people, threshold, gap);
      };
      let result = rank(candidates);
      if (crossCheck) {
        const verified = rank(crossCheck);
        if (result.status !== 'candidate' || verified.status !== 'candidate' || result.matches[0].id !== verified.matches[0].id) {
          throw fail('翻拍照片暂时无法可靠辨识，请框选完整头部或使用原始照片', 422);
        }
        result = { status: 'review', matches: [{ ...result.matches[0], score: Math.min(result.matches[0].score, verified.matches[0].score) }] };
      }
      audit(req.session.username,'search_all');
      const scopeChanged=searched.length!==initial.length||current.some(l=>l.activeCount>0&&!initial.some(old=>old.id===l.id));
      res.json({...result,processingMs:Date.now()-started,searchedLibraryCount:searched.length,searchedPersonCount:people.size,scopeChanged});
    } finally {searchBusy--;}
  });
  app.use(express.static(path.resolve(env.STATIC_DIR||'dist'),{index:'index.html'}));
  app.use('/api',(req,res)=>res.status(404).json({error:'请求的功能不存在，请刷新页面后重试'}));
  app.use((err,req,res,next) => {
    if(res.headersSent)return next(err);
    const status=err instanceof multer.MulterError?400:err.status||500;
    const message=status===500?'服务处理失败，请联系管理员':err instanceof multer.MulterError?'照片数量或大小超出限制，最多3张，每张5MB':err.message;
    res.status(status).json({error:message,...(err.existing?{existing:err.existing}:{}),...(['PERSON_EXISTS','MULTIPLE_FACES','NO_FACE'].includes(err.code)?{code:err.code}:{})});
  });
  return {app,db};
}
