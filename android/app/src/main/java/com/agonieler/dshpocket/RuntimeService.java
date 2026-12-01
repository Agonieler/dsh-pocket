package com.agonieler.dshpocket;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import java.io.IOException;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Keeps proot (and therefore the DSH control panel and engine) alive while the
 * app is in the background. The service owns exactly one proot process.
 */
public class RuntimeService extends Service {
    public static final String ACTION_STOP = "com.agonieler.dshpocket.action.STOP";
    private static final String TAG = "DshPocket";
    private static final String CHANNEL_ID = "dsh_runtime";
    private static final int NOTIFICATION_ID = 41;

    private final AtomicBoolean stopping = new AtomicBoolean(false);
    private volatile Process process;
    private Thread worker;
    private PowerManager.WakeLock wakeLock;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        PowerManager manager = (PowerManager) getSystemService(POWER_SERVICE);
        if (manager != null) {
            wakeLock = manager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DshPocket::runtime");
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire(12L * 60 * 60 * 1000);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopping.set(true);
            stopRuntime();
            stopSelf();
            return START_NOT_STICKY;
        }
        startForegroundCompat(buildNotification(getString(R.string.notification_preparing)));
        if (worker == null || !worker.isAlive()) {
            worker = new Thread(this::runRuntime, "dsh-runtime");
            worker.start();
        }
        return START_STICKY;
    }

    private void runRuntime() {
        int attempt = 0;
        while (!stopping.get() && attempt < 3) {
            attempt++;
            try {
                RuntimeStatus.reset();
                RuntimeStatus.set(RuntimeStatus.PHASE_EXTRACTING, "正在准备 Linux 运行环境…", 0);
                updateNotification("正在准备运行环境…");
                RuntimeManager.ensureRootfs(this, (percent, message) -> {
                    RuntimeStatus.set(RuntimeStatus.PHASE_EXTRACTING, message, percent);
                    updateNotification(message);
                });

                RuntimeStatus.set(RuntimeStatus.PHASE_STARTING, "正在启动 DSH 控制台…", -1);
                updateNotification("正在启动控制台…");
                process = RuntimeManager.startPanel(this);

                boolean ready = false;
                for (int index = 0; index < 240 && !stopping.get(); index++) {
                    if (RuntimeManager.panelReady()) {
                        ready = true;
                        break;
                    }
                    Process current = process;
                    if (current == null || !current.isAlive()) {
                        break;
                    }
                    try {
                        Thread.sleep(500);
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }
                if (!ready) {
                    throw new IOException("控制台启动超时\n" + RuntimeManager.tailLog(this, 4000));
                }

                RuntimeStatus.set(RuntimeStatus.PHASE_READY, "控制台已就绪", 100);
                updateNotification(getString(R.string.notification_running));

                Process current = process;
                if (current == null) {
                    break;
                }
                int code = current.waitFor();
                process = null;
                if (stopping.get()) {
                    break;
                }
                RuntimeStatus.fail("运行环境已退出（退出码 " + code + "）");
                updateNotification("运行环境已退出");
            } catch (Exception error) {
                if (stopping.get()) {
                    break;
                }
                Log.e(TAG, "runtime failed", error);
                RuntimeStatus.fail(error.getMessage());
                updateNotification("启动失败");
            }
            if (!stopping.get() && attempt < 3) {
                try {
                    Thread.sleep(3000);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
        if (!stopping.get()) {
            updateNotification("运行环境已停止");
        }
    }

    private void stopRuntime() {
        Process current = process;
        process = null;
        RuntimeManager.stop(current);
        RuntimeStatus.set(RuntimeStatus.PHASE_STOPPED, "已停止", -1);
    }

    private void startForegroundCompat(Notification notification) {
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void updateNotification(String text) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) {
            manager.notify(NOTIFICATION_ID, buildNotification(text));
        }
    }

    private Notification buildNotification(String text) {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
                this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent stop = new Intent(this, RuntimeService.class).setAction(ACTION_STOP);
        PendingIntent stopIntent = PendingIntent.getService(
                this, 1, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder builder = new Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(getString(R.string.notification_title))
                .setContentText(text)
                .setContentIntent(contentIntent)
                .setOngoing(true)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_SERVICE)
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_menu_close_clear_cancel, "停止", stopIntent).build());
        return builder.build();
    }

    private void createChannel() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, getString(R.string.channel_name), NotificationManager.IMPORTANCE_LOW);
        channel.setDescription(getString(R.string.channel_description));
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    @Override
    public void onDestroy() {
        stopping.set(true);
        stopRuntime();
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
