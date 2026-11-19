package id.mac.inbox;

import android.content.Context;
import android.content.SharedPreferences;

import java.util.UUID;

/** Penyimpanan kecil di HP: alamat server, token perangkat, dan nama pengguna. */
final class Prefs {
    private static final String FILE = "mac_inbox";

    private Prefs() {}

    private static SharedPreferences sp(Context c) {
        return c.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    static String serverUrl(Context c) {
        String v = sp(c).getString("server_url", null);
        if (v == null || v.isEmpty()) v = BuildConfig.DEFAULT_SERVER_URL;
        return v == null ? "" : v;
    }

    static void setServerUrl(Context c, String url) {
        sp(c).edit().putString("server_url", url).apply();
    }

    static String token(Context c) { return sp(c).getString("token", ""); }
    static String user(Context c) { return sp(c).getString("user", ""); }

    static void setLogin(Context c, String token, String user) {
        sp(c).edit().putString("token", token).putString("user", user).putInt("last_unassigned", 0).apply();
    }

    static void clearLogin(Context c) {
        sp(c).edit().remove("token").remove("user").remove("last_unassigned").apply();
    }

    static String installId(Context c) {
        String id = sp(c).getString("install_id", null);
        if (id == null) {
            id = UUID.randomUUID().toString().substring(0, 8);
            sp(c).edit().putString("install_id", id).apply();
        }
        return id;
    }

    static int lastUnassigned(Context c) { return sp(c).getInt("last_unassigned", 0); }
    static void setLastUnassigned(Context c, int n) { sp(c).edit().putInt("last_unassigned", n).apply(); }

    /** Alamat server tanpa garis miring di akhir. */
    static String base(Context c) {
        String u = serverUrl(c).trim();
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        return u;
    }
}
