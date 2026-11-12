# API接口合同（当前服务3.2.0）

本文由当前源码核对，未注明者路径均相对 `https://wiseliang.cloud/staff-finder/api`。表内JSON均为示例，ID和人员资料不是真实记录。认证统一使用后端保存的 `Cookie: staff_session=...`，没有 Authorization:Bearer 认证。

## 认证与范围

| 方法/路径 | 输入 | 返回与权限 |
|---|---|---|
| GET /health | 无 | 无需登录，`{ok:true,version:"3.2.0"}` |
| POST /login | JSON `{username,password}` | 公开user + Set-Cookie；密码不正确401，停用403 |
| POST /register | JSON `{username,password,displayName?}` | 201，创建普通用户并登录；自有私有库，不继承管理员库 |
| GET /me | Cookie | 当前公开用户 |
| POST /logout | Cookie | 删除当前会话并清Cookie |
| POST /account/password | `{currentPassword,newPassword}` | 改密，清除该用户其他会话 |
| GET /modules | Cookie | 模块数组：`id,name,fields[]` |
| GET /libraries | Cookie | 可访问库数组，含`fields,canWrite,canDelete,own,shared,count` |
| GET /search-scope | Cookie | 全库识别范围，与某个选中库无关 |
| GET /status?libraryId=... | Cookie | 该库状态、有效人数及阈值；不代表全库人数 |

`GET /libraries` 在需要时会创建该账号默认库的本地元数据；云端库通常等到首次录入时初始化。

field结构：`{key:"grade",label:"年级",required:false}`。默认员工/学生，管理员还能新增模块或改字段；动态读取，不硬编码。

范围响应示例：

```json
{"configured":true,"libraryCount":2,"accessibleLibraryCount":4,"peopleCount":120,"moduleCount":2}
```

libraryCount只计有active人员的库；accessibleLibraryCount包含空库；peopleCount只计可识别人员。

## 人脸查询

`POST /search`，Content-Type由FormData自动设置：

| 表单字段 | 内容 |
|---|---|
| photo | 一张已压缩JPEG/PNG/WebP图片，最大5MiB |

不传libraryId、GroupId或PersonId限制查询。服务根据会话搜索全部可访问非空库，最多100组/批，统一去重排序后返回。

```json
{
  "status":"candidate",
  "matches":[{
    "id":"example-person","name":"示例人员","employeeNo":"EX001",
    "department":"示例班级","title":"","status":"active",
    "libraryId":"example-library","libraryName":"示例学生库",
    "moduleId":"students","moduleName":"学生","ownerName":"示例账号",
    "details":{"grade":"一年级"},"fields":[
      {"key":"name","label":"姓名","required":true},
      {"key":"employeeNo","label":"学号","required":false},
      {"key":"grade","label":"年级","required":false}
    ],
    "photoUrl":"/staff-finder/api/people/example-person/photo",
    "photoCount":2,"recognitionPhotoCount":1,"score":96
  }],
  "processingMs":820,"searchedLibraryCount":2,"searchedPersonCount":120,"scopeChanged":false
}
```

- candidate：有超过阈值的候选。仍需核对，不等于认证通过；可能返回不止一条记录。
- review：前两条评分差距不足，需明确显示“多条相近记录，请核对”。
- none：没有可靠候选，matches为空，可更换照片或由用户选择录入。

当前阈值85，差值阈值8，最多3条达到阈值的候选；这些是当前配置，不应硬编码进新应用的业务授权逻辑。评分不是百分比或正确概率。

当前进程最多2个搜索并发，每会话每分钟最多10次搜索尝试。服务端SDK调用也受限制。无有效人员时返回400并说明先录入或获得共享，而非返回一组虚构候选。

主要照片错误：`400 {code:"MULTIPLE_FACES"}` 需用户框选一人；`400 {code:"NO_FACE"}` 需换清晰照片；质量问题通常422。并非所有云端照片错误都有code，保留error文本。

## 人员与照片

| 方法/路径 | 输入 | 权限/行为 |
|---|---|---|
| GET /people?libraryId=... | 库ID | 该库人员数组，含非active状态 |
| GET /people/:id | 人员ID | 完整档案，含来源库/模块、fields、canWrite/canDelete、createdAt/consentAt、photos[] |
| GET /people/:id/photo | 人员ID | 受保护的代表照片缩略图 |
| GET /people/:id/photos | 人员ID | `id,url,synced,message,canDelete`数组 |
| GET /people/:id/photos/:photoId/image | 人员/照片ID | 受保护的单张缩略图 |
| POST /people | multipart，见下文 | 目标库写权限；创建并同步，成功201 |
| PATCH /people/:id | JSON字段及details | 目标库写权限，只更新资料 |
| POST /people/:id/photos | multipart `consent=true,photos[]` | 写权限，补充照片，成功201；总数最多3 |
| DELETE /people/:id/photos/:photoId | 无 | 写权限；至少保留一张，且不能删除唯一用于识别的照片 |
| POST /people/:id/disable | 无 | 写权限；云端移除但保留本地资料照片 |
| POST /people/:id/enable | 无 | 写权限；恢复/重试同步，使用原人员ID |
| DELETE /people/:id | 无 | 所有者或管理员；可写共享用户不能删除整个人员 |
| GET /people/export.csv?libraryId=... | 库ID | CSV名册，不包含照片 |

完整档案photos元素：`{id,url,synced,message}`。照片接口返回缩略JPEG（最长宽240、高300以内，保持比例），不是原始大图下载。无权限的库/人员通常返回404，以避免暴露存在性。

创建人员表单：

