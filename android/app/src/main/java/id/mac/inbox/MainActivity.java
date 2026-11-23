package id.mac.inbox;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Satu layar saja: MAC Inbox di dalam aplikasi (tanpa browser), ditambah layar
 * "wajib nyalakan notifikasi" yang mengunci aplikasi sampai notifikasi aktif.
 */
public class MainActivity extends Activity {
    static final String EXTRA_CHAT = "chatId";
    private static final int REQ_NOTIF = 10;
    private static final int NAVY = 0xFF1C2A55;
    private static final int INK_2 = 0xFF5A6180;

    private FrameLayout root;
    private WebView web;
    private LinearLayout panel;
    private boolean webLoaded;
    private boolean webLoading;
    private boolean askedPermission;
    private volatile boolean trustedPage;
    private volatile String pendingChat;

    // ------------------------------------------------------------------ lifecycle

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Notifier.createChannels(this);

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.WHITE);
        setupEdgeToEdge();

        web = new WebView(this);
        setupWebView();
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER_HORIZONTAL | Gravity.CENTER_VERTICAL);
        panel.setBackgroundColor(Color.WHITE);
        int pad = dp(28);
        panel.setPadding(pad, pad, pad, pad);
        root.addView(panel, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);
        handleIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        // Kembali dari aplikasi Telepon: halaman menanyakan hasil panggilan.
        if (webLoaded) web.evaluateJavascript("window.macResumed&&window.macResumed()", null);
        refresh();
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        refresh();
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (web.getVisibility() != View.VISIBLE || !webLoaded) { moveTaskToBack(true); return; }
        // Di layar percakapan: kembali ke daftar chat. Di daftar: keluar ke layar utama HP.
        web.evaluateJavascript(
                "(function(){if(window.macBack)return window.macBack()?1:0;var b=document.getElementById('backBtn');" +
                "if(document.body.classList.contains('in-chat')&&b){b.click();return 1}return 0})()",
                v -> { if (!"1".equals(v)) moveTaskToBack(true); });
    }

    // ------------------------------------------------------------------ alur layar

    /** Urutan wajib: alamat server → izin notifikasi → notifikasi aktif → baterai → MAC Inbox. */
    private void refresh() {
        if (Prefs.base(this).isEmpty()) { showSetup(null); return; }

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            showGate("Notifikasi wajib aktif",
                    "MAC Inbox memberi tahu kamu setiap ada lead masuk.\n\nAplikasi tidak bisa dipakai sebelum notifikasi dinyalakan.",
                    "Nyalakan notifikasi", v -> {
                        if (!askedPermission) {
                            askedPermission = true;
                            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
                        } else {
                            openNotificationSettings();
                        }
                    });
            return;
        }
        if (!Notifier.leadsEnabled(this)) {
            showGate("Notifikasi sedang mati",
                    "Notifikasi MAC Inbox dimatikan di Pengaturan HP.\n\nNyalakan lagi \"Lead & pesan masuk\" supaya kamu tidak ketinggalan lead.",
                    "Buka pengaturan notifikasi", v -> openNotificationSettings());
            return;
        }
        PowerManager pm = getSystemService(PowerManager.class);
        if (!pm.isIgnoringBatteryOptimizations(getPackageName())) {
            showGate("Izinkan berjalan di latar",
                    "Supaya notifikasi tetap masuk walau aplikasi ditutup, izinkan MAC Inbox tidak dibatasi penghemat baterai.\n\nPilih \"Izinkan\" di jendela berikutnya.",
                    "Izinkan", v -> openBatterySettings());
            return;
        }
        showWeb();
        NotifyService.start(this);
    }

    private void showWeb() {
        panel.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        if (!webLoaded && !webLoading) {
            webLoading = true;
            web.loadUrl(Prefs.base(this) + "/");
        }
    }

    private void showSetup(String error) {
        web.setVisibility(View.GONE);
        panel.removeAllViews();
        panel.setVisibility(View.VISIBLE);
        addLogo();
        addTitle("Hubungkan ke MAC Inbox");
        addBody("Ketik alamat server MAC Inbox klinikmu. Tanyakan ke admin kalau belum tahu.");
        final EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint("https://inbox.klinikanda.com");
        String current = Prefs.serverUrl(this);
        input.setText(current.isEmpty() ? "https://" : current);
        input.setSelection(input.getText().length());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(18);
        panel.addView(input, lp);
        if (error != null) {
            TextView e = addBody(error);
            e.setTextColor(0xFFC0303C);
        }
        addButton("Simpan", v -> {
            String url = input.getText().toString().trim();
            while (url.endsWith("/")) url = url.substring(0, url.length() - 1);
            if (!(url.startsWith("https://") || url.startsWith("http://")) || url.length() < 12) {
                showSetup("Alamat harus diawali https:// (atau http:// untuk WiFi kantor).");
                return;
            }
            changeServer(url);
        });
    }

    private void showError(String detail) {
        webLoading = false;
        webLoaded = false;
        web.setVisibility(View.GONE);
        panel.removeAllViews();
        panel.setVisibility(View.VISIBLE);
        addLogo();
        addTitle("MAC Inbox belum terbuka");
        addBody("Cek internet HP, lalu coba lagi.\n\nServer: " + Prefs.base(this) + (detail == null ? "" : "\n(" + detail + ")"));
        addButton("Coba lagi", v -> refresh());
        Button change = addButton("Ganti alamat server", v -> showSetup(null));
        change.setBackgroundColor(Color.WHITE);
        change.setTextColor(NAVY);
    }

    private void showGate(String title, String body, String action, View.OnClickListener onClick) {
        web.setVisibility(View.GONE);
        panel.removeAllViews();
        panel.setVisibility(View.VISIBLE);
        addLogo();
        addTitle(title);
        addBody(body);
        addButton(action, onClick);
    }

    private void changeServer(String url) {
        // Token lama milik server lama: keluarkan dulu.
        Prefs.clearLogin(this);
        NotifyService.stop(this);
        CookieManager.getInstance().removeAllCookies(null);
        Prefs.setServerUrl(this, url);
        webLoaded = false;
        webLoading = false;
        refresh();
    }

    // ------------------------------------------------------------------ WebView

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void setupWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUserAgentString(s.getUserAgentString() + " MACInboxApp/1.0");
        if (Build.VERSION.SDK_INT >= 33) {
            s.setAlgorithmicDarkeningAllowed(false);
        } else if (Build.VERSION.SDK_INT >= 29) {
            setForceDarkOff(s);
        }
        CookieManager.getInstance().setAcceptCookie(true);
        web.setBackgroundColor(Color.WHITE);
        web.addJavascriptInterface(new Bridge(), "MACApp");
        web.setWebChromeClient(new WebChromeClient()); // agar dialog konfirmasi web tetap muncul
        web.setDownloadListener((url, ua, cd, mime, len) ->
                Toast.makeText(this, "Unduh file lewat komputer, ya.", Toast.LENGTH_LONG).show());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                trustedPage = sameOrigin(Uri.parse(url));
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (sameOrigin(u)) return false;
                // Tautan ke luar (mis. wa.me, Google Maps) dibuka aplikasi lain.
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) {}
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                webLoading = false;
                webLoaded = true;
                CookieManager.getInstance().flush();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) showError(String.valueOf(err.getDescription()));
            }
        });
    }

    @SuppressWarnings("deprecation")
    private static void setForceDarkOff(WebSettings s) {
        s.setForceDark(WebSettings.FORCE_DARK_OFF);
    }

    private boolean sameOrigin(Uri u) {
        Uri b = Uri.parse(Prefs.base(this));
        return u != null && b.getScheme() != null
                && b.getScheme().equalsIgnoreCase(u.getScheme())
                && b.getHost() != null && b.getHost().equalsIgnoreCase(u.getHost())
                && b.getPort() == u.getPort();
    }

    /** Notifikasi diketuk: buka chat yang dimaksud. */
    private void handleIntent(Intent intent) {
        if (intent == null) return;
        String chat = intent.getStringExtra(EXTRA_CHAT);
        if (chat == null || chat.isEmpty()) return;
        intent.removeExtra(EXTRA_CHAT);
        if (webLoaded) {
            web.evaluateJavascript("window.macOpenChat&&window.macOpenChat(" + JSONObject.quote(chat) + ")", null);
        } else {
            pendingChat = chat; // diambil halaman lewat MACApp.takePendingChat() setelah login
        }
    }

    /** Fungsi yang bisa dipanggil halaman MAC Inbox (hanya dari server sendiri). */
    private class Bridge {
        @JavascriptInterface
        public String registeredUser() {
            if (!trustedPage || Prefs.token(MainActivity.this).isEmpty()) return "";
            return Prefs.user(MainActivity.this);
        }

        @JavascriptInterface
        public String deviceName() {
            return (Build.MANUFACTURER + " " + Build.MODEL).trim();
        }

        @JavascriptInterface
        public String installId() {
            return Prefs.installId(MainActivity.this);
        }

        @JavascriptInterface
        public void register(String token, String user) {
            if (!trustedPage || token == null || token.isEmpty()) return;
            Prefs.setLogin(MainActivity.this, token, user == null ? "" : user);
            runOnUiThread(() -> {
                Notifier.cancel(MainActivity.this, Notifier.ID_RELOGIN);
                NotifyService.start(MainActivity.this);
            });
        }

        @JavascriptInterface
        public void logout() {
            if (!trustedPage) return;
            final String token = Prefs.token(MainActivity.this);
            final String base = Prefs.base(MainActivity.this);
            Prefs.clearLogin(MainActivity.this);
            runOnUiThread(() -> NotifyService.stop(MainActivity.this));
            if (token.isEmpty()) return;
            new Thread(() -> {
                HttpURLConnection c = null;
                try {
                    c = (HttpURLConnection) new URL(base + "/api/mobile/logout").openConnection();
                    c.setRequestMethod("POST");
                    c.setRequestProperty("Authorization", "Bearer " + token);
                    c.setConnectTimeout(10000);
                    c.setReadTimeout(10000);
                    c.getResponseCode();
                } catch (Exception ignored) {
                } finally {
                    if (c != null) c.disconnect();
                }
            }).start();
        }

        @JavascriptInterface
        public String takePendingChat() {
            String p = pendingChat;
            pendingChat = null;
            return p == null ? "" : p;
        }
    }

    // ------------------------------------------------------------------ pengaturan HP

    private void openNotificationSettings() {
        Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
        if (Notifier.leadsEnabledAppLevel(this)) {
            i = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())
                    .putExtra(Settings.EXTRA_CHANNEL_ID, Notifier.CH_LEADS);
        }
        safeStart(i, new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
    }

    @SuppressLint("BatteryLife")
    private void openBatterySettings() {
        Intent ask = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()));
        safeStart(ask, new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
    }

    private void safeStart(Intent first, Intent fallback) {
        try {
            startActivity(first);
        } catch (ActivityNotFoundException e) {
            try { startActivity(fallback); } catch (ActivityNotFoundException ignored) {
                Toast.makeText(this, "Buka Pengaturan HP > Aplikasi > MAC Inbox.", Toast.LENGTH_LONG).show();
            }
        }
    }

    // ------------------------------------------------------------------ tampilan

    @SuppressWarnings("deprecation")
    private void setupEdgeToEdge() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
        } else {
            root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
        // Isi tidak tertutup status bar, tombol navigasi, maupun keyboard.
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            int l, t, r, b;
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                l = bars.left; t = bars.top; r = bars.right; b = Math.max(bars.bottom, ime.bottom);
            } else {
                l = insets.getSystemWindowInsetLeft(); t = insets.getSystemWindowInsetTop();
                r = insets.getSystemWindowInsetRight(); b = insets.getSystemWindowInsetBottom();
            }
            v.setPadding(l, t, r, b);
            return insets;
        });
    }

    private void addLogo() {
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.ic_launcher_fg);
        panel.addView(logo, new LinearLayout.LayoutParams(dp(132), dp(132)));
    }

    private void addTitle(String text) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(NAVY);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(4);
        panel.addView(t, lp);
    }

    private TextView addBody(String text) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(INK_2);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        t.setLineSpacing(0, 1.2f);
        t.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(12);
        panel.addView(t, lp);
        return t;
    }

    private Button addButton(String text, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        b.setTextColor(Color.WHITE);
        b.setBackgroundColor(NAVY);
        b.setOnClickListener(onClick);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52));
        lp.topMargin = dp(20);
        panel.addView(b, lp);
        return b;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
