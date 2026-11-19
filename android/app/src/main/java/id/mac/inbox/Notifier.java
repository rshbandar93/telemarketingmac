package id.mac.inbox;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;

/** Semua notifikasi aplikasi dibuat di sini. */
final class Notifier {
    /** Saluran utama: lead dan pesan. Penting, bersuara, bergetar. */
    static final String CH_LEADS = "leads_v1";
    /** Saluran kecil untuk tanda "MAC Inbox aktif" (wajib untuk layanan latar). */
    static final String CH_SERVICE = "service_v1";
    static final int ID_SERVICE = 1;
    static final int ID_SUMMARY = 2;
    static final int ID_RELOGIN = 3;
    private static final String GROUP = "mac_leads";

    private Notifier() {}

    static void createChannels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel leads = new NotificationChannel(CH_LEADS, "Lead & pesan masuk", NotificationManager.IMPORTANCE_HIGH);
        leads.setDescription("Lead baru, pesan di tiket Anda, dan tiket yang dialihkan ke Anda.");
        leads.enableVibration(true);
        leads.setVibrationPattern(new long[] {0, 250, 150, 250});
        leads.enableLights(true);
        leads.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        leads.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
                new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_COMMUNICATION_INSTANT)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build());
        nm.createNotificationChannel(leads);

        NotificationChannel svc = new NotificationChannel(CH_SERVICE, "Status koneksi", NotificationManager.IMPORTANCE_LOW);
        svc.setDescription("Tanda bahwa MAC Inbox sedang menunggu lead masuk.");
        svc.setShowBadge(false);
        nm.createNotificationChannel(svc);
    }

    /** True kalau notifikasi aplikasi dan saluran lead sama-sama aktif. */
    static boolean leadsEnabled(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (!nm.areNotificationsEnabled()) return false;
        NotificationChannel ch = nm.getNotificationChannel(CH_LEADS);
        return ch != null && ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    /** True kalau notifikasi aplikasi secara umum aktif (saluran bisa saja mati). */
    static boolean leadsEnabledAppLevel(Context c) {
        return c.getSystemService(NotificationManager.class).areNotificationsEnabled();
    }

    static PendingIntent openApp(Context c, String chatId, int requestCode) {
        Intent i = new Intent(c, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (chatId != null) i.putExtra(MainActivity.EXTRA_CHAT, chatId);
        return PendingIntent.getActivity(c, requestCode, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static Notification serviceNotification(Context c, String text) {
        return new Notification.Builder(c, CH_SERVICE)
                .setSmallIcon(R.drawable.ic_notify)
                .setContentTitle("MAC Inbox aktif")
                .setContentText(text)
                .setOngoing(true)
                .setShowWhen(false)
                .setContentIntent(openApp(c, null, 0))
                .build();
    }

    /**
     * Notifikasi lead/pesan. Isi chat disembunyikan di layar kunci (data pasien),
     * yang tampil di sana hanya "Ada chat baru".
     */
    static void show(Context c, int id, String title, String text, String chatId) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        Notification publicVersion = new Notification.Builder(c, CH_LEADS)
                .setSmallIcon(R.drawable.ic_notify)
                .setContentTitle("MAC Inbox")
                .setContentText("Ada chat baru")
                .setColor(0xFF1C2A55)
                .build();
        Notification n = new Notification.Builder(c, CH_LEADS)
                .setSmallIcon(R.drawable.ic_notify)
                .setColor(0xFF1C2A55)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(publicVersion)
                .setAutoCancel(true)
                .setGroup(GROUP)
                .setWhen(System.currentTimeMillis())
                .setShowWhen(true)
                .setContentIntent(openApp(c, chatId, id))
                .build();
        nm.notify(id, n);
    }

    static void cancel(Context c, int id) {
        c.getSystemService(NotificationManager.class).cancel(id);
    }
}
