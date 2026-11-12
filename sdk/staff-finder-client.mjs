/** Node.js 22+ backend adapter for the existing 识同事 3.2 service. No dependencies. */
export class StaffFinderError extends Error {
  constructor(message,{status=0,code,existing,mayHaveCommitted=false,cause}={}){super(message,{cause});this.name='StaffFinderError';Object.assign(this,{status,code,existing,mayHaveCommitted});}
}
const part=value=>encodeURIComponent(String(value));
const builtin=['name','employeeNo','department','title'];
function checkPhoto(file){if(!(file instanceof Blob)||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024||file.size===0)throw new Error('请提供5MB以内的已压缩 JPG/PNG/WebP Blob/File');}
function photosForm(files,consent){if(consent!==true)throw new Error('保存照片前需要明确确认授权');if(!Array.isArray(files)||files.length>3)throw new Error('每人最多3张照片');const form=new FormData();form.append('consent','true');for(const [i,file]of files.entries()){checkPhoto(file);form.append('photos',file,file.name||`photo-${i+1}.${file.type==='image/png'?'png':file.type==='image/webp'?'webp':'jpg'}`);}return form;}
function personBody(values){const body={details:Object.fromEntries(Object.entries(values).filter(([key])=>!builtin.includes(key)))};for(const key of builtin)if(values[key]!==undefined)body[key]=values[key];return body;}
export class StaffFinderClient {
  constructor({baseURL='https://wiseliang.cloud/staff-finder/api/',fetchImpl=globalThis.fetch}={}){
    this.base=new URL(baseURL);if(this.base.search||this.base.hash||this.base.username||this.base.password)throw new Error('baseURL 不应包含凭证、查询参数或片段');
    if(!this.base.pathname.endsWith('/'))this.base.pathname+='/';
    if(this.base.protocol!=='https:'&&!(this.base.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(this.base.hostname)))throw new Error('远端请使用HTTPS，HTTP仅用于本机回环地址');this.fetch=fetchImpl;
  }
  _url(path){if(typeof path!=='string'||!path.startsWith('/')||path.startsWith('//')||path.includes('\\')||path.includes('#'))throw new Error('只接受本服务的相对API路径');const url=new URL(path.slice(1),this.base);if(url.origin!==this.base.origin||!url.pathname.startsWith(this.base.pathname))throw new Error('API路径超出服务范围');return url;}
  async _request(session,path,{method='GET',body,binary=false,timeoutMs=method==='GET'?30000:120000}={}){
    const headers={Accept:binary?'image/*':'application/json'};
    if(session){if(!/^staff_session=[a-f0-9]{64}$/i.test(session.cookie||''))throw new Error('会话格式不正确');headers.Cookie=session.cookie;}
    let payload=body;if(body!==undefined&&!(body instanceof FormData)){payload=JSON.stringify(body);headers['Content-Type']='application/json';}
    let response;try{response=await this.fetch(this._url(path),{method,headers,body:payload,redirect:'error',signal:AbortSignal.timeout(timeoutMs)});}catch(cause){throw new StaffFinderError('连接或等待超时；写入操作请先核对档案/任务状态',{mayHaveCommitted:method!=='GET',cause});}
    if(!response.ok){const data=await response.json().catch(()=>({}));throw new StaffFinderError(data.error||`服务请求失败（${response.status}）`,{status:response.status,code:data.code,existing:data.existing,mayHaveCommitted:method!=='GET'&&response.status>=500});}
    const data=binary?{bytes:Buffer.from(await response.arrayBuffer()),contentType:response.headers.get('content-type')||'application/octet-stream'}:await response.json();return{data,response};
  }
  async request(session,path,options){return(await this._request(session,path,options)).data;}
  health(){return this.request(null,'/health');}
  async login(username,password){
    const{data:user,response}=await this._request(null,'/login',{method:'POST',body:{username,password}});
    const cookies=response.headers.getSetCookie?.()||[response.headers.get('set-cookie')||''];const line=cookies.find(v=>/^staff_session=/.test(v))||'';
    const cookie=line.match(/^staff_session=[a-f0-9]{64}/i)?.[0];if(!cookie)throw new Error('服务未返回预期会话Cookie');
    const seconds=Number(line.match(/Max-Age=(\d+)/i)?.[1]||28800);
    return{user,session:{cookie,expiresAt:new Date(Date.now()+seconds*1000).toISOString()}};
  }
  me(session){return this.request(session,'/me');}
  logout(session){return this.request(session,'/logout',{method:'POST'});}
  modules(session){return this.request(session,'/modules');}
  libraries(session){return this.request(session,'/libraries');}
  searchScope(session){return this.request(session,'/search-scope');}
  search(session,photo){checkPhoto(photo);const form=new FormData();form.append('photo',photo,photo.name||'query.jpg');return this.request(session,'/search',{method:'POST',body:form});}
  people(session,libraryId){return this.request(session,'/people?libraryId='+part(libraryId));}
  profile(session,id){return this.request(session,'/people/'+part(id));}
  async photo(session,photoUrl){const url=new URL(photoUrl,this.base);const prefix=this.base.pathname+'people/';if(url.origin!==this.base.origin||url.search||url.hash||!url.pathname.startsWith(prefix)||!/^people\/[^/]+\/(?:photo|photos\/[^/]+\/image)$/.test(url.pathname.slice(this.base.pathname.length)))throw new Error('照片URL不是本服务的受保护图片地址');return this.request(session,'/'+url.pathname.slice(this.base.pathname.length),{binary:true});}
  createPerson(session,{libraryId,values,photos,consent}){
    if(!photos?.length)throw new Error('至少需要一张人员照片');const form=photosForm(photos,consent);form.append('libraryId',libraryId);for(const key of builtin)if(values[key]!==undefined)form.append(key,values[key]);
    const details=JSON.stringify(Object.fromEntries(Object.entries(values).filter(([key])=>!builtin.includes(key))));if(Buffer.byteLength(details)>1024)throw new Error('现有上传接口单个文本字段上限1KB，details需缩短；长字段需先扩展原服务并验证');form.append('details',details);return this.request(session,'/people',{method:'POST',body:form});
  }
  updatePerson(session,id,values){return this.request(session,'/people/'+part(id),{method:'PATCH',body:personBody(values)});}
  photos(session,id){return this.request(session,'/people/'+part(id)+'/photos');}
  addPhotos(session,id,{photos,consent}){if(!photos?.length)throw new Error('至少需要一张人员照片');return this.request(session,'/people/'+part(id)+'/photos',{method:'POST',body:photosForm(photos,consent)});}
  disable(session,id){return this.request(session,'/people/'+part(id)+'/disable',{method:'POST'});}
  enable(session,id){return this.request(session,'/people/'+part(id)+'/enable',{method:'POST'});}
  quota(session,{refresh=false}={}){return this.request(session,'/admin/quota'+(refresh?'?refresh=1':''));}
  importJobs(session,libraryId){return this.request(session,'/import-jobs?libraryId='+part(libraryId));}
  importJob(session,id){return this.request(session,'/import-jobs/'+part(id));}
  createImportJob(session,{libraryId,name,rows}){return this.request(session,'/import-jobs',{method:'POST',body:{libraryId,name,rows}});}
  revalidateImportJob(session,id,rows){return this.request(session,'/import-jobs/'+part(id),{method:'PATCH',body:{rows}});}
  runImportRow(session,id,row,{photos=[],consent}){if(!Number.isInteger(row)||row<2||row>1001)throw new Error('导入行号应为2～1001');return this.request(session,'/import-jobs/'+part(id)+'/rows/'+row+'/run',{method:'POST',body:photosForm(photos,consent)});}
}
