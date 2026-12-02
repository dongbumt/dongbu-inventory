package kr.co.dongbumt.erp.driver;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

public final class TrackingService extends Service {
    static final String EXTRA_TOKEN = "driver-session";
    static final String EXTRA_ATTENDANCE = "driver-attendance";
    static final String STATUS_ACTION = "kr.co.dongbumt.erp.driver.TRACKING_STATUS";
    private static final String CHANNEL = "driver-location";
    private static final int NOTIFICATION_ID = 410;
    private static final long INTERVAL_MS = TimeUnit.MINUTES.toMillis(10);
    private static final long RETRY_MS = TimeUnit.MINUTES.toMillis(1);
    private static final long GPS_TIMEOUT_MS = TimeUnit.SECONDS.toMillis(22);
    private static final long FRESH_FIX_MS = TimeUnit.SECONDS.toMillis(25);
    private static final Pattern TOKEN = Pattern.compile("[a-f0-9]{64}");
    private static final Pattern SHIFT = Pattern.compile("[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}");

    private static TrackingService activeService;
    private static String status = "{\"state\":\"inactive\"}";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Runnable tick = this::attempt;
    private final Runnable gpsTimeout = this::finishFix;
    private LocationManager locationManager;
    private AlarmManager alarmManager;
    private PendingIntent wakeup;
    private PowerManager.WakeLock fixWakeLock;
    private LocationListener listener;
    private Location bestFix;
    private LocationUpload upload;
    private String token;
    private String attendanceId;
    private String lastRecordedAt;
    private long dueAt;
    private boolean terminalStatus;

    static boolean validSession(String token, String attendanceId) {
        return token != null && attendanceId != null && TOKEN.matcher(token).matches() && SHIFT.matcher(attendanceId).matches();
    }

    static boolean hasLocationPermission(Context context) {
        return context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    static String status() { return status; }

    static void publish(Context context, String state, String recordedAt, String message) {
        publish(context, state, null, recordedAt, message);
    }

    static void publish(Context context, String state, String attendanceId, String recordedAt, String message) {
        try {
            JSONObject detail = new JSONObject().put("state", state);
            if (attendanceId != null) detail.put("attendanceId", attendanceId);
            if (recordedAt != null) detail.put("recordedAt", recordedAt);
            if (message != null) detail.put("message", message);
            status = detail.toString();
        } catch (JSONException ignored) { return; }
        notifyStatus(context);
    }

    private static void notifyStatus(Context context) {
        context.sendBroadcast(new Intent(STATUS_ACTION).setPackage(context.getPackageName()));
    }

    static void onAlarm() { if (activeService != null) activeService.attempt(); }

    @Override public void onCreate() {
        super.onCreate();
        activeService = this;
        locationManager = getSystemService(LocationManager.class);
        alarmManager = getSystemService(AlarmManager.class);
        wakeup = PendingIntent.getBroadcast(this, 0, new Intent(this, TrackingAlarm.class), PendingIntent.FLAG_IMMUTABLE);
        fixWakeLock = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DongbumtDriver:LocationFix");
        fixWakeLock.setReferenceCounted(false);
        NotificationManager notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel(CHANNEL,
                getString(R.string.tracking_notification_name), NotificationManager.IMPORTANCE_LOW));
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String nextToken = intent == null ? null : intent.getStringExtra(EXTRA_TOKEN);
        String nextAttendanceId = intent == null ? null : intent.getStringExtra(EXTRA_ATTENDANCE);
        if (!validSession(nextToken, nextAttendanceId)) {
            finish("inactive", attendanceId, null);
            return START_NOT_STICKY;
        }
        if (!hasLocationPermission(this)) {
            finish("permission_required", nextAttendanceId, "휴대전화에서 위치 권한을 허용해주세요.");
            return START_NOT_STICKY;
        }
        try {
            Notification notification = trackingNotification();
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(NOTIFICATION_ID, notification);
        } catch (IllegalStateException | SecurityException error) {
            finish("error", nextAttendanceId, "앱을 다시 열어 위치 기록을 시작해주세요.");
            return START_NOT_STICKY;
        }
        if (nextToken.equals(token) && nextAttendanceId.equals(attendanceId)) {
            notifyStatus(this);
            attempt();
            return START_NOT_STICKY;
        }
        clearWork();
        token = nextToken;
        attendanceId = nextAttendanceId;
        lastRecordedAt = null;
        terminalStatus = false;
        publish(this, "tracking", attendanceId, null, "현재 위치를 확인하는 중입니다.");
        attempt();
        return START_NOT_STICKY;
    }

    private Notification trackingNotification() {
        Intent openApp = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(this, 0, openApp, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.tracking_icon)
                .setContentTitle(getString(R.string.tracking_notification_name))
                .setContentText(getString(R.string.tracking_notification_text))
                .setContentIntent(open)
                .setOngoing(true)
                .setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .build();
    }

