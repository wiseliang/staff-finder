package cloud.wiseliang.stafffinder;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.ProgressDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.PopupMenu;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final int PICK_FILES = 101, CAPTURE = 102, PICK_TREE = 103, SAVE_FILE = 104;
    private static final int GREEN = Color.rgb(23, 59, 50), PAPER = Color.rgb(243, 245, 242);
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private WebView web;
    private LinearLayout root;
    private ProgressBar progress;
    private LinearLayout messagePanel;
    private TextView messageText;
    private Button retry;
    private ValueCallback<Uri[]> fileCallback;
    private boolean failed, destroyed;
    private File cameraFile;
    private Uri cameraUri;
    private byte[] pendingDownload;
    private String pendingDownloadName;
    private WebMessagePort messagePort;
    private final Runnable pageTimeout = () -> { if (!destroyed && progress.getVisibility() == View.VISIBLE) { failed = true; web.stopLoading(); showError("连接超时，请检查网络后重试"); } };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        else getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        root = new LinearLayout(this) { @Override protected void onDraw(android.graphics.Canvas canvas) { super.onDraw(canvas); android.graphics.Paint paint = new android.graphics.Paint(); paint.setColor(GREEN); canvas.drawRect(0, 0, getWidth(), getPaddingTop(), paint); } }; root.setWillNotDraw(false); root.setOrientation(LinearLayout.VERTICAL); root.setBackgroundColor(PAPER);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
                root.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            } else root.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        LinearLayout bar = new LinearLayout(this); bar.setGravity(Gravity.CENTER_VERTICAL); bar.setBackgroundColor(GREEN); bar.setPadding(dp(18), 0, dp(4), 0);
        TextView title = new TextView(this); title.setText("识同事"); title.setTextSize(18); title.setTextColor(Color.WHITE); title.setTypeface(null, Typeface.BOLD);
        bar.addView(title, new LinearLayout.LayoutParams(0, dp(52), 1)); title.setGravity(Gravity.CENTER_VERTICAL);
        Button more = new Button(this); more.setText("⋮"); more.setTextSize(26); more.setTextColor(Color.WHITE); more.setBackgroundColor(Color.TRANSPARENT); more.setContentDescription("更多菜单"); more.setOnClickListener(v -> showMenu(more));
        bar.addView(more, new LinearLayout.LayoutParams(dp(48), dp(48))); root.addView(bar);
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal); progress.setMax(100); root.addView(progress, new LinearLayout.LayoutParams(-1, dp(3)));
        FrameLayout content = new FrameLayout(this); root.addView(content, new LinearLayout.LayoutParams(-1, 0, 1));
        web = new WebView(this); content.addView(web, new FrameLayout.LayoutParams(-1, -1));
        messagePanel = new LinearLayout(this); messagePanel.setOrientation(LinearLayout.VERTICAL); messagePanel.setGravity(Gravity.CENTER); messagePanel.setPadding(dp(28), dp(24), dp(28), dp(24)); messagePanel.setBackgroundColor(PAPER);
        TextView logo = new TextView(this); logo.setText("识同事"); logo.setTextSize(28); logo.setTextColor(GREEN); logo.setTypeface(null, Typeface.BOLD); messagePanel.addView(logo);
        messageText = new TextView(this); messageText.setText("正在连接人员查询服务…"); messageText.setTextColor(GREEN); messageText.setTextSize(15); messageText.setGravity(Gravity.CENTER); messageText.setPadding(0, dp(20), 0, dp(20)); messagePanel.addView(messageText);
        retry = new Button(this); retry.setText("重新连接"); retry.setVisibility(View.GONE); retry.setOnClickListener(v -> loadHome()); messagePanel.addView(retry);
        content.addView(messagePanel, new FrameLayout.LayoutParams(-1, -1)); setContentView(root);
        configureWebView(); cleanOldCameraFiles();
        if (Build.VERSION.SDK_INT >= 33) Api33.register(this);
        loadHome();
    }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private void toast(String text) { if (!destroyed) Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }
    private void configureWebView() {
        WebSettings settings = web.getSettings(); settings.setJavaScriptEnabled(true); settings.setDomStorageEnabled(true); settings.setAllowFileAccess(false); settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW); settings.setCacheMode(WebSettings.LOAD_NO_CACHE); settings.setSupportMultipleWindows(false); settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setUserAgentString(settings.getUserAgentString() + " StaffFinderAndroid/" + BuildConfig.VERSION_NAME);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG); CookieManager.getInstance().setAcceptCookie(true); CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setSaveEnabled(false); web.setBackgroundColor(PAPER);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (UrlPolicy.isInternal(request.getUrl().toString())) return false;
                if (request.isForMainFrame() && request.hasGesture() && UrlPolicy.isExternalWeb(request.getUrl().toString())) openBrowser(request.getUrl().toString());
                return true;
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                closePort(); failed = false; progress.setVisibility(View.VISIBLE); handler.removeCallbacks(pageTimeout); handler.postDelayed(pageTimeout, 45000);
                if (!UrlPolicy.isInternal(url)) { view.stopLoading(); showError("页面地址不属于当前服务"); }
            }
            @Override public void onPageFinished(WebView view, String url) {
                handler.removeCallbacks(pageTimeout); progress.setVisibility(View.GONE); CookieManager.getInstance().flush();
                if (!failed && UrlPolicy.isInternal(url)) { messagePanel.setVisibility(View.GONE); connectBridge(); handler.postDelayed(() -> { if (!destroyed && !failed) web.evaluateJavascript("(function(){var a=document.getElementById('app');return a?a.childElementCount:-1;})()", count -> { if ("0".equals(count)) { failed=true; showError("页面组件未加载，请检查网络或更新系统WebView后重试"); } }); },5000); }
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) { if (request.isForMainFrame()) { failed = true; showError("网络暂时无法连接，请检查网络后重试"); } }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) { if (request.isForMainFrame()) { failed = true; showError("服务暂时不可用（" + response.getStatusCode() + "），请稍后重试"); } }
            @Override public void onReceivedSslError(WebView view, SslErrorHandler ssl, SslError error) { ssl.cancel(); failed = true; showError("服务证书验证失败，请检查手机时间或稍后重试"); }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView view, int value) { progress.setProgress(value); }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                cancelChooser(); fileCallback = callback;
                web.evaluateJavascript("JSON.stringify(window.__staffNativeBridge ? window.__staffNativeBridge.chooser : {})", result -> {
                    try { String decoded = new org.json.JSONTokener(result).nextValue().toString(); JSONObject info = new JSONObject(decoded);
                        if (params.getMode() == 2 || info.optBoolean("directory")) pickTree();
                        else if (params.isCaptureEnabled() || info.optBoolean("capture")) takePicture();
                        else pickFiles(params.getAcceptTypes(), params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE || info.optBoolean("multiple"));
                    } catch (Exception ignored) { pickFiles(params.getAcceptTypes(), params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE); }
                }); return true;
            }
            @Override public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setTitle("识同事").setMessage(message).setPositiveButton("确认", (d,w) -> result.confirm()).setNegativeButton("取消", (d,w) -> result.cancel()).setOnCancelListener(d -> result.cancel()).show(); return true;
            }
            @Override public boolean onJsAlert(WebView view, String url, String message, JsResult result) { new AlertDialog.Builder(MainActivity.this).setTitle("识同事").setMessage(message).setPositiveButton("知道了", (d,w) -> result.confirm()).setOnCancelListener(d -> result.confirm()).show(); return true; }
            @Override public void onPermissionRequest(PermissionRequest request) { request.deny(); }
        });
        web.setDownloadListener((url, agent, disposition, mime, length) -> {
            if (url.startsWith("blob:") && UrlPolicy.isInternal(web.getUrl())) web.evaluateJavascript("window.__staffNativeBridge && window.__staffNativeBridge.download(" + JSONObject.quote(url) + ",'导出文件.csv')", null);
            else toast("请使用页面内的模板或导出按钮保存文件");
        });
    }
    private void loadHome() { failed = false; messagePanel.setVisibility(View.VISIBLE); messageText.setText("正在连接人员查询服务…"); retry.setVisibility(View.GONE); web.loadUrl(UrlPolicy.START_URL); }
    private void showError(String message) { progress.setVisibility(View.GONE); messagePanel.setVisibility(View.VISIBLE); messageText.setText(message); retry.setVisibility(View.VISIBLE); handler.removeCallbacks(pageTimeout); }
    private void openBrowser(String url) { try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (ActivityNotFoundException ignored) { toast("没有可用的浏览器"); } }
    private void closePort() { if (messagePort != null) { messagePort.close(); messagePort = null; } }
    private void connectBridge() {
        if (!UrlPolicy.isInternal(web.getUrl())) return;
        try (InputStream input = getAssets().open("native-bridge.js")) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream(); byte[] buffer = new byte[4096]; int n; while ((n = input.read(buffer)) != -1) bytes.write(buffer, 0, n);
            web.evaluateJavascript(new String(bytes.toByteArray(), StandardCharsets.UTF_8), ignored -> {
                if (destroyed || !UrlPolicy.isInternal(web.getUrl())) return;
                WebMessagePort[] ports = web.createWebMessageChannel(); messagePort = ports[0];
                messagePort.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                    @Override public void onMessage(WebMessagePort port, WebMessage message) {
                        if (!UrlPolicy.isInternal(web.getUrl()) || destroyed) return;
                        String raw = message.getData(); if (raw == null || raw.length() > 15000000) { toast("导出文件过大，请分批导出"); return; }
                        try { JSONObject payload = new JSONObject(raw); if ("download".equals(payload.optString("type"))) saveDownload(payload); }
                        catch (Exception ignored) { toast("文件保存请求无法读取，请重新导出"); }
                    }
                });
                web.postWebMessage(new WebMessage("staff-finder-port-v1", new WebMessagePort[]{ports[1]}), Uri.parse(UrlPolicy.ORIGIN));
            });
        } catch (Exception ignored) { toast("原生文件通道启动失败，请重新打开App"); }
    }
    private void pickFiles(String[] accepts, boolean multiple) {
        String joined = String.join(",", accepts).toLowerCase(Locale.ROOT); boolean images = joined.contains("image/");
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(images ? "image/*" : "*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        intent.putExtra(Intent.EXTRA_MIME_TYPES, images ? new String[]{"image/jpeg","image/png","image/webp"} : new String[]{"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","text/csv","text/comma-separated-values","application/csv","text/plain","application/octet-stream"});
        try { startActivityForResult(intent, PICK_FILES); } catch (ActivityNotFoundException e) { cancelChooser(); toast("没有可用的系统文件选择器"); }
    }
    private void pickTree() { try { startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION), PICK_TREE); } catch (ActivityNotFoundException e) { cancelChooser(); toast("系统不支持文件夹选择，请使用多选照片"); } }
    private void takePicture() {
        try {
            File folder = new File(getCacheDir(), "camera"); if (!folder.exists() && !folder.mkdirs()) throw new IllegalStateException();
            cameraFile = new File(folder, "capture_" + UUID.randomUUID() + ".jpg"); if (!cameraFile.createNewFile()) throw new IllegalStateException();
            cameraUri = new Uri.Builder().scheme("content").authority(getPackageName() + ".camera").appendPath(cameraFile.getName()).build();
            Intent capture = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, cameraUri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            capture.setClipData(ClipData.newRawUri("照片", cameraUri));
            if (capture.resolveActivity(getPackageManager()) == null) { cameraFile.delete(); cameraFile = null; toast("没有可用相机，请从相册选图"); pickFiles(new String[]{"image/*"}, false); return; }
            for (ResolveInfo info : getPackageManager().queryIntentActivities(capture, 0)) grantUriPermission(info.activityInfo.packageName, cameraUri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            startActivityForResult(capture, CAPTURE);
        } catch (Exception e) { cancelChooser(); toast("无法启动相机，请从相册选图"); }
    }
    private void saveDownload(JSONObject payload) {
        if (pendingDownload != null) { toast("请先完成当前文件保存"); return; }
        try {
            String name = DownloadPolicy.safeName(payload.optString("name", "导出文件.csv")); String encoded = payload.getString("data");
            if (encoded.length() > ((DownloadPolicy.MAX_BYTES + 2) / 3) * 4) throw new IllegalArgumentException("文件超过10MB，请分批导出");
            byte[] data = android.util.Base64.decode(encoded, android.util.Base64.DEFAULT); if (data.length > DownloadPolicy.MAX_BYTES) throw new IllegalArgumentException("文件超过10MB");
            pendingDownload = data; pendingDownloadName = name;
            startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(DownloadPolicy.mime(name)).putExtra(Intent.EXTRA_TITLE, name), SAVE_FILE);
        } catch (Exception e) { pendingDownload = null; pendingDownloadName = null; toast(e instanceof IllegalArgumentException ? e.getMessage() : "无法打开文件保存窗口"); }
    }
    private void cancelChooser() { if (fileCallback != null) { fileCallback.onReceiveValue(null); fileCallback = null; } }
    private void finishChooser(List<Uri> uris) { ValueCallback<Uri[]> callback = fileCallback; fileCallback = null; if (callback != null) callback.onReceiveValue(uris == null || uris.isEmpty() ? null : uris.toArray(new Uri[0])); }
    private boolean validPickedUri(Uri uri) { return uri != null && "content".equals(uri.getScheme()) && !getPackageName().concat(".camera").equals(uri.getAuthority()); }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == SAVE_FILE) {
            final byte[] bytes = pendingDownload; pendingDownload = null; pendingDownloadName = null;
            if (result != RESULT_OK || data == null || !validPickedUri(data.getData()) || bytes == null) return;
            final Uri destination = data.getData(); io.execute(() -> { try (OutputStream output = getContentResolver().openOutputStream(destination, "wt")) { if (output == null) throw new IllegalStateException(); output.write(bytes); handler.post(() -> toast("文件已保存")); } catch (Exception e) { handler.post(() -> toast("保存失败，请检查目标位置后重试")); } }); return;
        }
        if (request == CAPTURE) {
            if (cameraUri != null) revokeUriPermission(cameraUri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            List<Uri> uris = new ArrayList<>(); if (result == RESULT_OK && cameraFile != null && cameraFile.length() > 0) uris.add(cameraUri); else if (cameraFile != null) cameraFile.delete();
            finishChooser(uris); cameraUri = null; cameraFile = null; return;
        }
        if (request == PICK_FILES) {
            List<Uri> uris = new ArrayList<>(); if (result == RESULT_OK && data != null) {
                ClipData clips = data.getClipData(); if (clips != null) for (int i = 0; i < Math.min(clips.getItemCount(),3000); i++) { Uri u = clips.getItemAt(i).getUri(); if (validPickedUri(u)) uris.add(u); }
                else if (validPickedUri(data.getData())) uris.add(data.getData());
            } finishChooser(uris); return;
        }
        if (request == PICK_TREE) {
            if (result != RESULT_OK || data == null || !validPickedUri(data.getData())) { cancelChooser(); return; }
            final Uri tree = data.getData(); try { getContentResolver().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION & data.getFlags()); } catch (Exception ignored) {}
            ProgressDialog dialog = ProgressDialog.show(this, "读取照片文件夹", "正在查找 JPG、PNG 和 WebP 照片…", true, false);
            io.execute(() -> { List<Uri> uris = new ArrayList<>(); String error = null; try { scanTree(tree, DocumentsContract.getTreeDocumentId(tree), uris, 0, new int[]{0}); } catch (Exception e) { error = "文件夹读取失败或照片过多，请选择更具体的子目录"; } final String message = error;
                handler.post(() -> { if (destroyed) return; dialog.dismiss(); if (message != null) { toast(message); cancelChooser(); } else { if (uris.isEmpty()) toast("没有找到支持的照片"); finishChooser(uris); } });
            });
        }
    }
    private void scanTree(Uri tree, String id, List<Uri> result, int depth, int[] visited) throws Exception {
        if (depth > 12) throw new IllegalArgumentException();
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, id);
        try (Cursor cursor = getContentResolver().query(children, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE}, null, null, null)) {
            if (cursor == null) throw new IllegalStateException(); while (cursor.moveToNext()) {
                if (++visited[0] > 12000 || result.size() >= 3000) throw new IllegalArgumentException();
                String childId = cursor.getString(0), name = cursor.getString(1).toLowerCase(Locale.ROOT), mime = cursor.getString(2);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) scanTree(tree, childId, result, depth + 1, visited);
                else if (name.endsWith(".jpg") || name.endsWith(".jpeg") || name.endsWith(".png") || name.endsWith(".webp")) result.add(DocumentsContract.buildDocumentUriUsingTree(tree, childId));
            }
        }
    }
    private void showMenu(View anchor) {
        PopupMenu menu = new PopupMenu(this, anchor);
        menu.getMenu().add(0,1,0,"刷新页面"); menu.getMenu().add(0,2,1,"退出登录"); menu.getMenu().add(0,3,2,"在浏览器打开"); menu.getMenu().add(0,4,3,"关于识同事");
        menu.setOnMenuItemClickListener(item -> {
            switch (item.getItemId()) {
                case 1: new AlertDialog.Builder(this).setTitle("刷新页面？").setMessage("未保存的表单需要重新填写；导入任务已完成的进度会保留。").setPositiveButton("刷新",(d,w)->loadHome()).setNegativeButton("取消",null).show(); break;
                case 2: web.evaluateJavascript("(()=>{const b=document.querySelector('.mobile-logout');if(!b)return 'none';if(b.disabled)return 'busy';b.click();return 'ok';})()", r->{if("\"none\"".equals(r))toast("当前尚未登录");else if("\"busy\"".equals(r))toast("正在处理请求，请稍后退出");}); break;
                case 3: openBrowser(UrlPolicy.START_URL); break;
                case 4: new AlertDialog.Builder(this).setTitle("识同事 " + BuildConfig.VERSION_NAME).setMessage("内部人员查询\n\n与网页版共用账号、人脸库和权限。需要联网使用，登录会话有效期沿用服务器设置。\n\nwiseliang.cloud").setPositiveButton("知道了",null).show(); break;
            } return true;
        }); menu.show();
    }
    private void handleBack() {
        if (messagePanel.getVisibility() == View.VISIBLE) { confirmExit(); return; }
        web.evaluateJavascript("typeof window.__staffFinderAndroidBack === 'function' ? window.__staffFinderAndroidBack() : false", handled -> {
            if (destroyed || "true".equals(handled)) return;
            if (web.canGoBack()) { android.webkit.WebBackForwardList history = web.copyBackForwardList(); int previous = history.getCurrentIndex() - 1; if (previous >= 0 && UrlPolicy.isInternal(history.getItemAtIndex(previous).getUrl())) { web.goBack(); return; } }
            confirmExit();
        });
    }
    private void confirmExit() { new AlertDialog.Builder(this).setTitle("退出识同事？").setMessage("已保存的资料和导入任务进度会保留。").setPositiveButton("退出",(d,w)->finish()).setNegativeButton("继续使用",null).show(); }
    @Override public void onBackPressed() { handleBack(); }
    @Override protected void onPause() { CookieManager.getInstance().flush(); web.onPause(); super.onPause(); }
    @Override protected void onResume() { super.onResume(); if (web != null) web.onResume(); }
    @Override protected void onDestroy() { destroyed = true; handler.removeCallbacksAndMessages(null); cancelChooser(); closePort(); if (web != null) { ((ViewGroup)web.getParent()).removeView(web); web.stopLoading(); web.destroy(); } io.shutdownNow(); super.onDestroy(); }
    private void cleanOldCameraFiles() { File folder = new File(getCacheDir(),"camera"); File[] files = folder.listFiles(); if (files != null) for (File f : files) if (System.currentTimeMillis() - f.lastModified() > 24 * 3600000L) f.delete(); }
    private static final class Api33 { static void register(MainActivity activity) { activity.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, activity::handleBack); } }
}
