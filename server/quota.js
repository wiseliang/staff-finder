// Account-wide resource packages. Only sanitized usage fields are returned to the browser.
const invalid=()=>Object.assign(new Error('腾讯云额度数据格式异常，请稍后刷新或在控制台核对'),{status:502});
export function quotaReader(provider,{clock=()=>Date.now(),ttl=60000}={}){
 let snapshot=null,pending=null;
 return async function read({refresh=false}={}){
  if(!provider.ready)throw Object.assign(new Error('识别服务尚未配置，请管理员检查配置'),{status:503});
  if(pending)return pending;
  if(!refresh&&snapshot&&clock()-Date.parse(snapshot.checkedAt)<ttl)return snapshot;
  pending=(async()=>{
   const packages=[],pageSize=100;let received=0;
   for(let page=1;page<=100;page++){
    const r=await provider.call('DescribePidOrders',{AvailableType:0,Page:page,PageSize:pageSize});
    if(!Array.isArray(r.PidOrders)||!Number.isInteger(r.TotalCount)||r.TotalCount<0)throw invalid();
    received+=r.PidOrders.length;
    for(const p of r.PidOrders){
     const total=p.TotalNumFloat??p.TotalNum,remaining=p.RestNumFloat??p.RestNum;
     if(typeof p.Name!=='string'||![total,remaining].every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0)||remaining>total)throw invalid();
     const parse=value=>typeof value==='string'?Date.parse(value.replace(' ','T')+'+08:00'):NaN;
     const start=parse(p.EffectiveTime),end=parse(p.ExpiryTime);
     if(!Number.isFinite(start)||!Number.isFinite(end))throw invalid();
     if(start>clock()||end<clock())continue;
     packages.push({name:p.Name,total,remaining,used:total-remaining,free:/免费/.test(p.Name),effectiveTime:p.EffectiveTime,expiryTime:p.ExpiryTime});
    }
    if(received>=r.TotalCount){snapshot={packages,checkedAt:new Date(clock()).toISOString()};return snapshot;}
    if(!r.PidOrders.length)throw invalid();
   }
   throw invalid();
  })();
  try{return await pending;}finally{pending=null;}
 };
}