- libraryId：必填，明确目标库。
- name：姓名必填；employeeNo/department/title按模块要求提供。
- details：自定义字段JSON字符串，例如 `{"grade":"一年级","school":"示例学校"}`。
- consent：字符串 `"true"`，来自界面明确的授权确认。
- photos：1～3张图片，重复同名表单字段，不要发成`photos[0]`。

为控制multipart字段数，SDK把4个内置字段单独提交，自定义字段放details；每个字段的文本值上限200字符。当前multipart解析器限制最多10个文本字段、单字段1024字节；details较长时可能触发限制。若新应用确需大量长字段，目标agent应先调整原服务该限制并增加验证，不假设现有接口无限接收。普通JSON上限16KiB，导入任务JSON上限5MiB。

POST /people不是通用幂等接口。无编号人员失败后盲目重发可能重复创建。409常返回`code:"PERSON_EXISTS",existing:{...}`；云端失败也可能已经保留pending人员并返回existing。优先打开原档案处理，不能按网络错误直接再新增一人。

人员状态：active可识别；disabled已停用；pending录入待处理；photo_pending照片待同步；cleanup云端待清理。搜索只使用active记录。

## 持久化导入

| 方法/路径 | 输入/响应 |
|---|---|
| GET /import-jobs?libraryId=... | 当前账号创建或管理员可见的该库最近30个任务，含分状态计数 |
| POST /import-jobs | JSON `{libraryId,name,rows}` → 201 `{id,libraryId,name,rows}` |
| GET /import-jobs/:id | 任务与完整rows，后端是执行状态的依据 |
| PATCH /import-jobs/:id | JSON `{rows:[...]}` 重新校验/更新未完成、未关联档案的行 |
| POST /import-jobs/:id/rows/:row/run | multipart `consent=true,photos[]`，执行单行 |

任务只有创建账号和管理员可访问，且仍要求目标库当前写权限。只读共享不允许打开导入任务。

创建示例：

```json
{
 "libraryId":"example-library","name":"人员名册.csv",
 "rows":[{"row":2,"values":{"name":"示例","employeeNo":"EX001"},"photoNames":["EX001.jpg"],"errors":[]}]
}
```

每任务1～1000行；row唯一且为2～1001；name最长200字符。photoNames只保存匹配信息，不代表照片已经上传。任务状态：ready/invalid/working/success/failed。返回行还含personId、existingId、message、category等；异常分类duplicate/photo/data/service/interrupted。

执行策略：

1. 从表格读取、按库fields预检并匹配照片，创建任务元数据。
2. 串行执行ready行；新行上传对应已压缩照片。不要并发调用云端写入，服务端全局互斥。
3. 用户暂停时完成当前请求后停止后续行。尚未上传照片不会自行后台执行。
4. 超时或重新打开任务先GET任务；working时轮询等待，不能同时重新新增。
5. success不重传。failed且personId存在时复用已保存档案，run可只传consent不传照片；照片不合格先维护原档案再重试。
6. failed且无personId时修正资料/重新选择照片后重试；existingId表示重复的已有档案，不会自动覆盖。
7. PATCH会跳过success/working和已经关联personId的行。修改保留档案应走人员档案接口。
8. 服务重启把working改为failed供核对；不会因旧任务把已停用/清理的人员自动恢复。

没有通用后台队列、任务取消或任务删除接口；“暂停”由客户端停止后续run实现。

## 管理与额度

| 方法/路径 | 权限与说明 |
|---|---|
| GET /admin/users | 管理员，公开用户数组 |
| PATCH /admin/users/:id | 管理员，status/role/displayName/password；重置相应会话 |
| POST /modules | 管理员，`{name,fields}` |
| PATCH /modules/:id | 管理员，模块名与字段 |
| POST /libraries | 已登录用户，`{moduleId,name}`新建自有库 |
| POST /libraries/:id/provision | 库写权限，初始化云端库 |
| GET /libraries/:id/shares | 管理员，查看共享 |
| PUT /libraries/:id/shares | 管理员，`{shares:[{userId,permission:"read"或"write"}]}`，整体替换该库共享清单 |
| GET /admin/service-check?libraryId=... | 实际按库read权限校验，虽名为admin但不是仅管理员接口；GetGroupInfo并更新本地连接状态 |
| GET /admin/quota | 仅管理员；缓存60秒的资源包余量 |
| GET /admin/quota?refresh=1 | 仅管理员；主动刷新，复用并发中的同一请求 |

额度返回 `{checkedAt,packages:[{name,total,remaining,used,free,effectiveTime,expiryTime}]}`，仅包含当前生效资源包。属于腾讯云账号总用量，可能有结算延迟。不是单个库/应用的余额，不包含现金余额；free由包名称判定。对应DescribePidOrders控制台接口，未来接口变化时会报错，不应改为显示0或猜测余额。

## 错误处理

统一常见结构：`{error,code?,existing?}`。400输入/照片；401登录过期；403管理员或来源不匹配；404无权限或不存在；409重复编号/写入忙/状态冲突；422质量；429频繁或并发限制；502云端失败；503未配置。JSON/上传超限还可能返回413或400。所有错误不必都有code。

遇401删除新应用后端保存的失效服务会话并要求重新绑定；403/404不切换管理员兜底；409先检查原档案或任务；429稍后按用户操作重试。网络中断/超时可能发生在服务已经写入之后，写操作一律先核对状态。

学生字段补充（2026-11-12）：当前学生模块额外包含专业major与班号classNo，默认选填，取值存于details。原有department/班级保留；仍按库的fields动态呈现。
