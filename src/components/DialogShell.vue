<script setup>
import { ref, onMounted, onBeforeUnmount, useId } from 'vue';
const props=defineProps({title:String,busy:Boolean});
const emit=defineEmits(['close']);
const panel=ref(null),id=useId();
let previous,previousOverflow;
function keydown(event){
  if(event.key==='Escape'&&!props.busy){event.preventDefault();emit('close');}
  if(event.key!=='Tab')return;
  const nodes=[...panel.value.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex="0"]')].filter(el=>el.getClientRects().length);
  if(!nodes.length){event.preventDefault();panel.value.focus();return;}
  const first=nodes[0],last=nodes.at(-1);
  if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
  else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
}
onMounted(()=>{previous=document.activeElement;previousOverflow=document.body.style.overflow;document.body.style.overflow='hidden';(panel.value.querySelector('input:not([disabled])')||panel.value).focus();});
onBeforeUnmount(()=>{document.body.style.overflow=previousOverflow;previous?.focus?.();});
</script>
<template>
  <div class="modal-backdrop" @click.self="!busy&&emit('close')" @keydown="keydown">
    <section ref="panel" class="modal" role="dialog" aria-modal="true" :aria-labelledby="id" tabindex="-1">
      <div class="heading-row"><h2 :id="id">{{title}}</h2><button type="button" class="close" aria-label="关闭" :disabled="busy" @click="emit('close')">×</button></div>
      <slot />
    </section>
  </div>
</template>
