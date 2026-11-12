import { readFileSync } from 'node:fs';
export const previewBase=readFileSync((process.env.PREVIEW_DIST||'dist')+'/index.html','utf8').match(/src="([^\"]*?)assets\//)?.[1]||'/';
