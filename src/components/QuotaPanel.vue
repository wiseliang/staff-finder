<script setup>
import{ref,computed,onMounted}from'vue';import AppIcon from'./AppIcon.vue';
const props=defineProps({api:Function});
const data=ref(null),busy=ref(false),error=ref('');
const main=computed(()=>data.value?.packages.filter(p=>/人脸搜索|人员库管理|人脸检测/.test(p.name))||[]);
const others=computed(()=>data.value?.packages.filter(p=>!main.value.includes(p))||[]);
const number=n=>n.toLocaleString('zh-CN',{maximumFractionDigits:2});
async function load(refresh=false){if(busy.value)return;busy.value=true;error.value='';try{data.value=await props.api('/admin/quota'+(refresh?'?refresh=1':''));}catch(e){error.value=e.message;}finally{busy.value=false;}}
onMounted(()=>load());
</script>
<template>
 <section class="settings-panel quota-panel" aria-labelledby="quota-heading" :aria-busy="busy">
  <div class="heading-row quota-heading"><div><h2 id="quota-heading">免费额度与资源包</h2><p class="muted">腾讯云账号总额度，包含该账号其他应用的使用。</p></div><button class="secondary compact" :disabled="busy" @click="load(true)"><AppIcon name="clock" :size="16"/>{{busy?'读取中…':'刷新额度'}}</button></div>
  <p v-if="error" class="alert error" role="alert">{{error}}{{data?'；下方保留上次读取的数据。':''}}</p>
  <p v-if="busy&&!data" class="quota-loading" role="status">正在读取腾讯云资源包余量…</p>
  <template v-if="data">
   <p class="fine quota-updated">{{error?'上次成功读取':'更新时间'}}：{{new Date(data.checkedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}}（北京时间）</p>
   <div class="quota-grid"><article v-for="(p,i) in main" :key="i" class="quota-item" :class="{low:p.remaining<=p.total*.1}"><div class="quota-item-title"><h3>{{p.name}}</h3><span class="tag">{{p.free?'免费包':'付费包'}}</span></div><p class="quota-balance"><strong>{{number(p.remaining)}}</strong><span>次剩余</span></p><div class="quota-progress" role="meter" :aria-label="p.name+'剩余次数'" :aria-valuenow="p.remaining" :aria-valuemin="0" :aria-valuemax="p.total||1"><span :style="{width:(p.total?p.remaining/p.total*100:0)+'%'}"></span></div><p class="quota-used">已用 {{number(p.used)}} / 总量 {{number(p.total)}} 次</p><p class="quota-expiry">有效期至 {{p.expiryTime}}</p><p v-if="p.remaining===0" class="quota-warning">本包已用完，请核对其他资源包或计费情况。</p><p v-else-if="p.remaining<=p.total*.1" class="quota-warning">本包余量较低。</p></article></div>
   <details v-if="others.length" class="quota-other"><summary>其他可用资源包（{{others.length}}）</summary><ul><li v-for="(p,i) in others" :key="i"><strong>{{p.name}}</strong><span>剩余 {{number(p.remaining)}} / {{number(p.total)}} 次</span><small>有效期至 {{p.expiryTime}}</small></li></ul></details>
   <p v-if="!data.packages.length" class="quota-empty">未查到当前有效的资源包，请到腾讯云控制台核对计费情况。</p>
  </template>
  <p class="fine quota-note">显示资源包剩余调用次数；免费包按有效期使用。数据以腾讯云返回为准，可能有结算延迟，不包含账户现金余额。<a href="https://console.cloud.tencent.com/aiface/source" target="_blank" rel="noopener noreferrer">腾讯云控制台 ↗</a></p>
 </section>
</template>
<style scoped>
.quota-heading{align-items:flex-start;gap:18px}.quota-heading p{margin:5px 0 0;font-size:13px}.quota-heading button{display:inline-flex;align-items:center;gap:7px;flex-shrink:0}.quota-updated{margin:16px 0}.quota-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.quota-item{border:1px solid var(--line);border-radius:10px;padding:18px;background:#f8faf7}.quota-item-title{display:flex;gap:9px;align-items:flex-start;justify-content:space-between}.quota-item h3{font-size:14px;line-height:1.6}.quota-item .tag{white-space:nowrap;font-size:10px}.quota-balance{display:flex;align-items:baseline;gap:8px;margin:18px 0 10px}.quota-balance strong{font-size:34px;line-height:1.2;color:var(--green);font-variant-numeric:tabular-nums}.quota-balance>span{font-size:12px;color:var(--muted)}.quota-progress{height:5px;border-radius:4px;background:#e0e8e1;overflow:hidden}.quota-progress>span{display:block;height:100%;background:var(--green)}.quota-used,.quota-expiry{font-size:12px;color:var(--muted);margin-top:10px}.quota-expiry{font-size:11px}.quota-item.low{background:#fffaf0;border-color:#e5d1a5}.low .quota-balance strong,.quota-warning{color:#946315}.low .quota-progress>span{background:#b28227}.quota-warning{font-size:12px;margin:10px 0 0}.quota-other{border-top:1px solid var(--line);margin-top:20px;padding-top:16px;font-size:13px}.quota-other summary{cursor:pointer;color:var(--green)}.quota-other ul{list-style:none;padding:0;margin:8px 0}.quota-other li{padding:12px 0;display:grid;gap:4px;border-bottom:1px solid var(--line)}.quota-other li span,.quota-other li small{color:var(--muted);font-size:12px}.quota-note{margin-top:18px;line-height:1.9}.quota-note a{color:var(--green);white-space:nowrap}.quota-loading,.quota-empty{padding:24px 0;color:var(--muted)}@media(max-width:1000px){.quota-grid{grid-template-columns:1fr}}@media(max-width:650px){.quota-heading{flex-wrap:wrap}.quota-heading p{font-size:12px}.quota-item{padding:16px}.quota-grid{gap:12px}.quota-updated{font-size:11px}.quota-note{font-size:11px!important}.quota-other{font-size:12px}}
</style>