    private void attempt() {
        if (token == null || listener != null || upload != null || SystemClock.elapsedRealtime() < dueAt) return;
        cancelWakeup();
        if (!hasLocationPermission(this)) {
            finish("permission_required", attendanceId, "휴대전화에서 위치 권한을 허용해주세요.");
            return;
        }
        fixWakeLock.acquire(TimeUnit.SECONDS.toMillis(50));
        bestFix = null;
        listener = new LocationListener() {
            @Override public void onLocationChanged(Location location) {
                if (listener != this || !usableFix(location)) return;
                if (bestFix == null || location.getAccuracy() < bestFix.getAccuracy()) bestFix = location;
                if (location.getAccuracy() <= 100) finishFix();
            }

            @Override public void onStatusChanged(String provider, int status, Bundle extras) { }
            @Override public void onProviderEnabled(String provider) { }
            @Override public void onProviderDisabled(String provider) { }
        };
        boolean registered = false;
        List<String> enabled = locationManager.getProviders(true);
        for (String provider : enabled) {
            boolean fused = Build.VERSION.SDK_INT >= 31 && LocationManager.FUSED_PROVIDER.equals(provider);
            if (!fused && !LocationManager.GPS_PROVIDER.equals(provider) && !LocationManager.NETWORK_PROVIDER.equals(provider)) continue;
            try {
                locationManager.requestLocationUpdates(provider, 0L, 0f, listener, Looper.getMainLooper());
                registered = true;
            } catch (IllegalArgumentException | SecurityException ignored) { }
        }
        if (registered) main.postDelayed(gpsTimeout, GPS_TIMEOUT_MS);
        else finishFix();
    }

    private static boolean usableFix(Location location) {
        long age = SystemClock.elapsedRealtimeNanos() - location.getElapsedRealtimeNanos();
        return age >= 0 && age <= TimeUnit.MILLISECONDS.toNanos(FRESH_FIX_MS)
                && location.hasAccuracy() && Float.isFinite(location.getAccuracy()) && location.getAccuracy() >= 0
                && Math.abs(location.getLatitude()) <= 90 && Math.abs(location.getLongitude()) <= 180;
    }

    private void finishFix() {
        Location fix = bestFix;
        cancelFix();
        if (token == null) return;
        if (fix == null || !usableFix(fix)) {
            retry("GPS 위치를 확인하지 못했습니다. 잠시 후 다시 시도합니다.");
            return;
        }
        String session = token;
        String shift = attendanceId;
        LocationUpload request = new LocationUpload();
        upload = request;
        io.execute(() -> {
            JSONObject result = null;
            try { result = request.send(session, shift, fix); }
            catch (IOException | JSONException ignored) { }
            JSONObject reply = result;
            main.post(() -> finishUpload(request, reply));
        });
    }

    private void finishUpload(LocationUpload request, JSONObject reply) {
        if (upload != request) return;
        upload = null;
        releaseWakeLock();
        if (reply == null) {
            retry("위치를 전송하지 못했습니다. 잠시 후 다시 시도합니다.");
            return;
        }
        String code = reply.optString("code");
        if ("session_expired".equals(code)) {
            finish("inactive", attendanceId, "로그인이 만료되었습니다. 앱에 다시 로그인해주세요.");
            return;
        }
        if ("inactive_shift".equals(code)) {
            finish("inactive", attendanceId, "근무가 종료되어 위치 기록을 중지했습니다.");
            return;
        }
        String recordedAt = reply.optString("recordedAt");
        if (!reply.optBoolean("ok") || recordedAt.isEmpty()) {
            retry("위치를 저장하지 못했습니다. 잠시 후 다시 시도합니다.");
            return;
        }
        lastRecordedAt = recordedAt;
        publish(this, "tracking", attendanceId, recordedAt, null);
        schedule(Math.max(1000L, Math.min(INTERVAL_MS, reply.optLong("retryAfterMs", INTERVAL_MS))));
    }

    private void retry(String message) {
        releaseWakeLock();
        publish(this, "error", attendanceId, lastRecordedAt, message);
        schedule(RETRY_MS);
    }

    private void schedule(long delayMs) {
        dueAt = SystemClock.elapsedRealtime() + delayMs;
        main.postDelayed(tick, delayMs);
        // The elapsed-realtime alarm covers deep sleep, when a Handler's clock stops.
        alarmManager.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, dueAt, wakeup);
    }

    private void cancelWakeup() {
        main.removeCallbacks(tick);
        alarmManager.cancel(wakeup);
        dueAt = 0;
    }

    private void cancelFix() {
        main.removeCallbacks(gpsTimeout);
        if (listener != null) {
            try { locationManager.removeUpdates(listener); }
            catch (SecurityException ignored) { }
        }
        listener = null;
        bestFix = null;
    }

    private void releaseWakeLock() { if (fixWakeLock.isHeld()) fixWakeLock.release(); }

    private void clearWork() {
        cancelWakeup();
        cancelFix();
        if (upload != null) upload.cancel();
        upload = null;
        releaseWakeLock();
    }

    private void finish(String state, String finishedAttendanceId, String message) {
        token = null;
        attendanceId = null;
        clearWork();
        terminalStatus = true;
        publish(this, state, finishedAttendanceId, null, message);
        stopSelf();
    }

    @Override public void onDestroy() {
        clearWork();
        token = null;
        attendanceId = null;
        if (activeService == this) activeService = null;
        io.shutdownNow();
        stopForeground(STOP_FOREGROUND_REMOVE);
        if (!terminalStatus) publish(this, "inactive", null, null);
        super.onDestroy();
    }
}
