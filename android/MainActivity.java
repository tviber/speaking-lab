package com.tviber.speakinglab;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.*;
import android.widget.Toast;
import java.io.*;
import java.net.URI;
import java.net.URL;
import java.util.Collections;
import javax.net.ssl.HttpsURLConnection;

@SuppressWarnings("deprecation")
public final class MainActivity extends Activity {
    private static final String SETUP = "https://speaking.invalid";
    private static final int MIC = 40, PICK = 41, SAVE = 42;
    private WebView web;
    private volatile String origin = SETUP;
    private PermissionRequest pending;
    private ValueCallback<Uri[]> chooser;
    private String download;
    private boolean clearHistory;

    private static boolean valid(String target) {
        if (target == null || target.length() > 512) return false;
        try {
            URI uri = URI.create(target);
            return "https".equals(uri.getScheme()) && uri.getHost() != null
                && uri.getUserInfo() == null && uri.getPort() != 0 && uri.getPort() <= 65535
                && !uri.getHost().endsWith(".invalid") && target.equals("https://" + uri.getRawAuthority());
        } catch (IllegalArgumentException e) { return false; }
    }
    private boolean trusted(Uri url) {
        return "https".equals(url.getScheme()) && origin.equals("https://" + url.getEncodedAuthority());
    }
    private boolean current() {
        return web.getUrl() != null && trusted(Uri.parse(web.getUrl()));
    }
    private void open(String target) {
        if (pending != null) { pending.deny(); pending = null; }
        origin = valid(target) ? target : SETUP;
        clearHistory = true;
        getPreferences(MODE_PRIVATE).edit().putString("server", origin).apply();
        web.loadUrl(origin + "/");
    }
    private void note(String s) { Toast.makeText(this, s, Toast.LENGTH_LONG).show(); }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(248,251,249));
        web.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        getWindow().setStatusBarColor(Color.WHITE);
        setContentView(web);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!req.isForMainFrame() || !trusted(u)) return true;
                if (SETUP.equals(origin) && "/connect".equals(u.getPath())) {
                    String target = u.getQueryParameter("origin");
                    if (valid(target)) open(target);
                    else note("请输入有效的 HTTPS 工作区地址。");
                    return true;
                }
                return !"/".equals(u.getPath());
            }
            @Override public void onPageFinished(WebView v,String url) {
                if (clearHistory && trusted(Uri.parse(url))) { v.clearHistory(); clearHistory = false; }
            }
            // Packaged UI only. Network requests are limited to the selected workspace API.
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!trusted(u)) return denied();
                String path = u.getEncodedPath();
                if (path == null) return denied();
                if (!SETUP.equals(origin) && !req.isForMainFrame() && path.startsWith("/api/")) return null;
                String asset, mime;
                if (req.isForMainFrame() && "/".equals(path)) {
                    asset = "index.html"; mime = "text/html";
                } else if (path.matches("/assets/[A-Za-z0-9_-]+\\.(js|css|svg)")) {
                    asset = path.substring(1);
                    mime = asset.endsWith(".js") ? "text/javascript" : asset.endsWith(".css") ? "text/css" : "image/svg+xml";
                } else return denied();
                String connect = SETUP.equals(origin) ? "'self'" : "'self' wss://" + origin.substring(8);
                String csp = "default-src 'none'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; "
                    + "connect-src " + connect + "; img-src 'self' data:; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'";
                try {
                    return new WebResourceResponse(mime, "UTF-8", 200, "OK",
                        Collections.singletonMap("Content-Security-Policy", csp), getAssets().open(asset));
                } catch (IOException e) { return denied(); }
            }
            private WebResourceResponse denied() {
                return new WebResourceResponse("text/plain","UTF-8",403,"Forbidden",null,null);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest req) {
                String[] resources = req.getResources();
                if (!current() || !trusted(req.getOrigin()) || pending != null || resources.length != 1
                    || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])) { req.deny(); return; }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
                    req.grant(resources);
                else {
                    pending = req;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},MIC);
                }
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest req) {
                if (pending == req) pending = null;
            }
            @Override public boolean onShowFileChooser(WebView v,ValueCallback<Uri[]> cb,FileChooserParams params) {
                if (!current() || SETUP.equals(origin) || chooser != null) return false;
                chooser = cb;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"audio/*","video/webm","application/json","text/plain","application/octet-stream"});
                try { startActivityForResult(intent,PICK); }
                catch (RuntimeException e) { chooser = null; cb.onReceiveValue(null); note("找不到文件选择器。"); }
                return true;
            }
        });
        web.setDownloadListener((url, agent, disposition, mime, length) -> {
            if (!current() || !trusted(Uri.parse(url)) || download != null || !url.startsWith(origin + "/api/recordings/")) return;
            download = url;
            boolean json = url.endsWith("/export");
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(json ? "application/json" : "application/octet-stream")
                .putExtra(Intent.EXTRA_TITLE, URLUtil.guessFileName(url,disposition,mime));
            try { startActivityForResult(intent,SAVE); }
            catch (RuntimeException e) { download = null; note("找不到保存位置。"); }
        });
        open(getPreferences(MODE_PRIVATE).getString("server", SETUP));
    }

    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results) {
        if (code != MIC || pending == null) return;
        PermissionRequest req = pending;
        pending = null;
        if (current() && trusted(req.getOrigin()) && results.length == 1 && results[0] == PackageManager.PERMISSION_GRANTED)
            req.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        else req.deny();
    }

    @Override protected void onActivityResult(int code,int result,Intent data) {
        super.onActivityResult(code,result,data);
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (uri != null && (!"content".equals(uri.getScheme()) || !current())) uri = null;
        if (code == PICK && chooser != null) {
            chooser.onReceiveValue(uri == null ? null : new Uri[]{uri});
            chooser = null;
        }
        if (code == SAVE && download != null) {
            String url = download;
            download = null;
            final Uri destination = uri;
            if (destination != null && trusted(Uri.parse(url))) {
                String cookie = CookieManager.getInstance().getCookie(url);
                new Thread(() -> copy(url,cookie,destination)).start();
            }
        }
    }
    private void copy(String url,String cookie,Uri destination) {
        HttpsURLConnection c = null;
        try {
            c = (HttpsURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(12000);
            c.setReadTimeout(30000);
            if (cookie != null) c.setRequestProperty("Cookie",cookie);
            if (c.getResponseCode() != 200) throw new IOException();
            try (InputStream in = c.getInputStream(); OutputStream out = getContentResolver().openOutputStream(destination)) {
                byte[] block = new byte[32768];
                int n;
                while ((n = in.read(block)) != -1) out.write(block,0,n);
            }
            runOnUiThread(() -> note("已保存"));
        } catch (Exception e) { runOnUiThread(() -> note("下载失败，请检查登录和网络。")); }
        finally { if (c != null) c.disconnect(); }
    }
    @Override public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else if (!SETUP.equals(origin)) new AlertDialog.Builder(this).setTitle("切换工作区？")
            .setMessage("未保存的录音会丢失。切换前可在工作区退出登录。")
            .setPositiveButton("切换",(dialog,which) -> open(SETUP)).setNegativeButton("取消",null).show();
        else super.onBackPressed();
    }
    @Override protected void onStop() { web.onPause(); super.onStop(); }
    @Override protected void onResume() { super.onResume(); web.onResume(); }
    @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
}
