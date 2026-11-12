import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';
export default defineConfig(({mode})=>{
  const env=loadEnv(mode,process.cwd(),'');
  return {base:process.env.APP_BASE_PATH||env.APP_BASE_PATH||'/',plugins:[vue()],server:{proxy:{'/api':'http://127.0.0.1:3086'}}};
});
