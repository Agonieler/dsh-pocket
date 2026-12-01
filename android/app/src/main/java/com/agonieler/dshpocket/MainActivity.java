package com.agonieler.dshpocket;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.method.ScrollingMovementMethod;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

public class MainActivity extends Activity {
    private static final int REQ_FILE = 41;
    private static final int REQ_NOTIFICATIONS = 42;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView webView;
    private View setupOverlay;
    private TextView statusText;
    private ProgressBar progressBar;
    private ValueCallback<Uri[]> filePathCallback;
    private boolean panelLoaded = false;
    private String lastErrorShown = null;

    private final Runnable poll = new Runnable() {
        @Override
        public void run() {
            if (webView == null) {
                return;
            }
            if (!panelLoaded && RuntimeStatus.ready) {
                panelLoaded = true;
                if (setupOverlay != null) {
                    setupOverlay.setVisibility(View.GONE);
                }
                webView.loadUrl(RuntimeManager.PANEL_URL);
            }
            if (!panelLoaded && statusText != null && progressBar != null) {
                String text = RuntimeStatus.error != null ? RuntimeStatus.error : RuntimeStatus.message;
                statusText.setText(text);
                int percent = RuntimeStatus.progress;
                if (percent >= 0) {
                    progressBar.setIndeterminate(false);
                    progressBar.setProgress(percent);
                } else {
                    progressBar.setIndeterminate(true);
                }
            } else if (RuntimeStatus.error != null && !RuntimeStatus.error.equals(lastErrorShown)) {
                lastErrorShown = RuntimeStatus.error;
                toast("运行环境异常：" + RuntimeStatus.error);
            }
            handler.postDelayed(this, 600);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#070B14"));
        getWindow().setNavigationBarColor(Color.parseColor("#070B14"));
        setContentView(buildUi());
        configureWebView();
        requestNotificationPermission();
        startRuntime();
        handler.post(poll);
    }

    private View buildUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#070B14"));

        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        column.addView(webView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        View divider = new View(this);
        divider.setBackgroundColor(Color.parseColor("#1E293B"));
        column.addView(divider, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER);
        bar.setBackgroundColor(Color.parseColor("#0C1422"));
        bar.setPadding(dp(6), dp(3), dp(6), dp(3));
        column.addView(bar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(56)));
        bar.addView(makeBarButton("控制台", view -> showPanel()), weighted());
        bar.addView(makeBarButton("DSH", view -> openDsh()), weighted());
        bar.addView(makeBarButton("刷新", view -> {
            if (webView != null) {
                webView.reload();
            }
        }), weighted());

        root.addView(column);
        setupOverlay = buildSetupOverlay();
        root.addView(setupOverlay, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        return root;
    }

    private LinearLayout.LayoutParams weighted() {
        return new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f);
    }

    private TextView makeBarButton(String label, View.OnClickListener listener) {
        TextView view = new TextView(this);
        view.setText(label);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        view.setTextColor(Color.parseColor("#E2E8F0"));
        view.setTypeface(Typeface.DEFAULT_BOLD);
        view.setGravity(Gravity.CENTER);
        view.setOnClickListener(listener);
        return view;
    }

    private View buildSetupOverlay() {
        LinearLayout overlay = new LinearLayout(this);
        overlay.setOrientation(LinearLayout.VERTICAL);
        overlay.setGravity(Gravity.CENTER);
        overlay.setBackgroundColor(Color.parseColor("#070B14"));
        overlay.setPadding(dp(30), dp(30), dp(30), dp(30));

        TextView title = new TextView(this);
        title.setText("DSH Pocket");
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        title.setTextColor(Color.WHITE);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        overlay.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("DeepSeek Harness · 手机本地运行");
        subtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        subtitle.setTextColor(Color.parseColor("#94A3B8"));
        subtitle.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subtitleParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subtitleParams.topMargin = dp(8);
        overlay.addView(subtitle, subtitleParams);

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setIndeterminate(true);
        progressBar.setMax(100);
        LinearLayout.LayoutParams progressParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(6));
        progressParams.topMargin = dp(30);
        overlay.addView(progressBar, progressParams);

        statusText = new TextView(this);
        statusText.setText("正在准备…");
        statusText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        statusText.setTextColor(Color.parseColor("#CBD5E1"));
        statusText.setGravity(Gravity.CENTER);
        statusText.setPadding(0, dp(16), 0, 0);
        overlay.addView(statusText);

        TextView hint = new TextView(this);
        hint.setText("首次启动会解压约 100 MB 的运行环境\n之后 DSH 的安装和升级都在控制台内完成");
        hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        hint.setTextColor(Color.parseColor("#64748B"));
        hint.setGravity(Gravity.CENTER);
        hint.setLineSpacing(0, 1.35f);
        LinearLayout.LayoutParams hintParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        hintParams.topMargin = dp(14);
        overlay.addView(hint, hintParams);

        Button logs = new Button(this);
        logs.setText("查看运行日志");
        logs.setAllCaps(false);
        logs.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        logs.setTextColor(Color.parseColor("#E2E8F0"));
        logs.setBackgroundColor(Color.TRANSPARENT);
        logs.setOnClickListener(view -> showLogs());
        LinearLayout.LayoutParams logsParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        logsParams.topMargin = dp(18);
        overlay.addView(logs, logsParams);

