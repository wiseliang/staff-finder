import { defineConfig } from '@playwright/test';
import { previewBase } from './test/preview-base.js';
export default defineConfig({testDir:'./test/browser',workers:1,reporter:'list',use:{baseURL:'http://127.0.0.1:3097'+previewBase,launchOptions:{executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage',...(process.env.LOW_RESOURCE_BROWSER==='1'?['--renderer-process-limit=1','--disable-gpu','--no-proxy-server']:[])]}}});
