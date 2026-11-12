import test from'node:test';import assert from'node:assert/strict';import{quotaReader}from'../server/quota.js';
const at=Date.parse('2026-11-12T12:00:00+08:00');
const pkg=(extra={})=>({Name:'人脸搜索-1万次免费套餐包',TotalNum:10000,RestNum:9996,EffectiveTime:'2026-11-01 00:00:00',ExpiryTime:'2026-11-30 23:59:59',OrderId:'private-order',Uin:'private-account',...extra});
test('quota reader paginates, omits expired packages and returns only usage fields',async()=>{
 const calls=[];const read=quotaReader({ready:true,async call(method,args){calls.push({method,args});return args.Page===1?{TotalCount:3,PidOrders:[pkg(),pkg({ExpiryTime:'2026-10-30 00:00:00'})]}:{TotalCount:3,PidOrders:[pkg({Name:'付费包',RestNum:0})]};}},{clock:()=>at});
 const result=await read();assert.equal(result.packages.length,2);assert.equal(result.packages[0].used,4);assert.equal(result.packages[0].free,true);assert.equal(result.packages[1].free,false);assert.equal(result.packages[1].remaining,0);assert.equal(calls.length,2);assert.equal(calls[1].args.Page,2);assert.equal(calls[0].method,'DescribePidOrders');assert.ok(!JSON.stringify(result).includes('private-'));
});
test('quota requests share in-flight work, cache briefly, and allow explicit refresh',async()=>{
 let time=at,calls=0;const read=quotaReader({ready:true,async call(){calls++;await new Promise(r=>setTimeout(r,5));return{TotalCount:1,PidOrders:[pkg()]};}},{clock:()=>time});
 await Promise.all([read(),read({refresh:true})]);assert.equal(calls,1);await read();assert.equal(calls,1);await read({refresh:true});assert.equal(calls,2);time+=61000;await read();assert.equal(calls,3);
});
test('quota failures never become a successful zero balance and can be retried',async()=>{
 let failed=true;const read=quotaReader({ready:true,async call(){if(failed)throw Object.assign(new Error('权限不足'),{status:502});return{TotalCount:0,PidOrders:[]};}},{clock:()=>at});await assert.rejects(read(),/权限不足/);failed=false;assert.deepEqual((await read()).packages,[]);
 for(const response of [{},{TotalCount:1,PidOrders:[pkg({RestNum:null})]},{TotalCount:1,PidOrders:[pkg({RestNum:-1})]},{TotalCount:1,PidOrders:[pkg({ExpiryTime:'bad'})]},{TotalCount:2,PidOrders:[]}]){await assert.rejects(quotaReader({ready:true,call:async()=>response},{clock:()=>at})(),/格式异常/);}
 await assert.rejects(quotaReader({ready:false})(),e=>e.status===503);
});