        Button restart = new Button(this);
        restart.setText("重启运行时");
        restart.setAllCaps(false);
        restart.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        restart.setTextColor(Color.parseColor("#94A3B8"));
        restart.setBackgroundColor(Color.TRANSPARENT);
        restart.setOnClickListener(view -> restartRuntime());
        overlay.addView(restart);

        return overlay;
    }

    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUserAgentString(settings.getUserAgentString() + " DshPocket/" + BuildConfig.VERSION_NAME);
        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        webView.setBackgroundColor(Color.parseColor("#070B14"));
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUri(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUri(Uri.parse(url));
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (url != null && url.startsWith(RuntimeManager.PANEL_URL)) {
                    panelLoaded = true;
                    if (setupOverlay != null) {
                        setupOverlay.setVisibility(View.GONE);
                    }
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = params.createIntent();
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                try {
                    startActivityForResult(intent, REQ_FILE);
                    return true;
                } catch (Exception error) {
                    filePathCallback = null;
                    toast("无法打开文件选择器");
                    return false;
                }
            }
        });
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (Exception error) {
                toast("无法打开下载链接");
            }
        });
    }

    private boolean handleUri(Uri uri) {
        if (uri == null) {
            return false;
        }
        String scheme = uri.getScheme();
        if ("http".equals(scheme) || "https".equals(scheme)) {
            String host = uri.getHost();
            if ("127.0.0.1".equals(host) || "localhost".equals(host)) {
                return false;
            }
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception error) {
            toast("无法打开链接");
        }
        return true;
    }

    private void startRuntime() {
        Intent intent = new Intent(this, RuntimeService.class);
        if (Build.VERSION.SDK_INT >= 26) {
            startForegroundService(intent);
        } else {
            startService(intent);
        }
    }

    private void restartRuntime() {
        stopService(new Intent(this, RuntimeService.class));
        RuntimeStatus.reset();
        panelLoaded = false;
        lastErrorShown = null;
        if (setupOverlay != null) {
            setupOverlay.setVisibility(View.VISIBLE);
        }
        if (webView != null) {
            webView.loadUrl("about:blank");
        }
        handler.postDelayed(this::startRuntime, 900);
    }

    private void showPanel() {
        if (webView != null) {
            webView.loadUrl(RuntimeManager.PANEL_URL);
        }
    }

    private void openDsh() {
        String url = RuntimeManager.readEngineUrl(this);
        if (url == null) {
            toast("DSH 还没有启动，请先在控制台安装或启动");
            showPanel();
            return;
        }
        webView.loadUrl(url);
    }

    private void showLogs() {
        String log = RuntimeManager.tailLog(this, 40000);
        TextView text = new TextView(this);
        text.setText(log.isEmpty() ? "暂无日志" : log);
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        text.setTypeface(Typeface.MONOSPACE);
        text.setTextColor(Color.parseColor("#CBD5E1"));
        text.setPadding(dp(12), dp(12), dp(12), dp(12));
        text.setMovementMethod(new ScrollingMovementMethod());
        ScrollView scroll = new ScrollView(this);
        scroll.addView(text);
        new AlertDialog.Builder(this)
                .setTitle("运行日志")
                .setView(scroll)
                .setPositiveButton("关闭", null)
                .show();
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATIONS);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            if (filePathCallback != null) {
                Uri[] result = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                filePathCallback.onReceiveValue(result);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        String current = webView == null ? null : webView.getUrl();
        if (current != null && !current.startsWith(RuntimeManager.PANEL_URL)) {
            if (webView.canGoBack()) {
                webView.goBack();
            } else {
                showPanel();
            }
            return;
        }
        super.onBackPressed();
    }

    @Override
    public boolean onCreateOptionsMenu(Menu menu) {
        menu.add(0, 1, 0, "重启运行时");
        menu.add(0, 2, 1, "查看运行日志");
        menu.add(0, 3, 2, "电池优化白名单");
        menu.add(0, 4, 3, "关于 DSH Pocket");
        return true;
    }

    @Override
    public boolean onOptionsItemSelected(MenuItem item) {
        switch (item.getItemId()) {
            case 1:
                restartRuntime();
                return true;
            case 2:
                showLogs();
                return true;
            case 3:
                openBatterySettings();
                return true;
            case 4:
                showAbout();
                return true;
            default:
                return super.onOptionsItemSelected(item);
        }
    }

    private void openBatterySettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Exception error) {
            try {
                startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getPackageName())));
            } catch (Exception ignored) {
                toast("无法打开系统设置");
            }
        }
    }

    private void showAbout() {
        new AlertDialog.Builder(this)
                .setTitle("DSH Pocket")
                .setMessage("DeepSeek Harness 手机本地运行时\n\n"
                        + "App " + BuildConfig.VERSION_NAME + "\n"
                        + "DSH 版本在控制台内独立更新，不需要重装 APK\n\n"
                        + "github.com/Agonieler/dsh-pocket")
                .setPositiveButton("知道了", null)
                .show();
    }

    private void toast(String message) {
        runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_LONG).show());
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
