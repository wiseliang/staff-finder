# 识同事 · Staff Finder

基于 Vue 3、Node.js、SQLite 和腾讯云人脸识别的内部人员查询与管理应用。当前版本 **3.3.0**，支持员工、学生及自定义模块。

## 主要能力

- 照片查询自动搜索当前账号全部有权访问的非空人脸库，展示候选人员、所属库、模块字段和相似度评分。
- 人员完整档案、多张照片、资料编辑、照片维护、停用和恢复。
- 独立账号与自行注册；管理员按库设置只读/可写共享，用户默认隔离。
- Excel/CSV与照片批量导入，持久化任务、暂停后继续、失败重试与重复编号处理。
- 管理员直接导入服务器文件夹照片，支持名册、文件名解析，以及专业/班号等统一资料。
- 手机端照片自动压缩、合照框选一人；管理员可查看腾讯云资源包余量。

学生默认字段：姓名、学号、班级、年级、学校、专业、班号；默认姓名必填，其他资料选填，每人需有1～3张授权照片。字段以管理员配置为准。

识别结果用于人工核对；相似度评分不是身份正确的概率。仓库不包含运行密钥、登录密码、人员数据库或真实照片。

## 本地运行

需要 Node.js **22.13+** 和 npm。

```bash
npm ci
node server/setup.js
```

`setup.js`只在`.env`不存在时创建配置，生成随机初始化密码与照片密钥。在新环境编辑`.env`，配置腾讯云密钥、区域和初始管理员；`.env.example`列出完整字段。独立部署使用独立的云端库ID；复用现有服务时应直接接入API。

```bash
npm run build
npm start
```

默认入口为 http://127.0.0.1:3086/ 。开发时分别运行`npm start`和`npm run dev`。真实录入和识别需要已开通的腾讯云服务。

## 配置与部署

- `APP_BASE_PATH`默认为`/`；子路径部署例如`/staff-finder/`，构建与运行保持一致。
- `APP_ORIGIN`设置浏览器访问来源。HTTPS生产环境启用Secure Cookie；本地HTTP示例使用`COOKIE_SECURE=false`。
- `BOOTSTRAP_ADMIN_*`只用于初始化不存在的账号；已有账号密码存于数据库中的哈希记录，不会被重启覆盖。
- `PHOTO_KEY`用于现有照片解密，迁移时连同数据保留，不能随意重新生成。
- `SERVER_IMPORT_ROOTS`可开放额外服务器导入目录，Linux多个绝对根目录以冒号分隔。
- 当前服务适用于单进程部署；生产Nginx/systemd参考见[deploy/](deploy/)，模板需按目标机器调整。

源码仓库不备份人员资料；`data/`、`.env`、构建产物和本地诊断文件均已排除。本次上传不改变线上运行配置。

## 接入其他应用

公网API示例入口：`https://wiseliang.cloud/staff-finder/api/`。认证使用8小时`staff_session` Cookie，未提供API Key或Bearer认证。

Web应用默认由自身后端按用户身份调用原服务，保留库权限。Node.js可使用本仓库零依赖适配器。普通用户不能共用管理员会话，照片也需要按当前身份读取。原页面禁止iframe嵌入。

- [API接口合同](docs/API接口合同.md)（3.2兼容接口与学生字段）
- [服务器文件夹导入及3.3新增API](docs/服务器文件夹导入.md)
- [跨应用架构](docs/跨应用接入架构.md)
- [给其他Agent的接入指令](docs/Agent接入指令.md)
- [Node.js后端适配器](sdk/使用说明.md)
- [接入验证与运维](docs/接入验证与运维.md)

文档中的原项目路径仅用于有权限的同机维护；其他环境以当前checkout位置为准。原始交接包目录名以本仓库对应文件替代。

## 测试

```bash
npm test
node --test sdk/client.test.mjs
npm run build
```

需要界面验证时安装Chrome，再运行：

```bash
LOW_RESOURCE_BROWSER=1 UV_THREADPOOL_SIZE=1 VIPS_CONCURRENCY=1 npm run test:ui
```

可通过`CHROME_PATH`指定Chrome。测试使用临时数据库、合成照片和云服务替身，不向生产录入测试人员；真实准确率另需授权照片试用。

功能变更和历史验证见[版本记录](docs/版本记录.md)。
