import {randomBytes,randomUUID,scryptSync,timingSafeEqual,createHash} from 'node:crypto';
const fail=(s,status=400)=>Object.assign(new Error(s),{status});
export const hashPassword=password=>{const salt=randomBytes(16).toString('hex');return salt+':'+scryptSync(password,salt,32).toString('hex');};
export function verifyPassword(password,stored){if(typeof password!=='string'||password.length>128||!/^([a-f0-9]{32}):([a-f0-9]{64})$/.test(stored||''))return false;const[salt,hex]=stored.split(':');return timingSafeEqual(scryptSync(password,salt,32),Buffer.from(hex,'hex'));}
export function accountSystem({app,db,env,publicPath,createLibraries}){
 db.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,display_name TEXT NOT NULL,password_hash TEXT NOT NULL,role TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);`);
 const username=(env.BOOTSTRAP_ADMIN_USERNAME||'admin').toLowerCase(),password=env.BOOTSTRAP_ADMIN_PASSWORD||env.ADMIN_PASSWORD;
 let root=db.prepare('SELECT * FROM users WHERE username=?').get(username);
 if(!root){if(!password||password.length<8)throw new Error('初始化管理员密码至少8位');const id=randomUUID();db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?)').run(id,username,username,hashPassword(password),'admin','active',new Date().toISOString());root=db.prepare('SELECT * FROM users WHERE id=?').get(id);}
 const publicUser=u=>({id:u.id,username:u.username,displayName:u.display_name,role:u.role,status:u.status,createdAt:u.created_at});
 const tokenHash=token=>createHash('sha256').update(token).digest('hex');
 const attempts=new Map();
 function rate(req,action,limit,period){const key=action+':'+req.ip,time=Date.now();for(const[k,v]of attempts)if(v.until<time)attempts.delete(k);let v=attempts.get(key);if(!v){v={n:0,until:time+period};attempts.set(key,v);}if(++v.n>limit)throw fail('操作较频繁，请稍后重试',429);return key;}
 app.use('/api',(req,res,next)=>{
  if(['POST','PATCH','DELETE','PUT'].includes(req.method)&&req.get('origin')&&req.get('origin')!==env.APP_ORIGIN&&req.get('origin')!==`${req.protocol}://${req.get('host')}`)return next(fail('请求来源不匹配',403));
  if(['/login','/register','/health'].includes(req.path))return next();
  const token=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('staff_session='))?.slice(14);
  db.prepare('DELETE FROM sessions WHERE expires_at<?').run(Date.now());
  const u=token&&db.prepare('SELECT users.* FROM sessions JOIN users ON sessions.user_id=users.id WHERE token_hash=? AND expires_at>?').get(tokenHash(token),Date.now());
  if(!u||u.status!=='active')return next(fail('登录已过期，请重新登录',401));
  req.session=publicUser(u);req.tokenHash=tokenHash(token);next();
 });
 const admin=(req,res,next)=>req.session.role==='admin'?next():next(fail('需要管理员权限',403));
 const signIn=(res,u)=>{const token=randomBytes(32).toString('hex'),until=Date.now()+8*3600e3;db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(tokenHash(token),u.id,until);res.cookie('staff_session',token,{httpOnly:true,sameSite:'strict',secure:env.COOKIE_SECURE!=='false',maxAge:8*3600e3,path:publicPath});return publicUser(u);};
 app.post('/api/login',(req,res)=>{
  const key=rate(req,'login',12,15*60e3),{username:input,password}=req.body||{};
  const u=typeof input==='string'&&db.prepare('SELECT * FROM users WHERE username=?').get(input.toLowerCase().trim());
  if(!u||!verifyPassword(password,u.password_hash))throw fail('用户名或密码不正确',401);
  if(u.status!=='active')throw fail('账号已被停用，请联系管理员',403);
  attempts.delete(key);res.json(signIn(res,u));
 });
 app.post('/api/register',(req,res)=>{
  rate(req,'register',8,3600e3);let {username:input,password,displayName=''}=req.body||{};
  if(typeof input!=='string'||!/^[a-zA-Z0-9_]{3,32}$/.test(input))throw fail('用户名需为3～32位字母、数字或下划线');
  if(typeof password!=='string'||password.length<8||password.length>128)throw fail('密码需要8～128位');
  if(typeof displayName!=='string'||displayName.length>40)throw fail('显示名称最多40个字');
  input=input.toLowerCase();if(db.prepare('SELECT id FROM users WHERE username=?').get(input))throw fail('该用户名已被使用',409);
  const id=randomUUID();db.exec('BEGIN');try{db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?)').run(id,input,displayName.trim()||input,hashPassword(password),'user','active',new Date().toISOString());createLibraries(id);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
  res.status(201).json(signIn(res,db.prepare('SELECT * FROM users WHERE id=?').get(id)));
 });
 app.get('/api/me',(req,res)=>res.json(req.session));
 app.post('/api/logout',(req,res)=>{db.prepare('DELETE FROM sessions WHERE token_hash=?').run(req.tokenHash);res.clearCookie('staff_session',{path:publicPath});res.json({ok:true});});
 app.post('/api/account/password',(req,res)=>{
  const u=db.prepare('SELECT * FROM users WHERE id=?').get(req.session.id),{currentPassword,newPassword}=req.body||{};
  if(!verifyPassword(currentPassword,u.password_hash))throw fail('原密码不正确');
  if(typeof newPassword!=='string'||newPassword.length<8||newPassword.length>128)throw fail('新密码需要8～128位');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(newPassword),u.id);db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash<>?').run(u.id,req.tokenHash);res.json({ok:true});
 });
 app.get('/api/admin/users',admin,(req,res)=>res.json(db.prepare('SELECT * FROM users ORDER BY created_at').all().map(publicUser)));
 app.patch('/api/admin/users/:id',admin,(req,res)=>{
  const u=db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);if(!u)throw fail('账号不存在',404);
  const {status=u.status,role=u.role,displayName=u.display_name,password}=req.body||{};
  if(!['active','disabled','deleted'].includes(status)||!['user','admin'].includes(role)||typeof displayName!=='string'||!displayName.trim()||displayName.length>40)throw fail('账号信息不正确');
  if((u.id===root.id||u.id===req.session.id)&&(status!=='active'||role!=='admin'))throw fail('不能停用或降低当前管理员权限');
  if(password!==undefined&&(typeof password!=='string'||password.length<8||password.length>128))throw fail('新密码需要8～128位');
  db.prepare('UPDATE users SET status=?,role=?,display_name=?,password_hash=? WHERE id=?').run(status,role,displayName.trim(),password?hashPassword(password):u.password_hash,u.id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);res.json({ok:true});
 });
 return {root,admin,publicUser,signIn};
}
