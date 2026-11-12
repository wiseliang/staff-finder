// Resize on the user's device so original photos do not consume server bandwidth.
export async function preparePhoto(file) {
  if(!file || !['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('请选择 JPG、PNG 或 WebP 照片');
  if(file.size>20*1024*1024)throw new Error('原图不能超过20MB，请先缩小照片');
  const url=URL.createObjectURL(file), image=new Image();
  try {
    await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error('照片无法读取，请换一张图片'));image.src=url;});
    if(!image.naturalWidth||!image.naturalHeight||image.naturalWidth*image.naturalHeight>64e6)throw new Error('图片尺寸过大，请先缩小照片');
    const scale=Math.min(1,1280/Math.max(image.naturalWidth,image.naturalHeight));
    const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
    const context=canvas.getContext('2d');if(!context)throw new Error('当前浏览器无法处理照片，请换用系统浏览器');
    context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(image,0,0,canvas.width,canvas.height);
    const encode=q=>new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('照片压缩失败，请换一张照片')),'image/jpeg',q));
    let blob=await encode(.82);
    if(blob.size>700*1024)blob=await encode(.72);
    canvas.width=1;canvas.height=1;
    // Keep a small original JPEG when recompression would make it larger.
    if(file.type==='image/jpeg'&&scale===1&&file.size<=blob.size&&file.size<=700*1024)return file;
    if(blob.size>5*1024*1024)throw new Error('压缩后的照片仍过大，请先裁出单人照片');
    return new File([blob],file.name.replace(/\.[^.]*$/,'')+'.jpg',{type:'image/jpeg',lastModified:file.lastModified});
  } finally {image.src='';URL.revokeObjectURL(url);}
}
export function formatSize(bytes){return bytes<1024*1024?`${Math.round(bytes/1024)} KB`:`${(bytes/1024/1024).toFixed(1)} MB`;}
export function uploadForm(url,body,onProgress,onUploaded){
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest();xhr.open('POST',url);xhr.timeout=120000;
    xhr.upload.onprogress=e=>{if(e.lengthComputable)onProgress(Math.round(e.loaded/e.total*100));};
    xhr.upload.onload=onUploaded;
    xhr.onerror=()=>reject(new Error('网络连接中断，请检查网络后重试'));
    xhr.ontimeout=()=>reject(new Error('处理超时，请稍后查询人员列表确认录入状态，再决定是否重试'));
    xhr.onabort=()=>reject(new Error('上传已取消'));
    xhr.onload=()=>{let data;try{data=JSON.parse(xhr.responseText);}catch{data={error:'服务暂时不可用，请稍后重试'};}if(xhr.status<200||xhr.status>=300)reject(Object.assign(new Error(data.error||'上传未完成'),{status:xhr.status,existing:data.existing,code:data.code}));else resolve(data);};
    xhr.send(body);
  });
}
