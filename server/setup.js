import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
const template=readFileSync('.env.example','utf8').replace('BOOTSTRAP_ADMIN_PASSWORD=','BOOTSTRAP_ADMIN_PASSWORD='+randomBytes(18).toString('base64url')).replace('PHOTO_KEY=','PHOTO_KEY='+randomBytes(32).toString('hex'));
writeFileSync('.env',template,{flag:'wx',mode:0o600});
console.log('已生成 .env；请在服务器编辑初始化管理员密码及腾讯云配置。独立账号创建后，密码哈希保存在数据库，重启不会覆盖修改后的密码。');
