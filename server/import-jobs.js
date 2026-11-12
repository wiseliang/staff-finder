import{randomUUID}from'node:crypto';
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const now=()=>new Date().toISOString();
const category=message=>/编号|重复|已建档/.test(message)?'duplicate':/照片|图片|人脸|光线|遮挡/.test(message)?'photo':/缺少|请填写|超过200字/.test(message)?'data':'service';
export function registerImportJobs({app,db,getLibrary,getPerson,publicPerson,personValues,readPhotos,createRecord,syncPerson,upload,write,transaction,admin,serverSource}){
 db.exec(`CREATE TABLE IF NOT EXISTS import_jobs(id TEXT PRIMARY KEY,library_id TEXT NOT NULL,created_by TEXT NOT NULL,name TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS import_rows(job_id TEXT NOT NULL,row_no INTEGER NOT NULL,source TEXT NOT NULL,status TEXT NOT NULL,message TEXT NOT NULL DEFAULT '',category TEXT NOT NULL DEFAULT '',person_id TEXT,existing_id TEXT,PRIMARY KEY(job_id,row_no));
 CREATE INDEX IF NOT EXISTS import_jobs_library ON import_jobs(library_id,created_by);
 UPDATE import_rows SET status='failed',message='服务重启中断，继续时会核对已保留的档案',category='interrupted' WHERE status='working';`);
 const rowsOf=id=>db.prepare('SELECT * FROM import_rows WHERE job_id=? ORDER BY row_no').all(id).map(r=>({row:r.row_no,...JSON.parse(r.source),status:r.status,message:r.message,category:r.category,personId:r.person_id,existingId:r.existing_id}));
 const isServerJob=id=>!!JSON.parse(db.prepare('SELECT source FROM import_rows WHERE job_id=? ORDER BY row_no LIMIT 1').get(id)?.source||'{}').serverSource;
 function jobFor(req){const job=db.prepare('SELECT * FROM import_jobs WHERE id=?').get(req.params.id);if(!job||(job.created_by!==req.session.id&&req.session.role!=='admin'))throw fail('导入任务不存在或没有权限',404);const library=getLibrary(req,job.library_id,'write');if(isServerJob(job.id)&&req.session.role!=='admin')throw fail('服务器文件夹任务仅管理员可使用',403);return{job,library};}
 function sourceFor(input,library){
  if(!input||!Number.isInteger(input.row)||input.row<2||input.row>1001||!input.values||typeof input.values!=='object')throw fail('导入行格式不正确');
  const values={};for(const f of library.fields){const v=input.values[f.key]??'';if(typeof v!=='string'||v.length>200)throw fail('导入资料需为200字以内文本');values[f.key]=v.trim();}
  const names=input.photoNames??[],errors=input.errors??[];
  if(!Array.isArray(names)||names.length>30||names.some(v=>typeof v!=='string'||v.length>500)||!Array.isArray(errors)||errors.length>30||errors.some(v=>typeof v!=='string'||v.length>500))throw fail('照片文件名或校验信息不正确');
  return{values,photoNames:names,errors};
 }
 const touch=id=>db.prepare('UPDATE import_jobs SET updated_at=? WHERE id=?').run(now(),id);
 app.get('/api/import-jobs',(req,res)=>{const l=getLibrary(req,req.query.libraryId,'write');const jobs=db.prepare("SELECT * FROM import_jobs WHERE library_id=? AND (created_by=? OR ?='admin') ORDER BY updated_at DESC LIMIT 30").all(l.id,req.session.id,req.session.role);res.json(jobs.map(j=>({id:j.id,name:j.name,createdAt:j.created_at,updatedAt:j.updated_at,counts:db.prepare('SELECT status,COUNT(*) AS n FROM import_rows WHERE job_id=? GROUP BY status').all(j.id)})));});
 function saveJob(req,l,name,rows,trusted=false){
  if(!Array.isArray(rows)||rows.length<1||rows.length>1000||typeof name!=='string'||name.length>200)throw fail('每个导入任务需包含1～1000人');
  const seen=new Set(),sources=rows.map(r=>{const source=sourceFor(r,l);if(seen.has(r.row))throw fail('导入行号不能重复');seen.add(r.row);return{row:r.row,...source,...(trusted?{serverSource:r.serverSource}:{})};}),id=randomUUID(),at=now();
  transaction(()=>{db.prepare('INSERT INTO import_jobs VALUES(?,?,?,?,?,?)').run(id,l.id,req.session.id,name||'导入任务',at,at);for(const r of sources){const message=r.errors.join('；');db.prepare('INSERT INTO import_rows(job_id,row_no,source,status,message,category) VALUES(?,?,?,?,?,?)').run(id,r.row,JSON.stringify(r),r.errors.length?'invalid':'ready',message,message?category(message):'');}});
  return{id,libraryId:l.id,name,rows:rowsOf(id)};
 }
 const existingPeople=id=>db.prepare('SELECT id,employee_no AS employeeNo FROM people WHERE library_id=?').all(id);
 app.post('/api/import-jobs/server-scan',admin,async(req,res)=>{
  const l=getLibrary(req,req.body.libraryId,'write'),defaults={};for(const f of l.fields)if(!['name','employeeNo'].includes(f.key)){const v=req.body.defaults?.[f.key]??'';if(typeof v!=='string'||v.length>200)throw fail(f.label+'需为200字以内文本');defaults[f.key]=v.trim();}
  const scan=await serverSource.preview({...req.body,defaults},l.fields,existingPeople(l.id));
  res.status(201).json({...saveJob(req,l,'服务器目录：'+scan.directory.split('/').at(-1).slice(0,180),scan.rows,true),directory:scan.directory,photoCount:scan.photoCount,skipped:scan.skipped});
 });
 app.post('/api/import-jobs',(req,res)=>{const l=getLibrary(req,req.body.libraryId,'write');res.status(201).json(saveJob(req,l,req.body.name,req.body.rows));});
 app.get('/api/import-jobs/:id',(req,res)=>{const{job}=jobFor(req);res.json({id:job.id,libraryId:job.library_id,name:job.name,updatedAt:job.updated_at,rows:rowsOf(job.id)});});
 app.patch('/api/import-jobs/:id',async(req,res)=>{
  const{job,library}=jobFor(req),rows=req.body.rows;if(!Array.isArray(rows)||rows.length>1000)throw fail('校验记录不正确');
  let updates=rows.map(r=>{if(!r||!Number.isInteger(r.row))throw fail('导入行号不正确');const old=db.prepare('SELECT * FROM import_rows WHERE job_id=? AND row_no=?').get(job.id,r.row);if(!old)throw fail('导入行不存在',404);if(['working','success'].includes(old.status)||old.person_id)return null;const source=sourceFor(r,library);return{...r,source};}).filter(Boolean);
  if(isServerJob(job.id)){
   const previous=rowsOf(job.id),changed=new Map(updates.map(r=>[r.row,r.source])),own=new Set(previous.map(r=>r.personId).filter(Boolean));
   const combined=previous.map(r=>({...r,...(changed.get(r.row)||{}),serverSource:r.serverSource}));
   const validated=await serverSource.revalidate(combined,library.fields,existingPeople(library.id).filter(p=>!own.has(p.id))),byRow=new Map(validated.map(r=>[r.row,r]));
   updates=updates.map(r=>({...r,source:byRow.get(r.row)}));
  }
  transaction(()=>{for(const r of updates){const message=r.source.errors.join('；');db.prepare("UPDATE import_rows SET source=?,status=?,message=?,category=?,existing_id=NULL WHERE job_id=? AND row_no=? AND status NOT IN ('working','success') AND person_id IS NULL").run(JSON.stringify(r.source),r.source.errors.length?'invalid':'ready',message,message?category(message):'',job.id,r.row);}touch(job.id);});res.json({rows:rowsOf(job.id)});
 });
 app.post('/api/import-jobs/:id/rows/:row/run',upload.array('photos',3),write(async(req,res)=>{
  const{job,library}=jobFor(req),row=db.prepare('SELECT * FROM import_rows WHERE job_id=? AND row_no=?').get(job.id,Number(req.params.row));if(!row)throw fail('导入行不存在',404);
  if(req.body.consent!=='true')throw fail('请先确认本批照片已获授权');
  if(row.status==='success')return res.json({id:row.person_id,status:'success',message:row.message,reused:true});
  if(row.status==='invalid')throw fail('请先修正该行资料或照片并重新校验');
  if(row.status==='working')throw fail('该行仍在处理中，请刷新任务状态',409);
  db.prepare("UPDATE import_rows SET status='working',message='处理中',category='' WHERE job_id=? AND row_no=?").run(job.id,row.row_no);touch(job.id);
  try{
   let result;
   if(row.person_id){
    const person=getPerson(row.person_id,req);if(person.library_id!==library.id)throw fail('保留档案与任务目标库不一致',409);
    if(person.status==='active')result={id:person.id,warning:'已核对原档案，未重复录入'};
    else if(['pending','photo_pending'].includes(person.status))result={id:person.id,...await syncPerson(person.id,true)};
    else throw fail('保留档案已停用或正在清理，请先打开档案处理',409);
   }else{
    const source=JSON.parse(row.source),v=personValues(library,{...source.values,details:source.values});
    if(v.employeeNo){const existing=db.prepare('SELECT * FROM people WHERE library_id=? AND employee_no=?').get(library.id,v.employeeNo);if(existing)throw Object.assign(fail('该编号已建档，请打开原档案核对，不会覆盖已有资料',409),{existing:publicPerson(existing)});}
    const buffers=await readPhotos(source.serverSource?await serverSource.photos(source.serverSource):req.files);
    result=await createRecord(req,library,v,buffers,id=>db.prepare('UPDATE import_rows SET person_id=? WHERE job_id=? AND row_no=?').run(id,job.id,row.row_no));
   }
   db.prepare("UPDATE import_rows SET status='success',message=?,category='',existing_id=NULL WHERE job_id=? AND row_no=?").run(result.warning||'导入成功',job.id,row.row_no);touch(job.id);res.json({...result,status:'success'});
  }catch(e){
   const message=e.status&&e.status<500?e.message:e.status===502?e.message:'服务处理失败，请稍后重试并核对保留档案';
   db.prepare("UPDATE import_rows SET status='failed',message=?,category=?,existing_id=? WHERE job_id=? AND row_no=?").run(message,category(message),e.existing?.id||null,job.id,row.row_no);touch(job.id);throw e;
  }
 }));
}
