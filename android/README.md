# 识同事 Android 1.0.0

这是使用现有服务器（本次线上为独立3.4发布版本）的独立安卓客户端，采用原生Activity/WebView承载现有Vue业务界面。账号、照片压缩、人员档案、库权限及导入流程仍以服务器为准，需要联网使用，不提供离线人脸识别。

- applicationId：cloud.wiseliang.stafffinder
- Android最低版本：8.0 / API26，需要可用且较新的系统WebView。
- compile/target SDK：35；原生Java，无第三方运行时依赖或ABI限制。
- 入口固定为https://wiseliang.cloud/staff-finder/，没有内置账号、密码、腾讯云密钥。

## 原生适配

- 系统相机Intent和私有ContentProvider输出全尺寸JPEG，再走原有压缩上传；无需应用自身CAMERA权限。
- 相册/名册通过Storage Access Framework选择，支持图片多选；文件夹递归返回用户选择目录内的图片URI，不读取整盘。
- 旧WebView的目录输入转换为多选文件。跨子目录同名文件需重新命名或用服务器文件夹导入；预检会拦截歧义。
- Excel/CSV Blob经固定目标origin的WebMessagePort交给系统“另存为”，最大10MB；不使用addJavascriptInterface。
- 返回键先关闭弹窗/返回功能页，再确认退出；优先调用前端__staffFinderAndroidBack，APK内置DOM兼容回退，不依赖服务器立即重新部署。
- CookieManager保留并flush当前用户会话，沿用服务器8小时期限，不保存密码或共享管理员会话。
- 主页面断网/HTTP/证书错误显示原生重试页，证书错误不忽略。外部网页在浏览器中打开。
- 适配系统栏、键盘边距、Android12启动屏；原生菜单提供刷新、退出登录、在浏览器打开与版本信息。
- 拍照临时文件只存应用缓存，启动时清理超过24小时的旧照。人员数据库和云密钥没有打包。

## 构建方式一：SDK工具脚本（已验证）

安装JDK17+、Python3及官方Android SDK platform35/build-tools35.0.0。在仓库根目录执行：

```bash
ANDROID_HOME=/path/to/android-sdk \
STAFF_ANDROID_SIGNING_DIR=/private/location/outside-this-repository \
python3 android/tools/build_apk.py
```

首次运行在指定私有目录生成签名密钥与signing.json。后续必须复用同一目录，才能保持APK更新签名。输出位于android/app/build/manual-release/。私有目录不能位于Git仓库内，不向普通使用者分发。

APK签名密钥与后端PHOTO_KEY用途不同，二者后续都不能随意替换。

## 构建方式二：Android Studio / Gradle

工程提供Gradle wrapper8.11.1及AGP8.9.2，对应官方API35兼容表。用Android Studio打开此目录并配置SDK，或执行：

```bash
cd android
./gradlew testDebugUnitTest assembleDebug
```

发布签名环境变量：STAFF_ANDROID_KEYSTORE、STAFF_ANDROID_STORE_PASSWORD、STAFF_ANDROID_KEY_ALIAS（默认stafffinder），及可选STAFF_ANDROID_KEY_PASSWORD。未配置时Gradle release输出未签名。

本次服务器用方式一生成发布APK，没有完成完整Gradle装配。工程保留标准Android开发方式。调试签名不能覆盖发布版；升级发布版须复用原签名并递增versionCode。

## 测试与边界

- APK：javac/D8/aapt2编译、资源打包、zipalign、v2/v3签名验证通过。
- NativePolicyTest：3项JUnit用例覆盖服务来源/路径、外部协议和导出文件名边界。
- 网页侧24项浏览器回归通过，含安卓桥接模拟、Blob文件内容、目录输入与返回逻辑；后台43项通过。
- 当前没有安卓真机或模拟器。相机、系统文件/目录选择、保存、进程重建和各厂商WebView仍需真机验证，浏览器模拟不代表真机验证。

## 维护入口

- MainActivity.java：WebView、菜单、SAF、相机及消息通道。
- CameraFileProvider.java：仅暴露授权临时拍照文件。
- UrlPolicy.java / DownloadPolicy.java：可本地测试的来源/文档边界。
- assets/native-bridge.js：目录输入兼容、Blob导出、原生界面调整。
- 仓库根src/App.vue：返回键处理。

更换服务地址须同时修改UrlPolicy和native-bridge.js的来源校验，保留HTTPS与库权限，不能只改loadUrl。

参考：[Android WebView](https://developer.android.com/develop/ui/views/layout/webapps/webview)、[目标origin消息通道](https://developer.android.com/reference/android/webkit/WebView#postWebMessage(android.webkit.WebMessage,%20android.net.Uri))、[文件选择器](https://developer.android.com/reference/android/webkit/WebChromeClient.FileChooserParams)、[AGP8.9兼容表](https://developer.android.com/build/releases/agp-8-9-0-release-notes)。Gradle wrapper许可证在jar内及gradle/wrapper/LICENSE。
