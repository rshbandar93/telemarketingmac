package id.mac.inbox;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Layanan latar yang menjaga satu koneksi ke server MAC Inbox (/api/mobile/stream)
 * dan menampilkan notifikasi setiap ada lead atau pesan. Tetap jalan walau aplikasi ditutup.
 */
public class NotifyService extends Service {
    private static final String TAG = "MACInbox";
    private static final String ACTION_STOP = "id.mac.inbox.STOP";

    private volatile boolean running;
    private volatile HttpURLConnection current;
    private Thread worker;
    private PowerManager.WakeLock wakeLock;
    private ConnectivityManager.NetworkCallback netCallback;
    private final Object wait = new Object();

    /** Nyalakan layanan kalau HP sudah terdaftar. Aman dipanggil berkali-kali. */
    static void start(Context c) {
        if (Prefs.token(c).isEmpty() || Prefs.base(c).isEmpty()) return;
        try {
            c.startForegroundService(new Intent(c, NotifyService.class));
        } catch (RuntimeException e) {
            // Android bisa menolak bila aplikasi sedang di latar; akan dicoba lagi saat app dibuka.
            Log.w(TAG, "Tidak bisa memulai layanan: " + e);
        }
    }

    static void stop(Context c) {
        Intent i = new Intent(c, NotifyService.class).setAction(ACTION_STOP);
        try { c.startService(i); } catch (RuntimeException e) { c.stopService(new Intent(c, NotifyService.class)); }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Notifier.createChannels(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            shutdown();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }
        // Wajib dipanggil cepat setelah startForegroundService, termasuk bila langsung berhenti.
        goForeground("Menyambung ke server…");
        if (Prefs.token(this).isEmpty()) {
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!running) {
            running = true;
            PowerManager pm = getSystemService(PowerManager.class);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MACInbox:stream");
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire();
            watchNetwork();
            worker = new Thread(this::loop, "mac-stream");
            worker.start();
        }
        return START_STICKY;
    }

    private void goForeground(String text) {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(Notifier.ID_SERVICE, Notifier.serviceNotification(this, text),
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
            } else {
                startForeground(Notifier.ID_SERVICE, Notifier.serviceNotification(this, text));
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "startForeground gagal: " + e);
        }
    }

    private void updateStatus(String text) {
        getSystemService(android.app.NotificationManager.class)
                .notify(Notifier.ID_SERVICE, Notifier.serviceNotification(this, text));
    }

    /** Sambung ulang segera saat internet kembali, tidak menunggu jeda. */
    private void watchNetwork() {
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        netCallback = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network network) { wake(); }
        };
        try { cm.registerDefaultNetworkCallback(netCallback); } catch (RuntimeException ignored) { netCallback = null; }
    }

    private void wake() {
        synchronized (wait) { wait.notifyAll(); }
    }

    private void loop() {
        long backoff = 2000;
        while (running) {
            int code = connectOnce();
            if (!running) break;
            if (code == 401 || code == 403) {
                // Akun dinonaktifkan atau HP dikeluarkan: minta login ulang.
                Prefs.clearLogin(this);
                Notifier.show(this, Notifier.ID_RELOGIN, "Masuk lagi ke MAC Inbox",
                        "Notifikasi berhenti karena akun ini keluar. Buka aplikasi untuk masuk lagi.", null);
                running = false;
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf();
                break;
            }
            if (code == 200) backoff = 2000; // sempat tersambung, putus biasa
            updateStatus("Koneksi terputus, mencoba lagi…");
            synchronized (wait) {
                try { wait.wait(backoff); } catch (InterruptedException e) { break; }
            }
            backoff = Math.min(backoff * 2, 60000);
        }
    }

    /** Satu kali sambung. Mengembalikan kode HTTP, atau -1 bila jaringan gagal. */
    private int connectOnce() {
        HttpURLConnection con = null;
        try {
            URL url = new URL(Prefs.base(this) + "/api/mobile/stream");
            con = (HttpURLConnection) url.openConnection();
            current = con;
            con.setRequestProperty("Authorization", "Bearer " + Prefs.token(this));
            con.setRequestProperty("Accept", "text/event-stream");
            con.setConnectTimeout(15000);
            con.setReadTimeout(70000); // server mengirim ping tiap 25 detik
            con.setUseCaches(false);
            int code = con.getResponseCode();
            if (code != 200) return code;
            updateStatus("Menunggu lead masuk");
            BufferedReader r = new BufferedReader(new InputStreamReader(con.getInputStream(), StandardCharsets.UTF_8));
            String line;
            StringBuilder data = new StringBuilder();
            while (running && (line = r.readLine()) != null) {
                if (line.startsWith("data:")) {
                    data.append(line.substring(5).trim());
                } else if (line.isEmpty() && data.length() > 0) {
                    handle(data.toString());
                    data.setLength(0);
                }
            }
            return 200;
        } catch (Exception e) {
            Log.i(TAG, "Koneksi putus: " + e);
            return -1;
        } finally {
            if (con != null) con.disconnect();
            current = null;
        }
    }

    private void handle(String json) {
        try {
            JSONObject d = new JSONObject(json);
            String type = d.optString("type");
            String chatId = d.optString("chatId", null);
            String name = d.optString("name", "Pelanggan");
            String text = d.optString("text", "Pesan baru");
            // Kanal: WhatsApp tanpa awalan, Instagram dan Threads diberi tanda.
            String ch = d.optString("channel", "wa");
            String via = "ig".equals(ch) ? "IG · " : "th".equals(ch) ? "Threads · " : "";
            int id = chatId == null ? (int) System.currentTimeMillis() : 1000 + (chatId.hashCode() & 0x3fffffff);
            switch (type) {
                case "hello": {
                    // Saat tersambung: kabari kalau ada lead yang masuk ketika HP offline.
                    int n = d.optInt("unassigned", 0);
                    if (n > 0 && n > Prefs.lastUnassigned(this)) {
                        Notifier.show(this, Notifier.ID_SUMMARY, n + " lead belum diambil",
                                "Buka MAC Inbox, tab \"Belum diambil\".", null);
                    }
                    Prefs.setLastUnassigned(this, n);
                    Notifier.cancel(this, Notifier.ID_RELOGIN);
                    break;
                }
                case "lead":
                    Notifier.show(this, id, (d.optBoolean("isNew") ? "Lead baru · " : "Chat belum diambil · ") + via + name, text, chatId);
                    break;
                case "message":
                    Notifier.show(this, id, "Pesan baru · " + via + name, text, chatId);
                    break;
                case "transfer":
                    // kind "auto" = chat dibagikan otomatis oleh sistem.
                    String kind = d.optString("kind");
                    // kind "alert" = peringatan sistem (mis. WhatsApp terputus), judulnya langsung dari server.
                    Notifier.show(this, id, "alert".equals(kind) ? name : ("auto".equals(kind) ? "Chat baru untuk Anda · " : "Tiket dialihkan ke Anda · ") + via + name, text, chatId);
                    break;
                default:
                    break;
            }
        } catch (Exception e) {
            Log.w(TAG, "Data notifikasi tidak terbaca: " + e);
        }
    }

    private void shutdown() {
        running = false;
        HttpURLConnection c = current;
        if (c != null) new Thread(c::disconnect).start();
        wake();
        if (netCallback != null) {
            try { getSystemService(ConnectivityManager.class).unregisterNetworkCallback(netCallback); } catch (RuntimeException ignored) {}
            netCallback = null;
        }
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
    }

    @Override
    public void onDestroy() {
        shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
