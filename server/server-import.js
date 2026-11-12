import path from'node:path';
import{readdir,realpath,stat,open,readFile}from'node:fs/promises';
import{constants}from'node:fs';
import{File}from'node:buffer';
import sharp from'sharp';
import{readTable,planImport}from'../src/import-data.js';
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const inside=(root,file)=>file===root||file.startsWith(root+path.sep);
const types={'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp'};
export function serverImportSource({roots}){
 const configured=[...new Set(roots.map(p=>path.resolve(p)))];
 async function allowed(file){const actual=await realpath(file).catch(()=>{throw fail('服务器目录或照片不存在，请检查完整路径');});const resolved=await Promise.all(configured.map(r=>realpath(r).catch(()=>null)));if(!resolved.some(r=>r&&inside(r,actual)))throw fail('路径不在已配置的服务器导入目录内，请由管理员配置 SERVER_IMPORT_ROOTS',403);return actual;}
 async function directory(input){
  if(typeof input!=='string'||!input.trim()||input.length>1000)throw fail('请填写服务器照片目录');
  const candidates=path.isAbsolute(input)?[input]:[path.resolve(input),...configured.map(r=>path.resolve(r,input)),...configured.map(r=>path.resolve(path.dirname(r),input))];
  for(const candidate of [...new Set(candidates)]){let s;try{s=await stat(candidate);}catch{continue;}if(!s.isDirectory())continue;return allowed(candidate);}
  throw fail('服务器照片目录不存在：'+input+'，请检查完整路径');
 }
 async function inventory(root){
  root=await allowed(root);const files=[];let visited=0,skipped=0;
  async function walk(dir,depth){if(depth>12)throw fail('子目录层级过深，请选择更具体的照片目录');for(const entry of await readdir(dir,{withFileTypes:true})){
   if(++visited>12000)throw fail('目录文件过多，请选择更具体的子目录');if(entry.isSymbolicLink()){skipped++;continue;}const absolute=path.join(dir,entry.name);
   if(entry.isDirectory())await walk(absolute,depth+1);else if(entry.isFile()&&types[path.extname(entry.name).toLowerCase()]){const s=await stat(absolute);files.push({name:entry.name,type:types[path.extname(entry.name).toLowerCase()],size:s.size,mtimeMs:s.mtimeMs,webkitRelativePath:path.relative(root,absolute).split(path.sep).join('/')});if(files.length>3000)throw fail('每次最多扫描3000张照片，请按子目录分批导入');}
  }}
  try{await walk(root,0);}catch(e){if(e.status)throw e;throw fail('服务器目录无法完整读取，请检查目录及子文件的读取权限');}files.sort((a,b)=>a.webkitRelativePath.localeCompare(b.webkitRelativePath,'zh-CN'));return{root,files,skipped};
 }
 function tableOf(rows,fields){return{headers:[...fields.map(f=>f.key),'photos'],rows:rows.map(r=>[...fields.map(f=>r.values[f.key]||''),(r.photoNames||[]).join(';')])};}
 function attach(plan,root){return plan.map(r=>({row:r.row,values:r.values,photoNames:r.photoNames,errors:r.errors,serverSource:{directory:root,photos:r.files.map(f=>({relativePath:f.webkitRelativePath,size:f.size,mtimeMs:f.mtimeMs}))}}));}
 function filenameRows(files,naming,defaults){
  if(!['auto','number-name','name-number','name'].includes(naming))throw fail('请选择有效的照片命名方式');const grouped=new Map();
  for(const file of files){let stem=file.name.replace(/\.[^.]*$/,'').trim().replace(/(?:[_-][1-3]|[（(][1-3][）)])$/u,'');let name='',employeeNo='';
   const first=stem.match(/^([A-Za-z]*\d{4,})[\s_-]+(.+)$/u),last=stem.match(/^(.+?)[\s_-]+([A-Za-z]*\d{4,})$/u);
   if(naming==='number-name'&&first||naming==='auto'&&first){employeeNo=first[1];name=first[2];}
   else if(naming==='name-number'&&last||naming==='auto'&&last){name=last[1];employeeNo=last[2];}
   else if((naming==='auto'||naming==='name')&&!/^\d+$/.test(stem)&&stem.length<=50)name=stem;
   else if(/^[A-Za-z]*\d{4,}$/.test(stem))employeeNo=stem;
   const key=employeeNo?'code:'+employeeNo:'file:'+path.posix.dirname(file.webkitRelativePath)+':'+stem;
   if(!grouped.has(key))grouped.set(key,{values:{...defaults,name:name.trim(),employeeNo},photoNames:[]});const row=grouped.get(key);if(row.values.name!==name.trim()&&name)row.values.name='';row.photoNames.push(file.webkitRelativePath);
  }
  return[...grouped.values()].map((r,i)=>({...r,row:i+2}));
 }
 async function preview({directory:input,roster='',naming='auto',defaults={}},fields,existing){
  const root=await directory(input),data=await inventory(root);if(!data.files.length)throw fail('该目录及子目录中没有 JPG、PNG 或 WebP 照片');let table;
  if(roster){if(typeof roster==='string'&&!['.xlsx','.csv'].includes(path.extname(roster).toLowerCase()))throw fail('服务器名册仅支持.xlsx或.csv');if(typeof roster!=='string'||path.isAbsolute(roster)||roster.includes('\\'))throw fail('名册请填写照片目录内的相对路径');const requested=path.resolve(root,roster);if(!inside(root,requested))throw fail('名册路径不能超出照片目录');const actual=await allowed(requested);if(!inside(root,actual))throw fail('名册路径不能超出照片目录');const s=await stat(actual);if(s.size>5*1024*1024)throw fail('名册最多5MB');try{table=await readTable(new File([await readFile(actual)],path.basename(actual)));}catch(e){throw fail('服务器名册无法读取：'+e.message);}
   for(const f of fields){if(['name','employeeNo'].includes(f.key)||!defaults[f.key])continue;let i=table.headers.findIndex(h=>h===f.key||h===f.label);if(i<0){i=table.headers.length;table.headers.push(f.key);}for(const row of table.rows)if(!String(row[i]??'').trim())row[i]=defaults[f.key];}
  }else{const rows=filenameRows(data.files,naming,defaults);if(rows.length>1000)throw fail('每次最多1000人，请选择更具体的子目录');table=tableOf(rows,fields);}
  const plan=planImport(table,data.files,fields,existing);if(plan.length>1000)throw fail('每次最多1000人');return{directory:root,photoCount:data.files.length,skipped:data.skipped,rows:attach(plan,root)};
 }
 async function revalidate(rows,fields,existing){
  const dirs=new Set(rows.map(r=>r.serverSource?.directory).filter(Boolean));if(dirs.size!==1)throw fail('服务器导入任务的照片目录不一致');const root=[...dirs][0],data=await inventory(root);return attach(planImport(tableOf(rows,fields),data.files,fields,existing),root).map((r,i)=>({...r,row:rows[i].row}));
 }
 async function photos(source){
  const root=await allowed(source.directory);if(!Array.isArray(source.photos)||!source.photos.length||source.photos.length>3)throw fail('服务器照片需为1～3张，请重新校验任务');const files=[];
  for(const photo of source.photos){const requested=path.resolve(root,photo.relativePath);if(!inside(root,requested))throw fail('照片路径超出任务目录',403);const actual=await allowed(requested);if(!inside(root,actual))throw fail('照片路径超出任务目录',403);
   let handle;try{handle=await open(requested,constants.O_RDONLY|constants.O_NOFOLLOW);const s=await handle.stat();if(!s.isFile()||s.size>20*1024*1024)throw fail('服务器原图需为20MB以内的普通文件');if(s.size!==photo.size||Math.abs(s.mtimeMs-photo.mtimeMs)>1)throw fail('服务器照片已变动，请重新校验任务后继续');const bytes=await handle.readFile();const buffer=await sharp(bytes,{limitInputPixels:64e6,animated:false}).rotate().resize({width:1280,height:1280,fit:'inside',withoutEnlargement:true}).jpeg({quality:82}).toBuffer();files.push({buffer,mimetype:'image/jpeg',originalname:path.basename(photo.relativePath)});
   }catch(e){if(e.status)throw e;throw fail('服务器照片无法读取或压缩，请检查文件格式及读取权限');}finally{await handle?.close();}
  }return files;
 }
 return{preview,revalidate,photos};
}
