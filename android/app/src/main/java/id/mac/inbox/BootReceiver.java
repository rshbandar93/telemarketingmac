package id.mac.inbox;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** HP dinyalakan ulang atau aplikasi diperbarui: hidupkan lagi notifikasi. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String a = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) {
            Notifier.createChannels(context);
            NotifyService.start(context);
        }
    }
}
