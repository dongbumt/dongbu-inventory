package kr.co.dongbumt.erp.driver;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.GeolocationPermissions;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.util.Collections;

public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://dongbumt.github.io";
    private static final String PAGE_PATH = "/dongbu-inventory/driver-attendance.html";
    private static final String PAGE = ORIGIN + PAGE_PATH + "?native=1";
    private static final int LOCATION_PERMISSION = 101;
    private static final int NOTIFICATION_PERMISSION = 102;
    private static final int PHOTO_REQUEST = 103;

    private final BroadcastReceiver trackingUpdates = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { sendTrackingStatus(); }
    };

    private WebView webView;
    private boolean resumed;
    private boolean locationAsked;
    private boolean locationRequestInFlight;
    private boolean locationDenied;
    private boolean notificationAsked;
    private String geolocationOrigin;
    private GeolocationPermissions.Callback geolocationCallback;
    private String pendingToken;
    private String pendingAttendanceId;
    private ValueCallback<Uri[]> photoCallback;
    private Uri cameraUri;
    private File cameraFile;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout content = new FrameLayout(this);
        content.setBackgroundColor(Color.rgb(243, 245, 247));
        setContentView(content);
        if (Build.VERSION.SDK_INT >= 35) {
            content.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safeArea = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets keyboard = insets.getInsets(WindowInsets.Type.ime());
                view.setPadding(safeArea.left, safeArea.top, safeArea.right, Math.max(safeArea.bottom, keyboard.bottom));
                return insets;
            });
        }
        webView = new WebView(this);
        if (!installDriverBridge()) {
            webView.destroy();
            webView = null;
            TextView note = new TextView(this);
            note.setText(R.string.unsupported_webview);
            int inset = Math.round(24 * getResources().getDisplayMetrics().density);
            note.setPadding(inset, inset, inset, inset);
            content.addView(note);
            return;
        }

        content.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!request.isForMainFrame()) return true;
                if (trustedPage(uri.toString())) return false;
                if (request.hasGesture() && "https".equals(uri.getScheme())) openExternalLink(uri);
                return true;
            }

            @Override public void onPageFinished(WebView view, String url) { sendTrackingStatus(); }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                if (!trustedOrigin(Uri.parse(origin)) || !trustedPage(webView.getUrl())) {
                    callback.invoke(origin, false, false);
                } else if (TrackingService.hasLocationPermission(MainActivity.this)) {
                    callback.invoke(origin, true, false);
                } else {
                    if (geolocationCallback != null) geolocationCallback.invoke(geolocationOrigin, false, false);
                    geolocationOrigin = origin;
                    geolocationCallback = callback;
                    askLocationPermission();
                }
            }

            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!trustedPage(view.getUrl())) return false;
                return showImageChooser(callback, params.isCaptureEnabled());
            }
        });
        webView.loadUrl(PAGE);
    }

    private boolean installDriverBridge() {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, "DBMTDriverNative", Collections.singleton(ORIGIN),
                    (view, message, sourceOrigin, isMainFrame, reply) -> {
                        if (isMainFrame && trustedOrigin(sourceOrigin) && trustedPage(view.getUrl())
                                && message.getType() == WebMessageCompat.TYPE_STRING) {
                            onBridgeMessage(message.getData());
                        }
                    });
            return true;
        }
        return false;
    }

    @Override protected void onStart() {
        super.onStart();
        IntentFilter filter = new IntentFilter(TrackingService.STATUS_ACTION);
        ContextCompat.registerReceiver(this, trackingUpdates, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        if (webView != null) webView.onResume();
        startPendingTracking(false);
        sendTrackingStatus();
    }

    @Override protected void onPause() {
        resumed = false;
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override protected void onStop() {
        unregisterReceiver(trackingUpdates);
        super.onStop();
    }

    @Override protected void onDestroy() {
        if (photoCallback != null) photoCallback.onReceiveValue(null);
        clearCameraFile();
        if (webView != null) {
            if (webView.getParent() instanceof ViewGroup parent) parent.removeView(webView);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private static boolean trustedOrigin(Uri uri) {
        return "https".equals(uri.getScheme()) && "dongbumt.github.io".equals(uri.getHost())
                && uri.getEncodedUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    private static boolean trustedPage(String url) {
        if (url == null) return false;
        Uri uri = Uri.parse(url);
        return trustedOrigin(uri) && PAGE_PATH.equals(uri.getEncodedPath());
    }

    private void openExternalLink(Uri uri) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
        catch (ActivityNotFoundException ignored) { }
    }

    private void onBridgeMessage(String raw) {
        if (raw == null || raw.length() > 1024) return;
        try {
            JSONObject message = new JSONObject(raw);
            switch (message.optString("type")) {
                case "start":
                    String token = message.optString("token");
                    String attendanceId = message.optString("attendanceId");
                    if (!TrackingService.validSession(token, attendanceId)) return;
                    pendingToken = token;
                    pendingAttendanceId = attendanceId;
                    startPendingTracking(message.optBoolean("interactive"));
                    break;
                case "stop":
                    pendingToken = null;
                    pendingAttendanceId = null;
                    locationDenied = false;
                    stopService(new Intent(this, TrackingService.class));
                    TrackingService.publish(this, "inactive", null, null);
                    break;
                case "status":
                    sendTrackingStatus();
                    break;
                default:
                    break;
            }
        } catch (JSONException ignored) { }
    }

    private void startPendingTracking(boolean interactive) {
        if (pendingToken == null || !resumed) return;
        if (!TrackingService.hasLocationPermission(this)) {
            if (interactive && locationDenied && !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION)) {
                openAppSettings();
            } else if (interactive || !locationDenied) {
                askLocationPermission();
            }
            sendTrackingStatus();
            return;
        }

        String attendanceId = pendingAttendanceId;
        Intent start = new Intent(this, TrackingService.class)
                .putExtra(TrackingService.EXTRA_TOKEN, pendingToken)
                .putExtra(TrackingService.EXTRA_ATTENDANCE, attendanceId);
        pendingToken = null;
        pendingAttendanceId = null;
        try {
            startForegroundService(start);
            if (Build.VERSION.SDK_INT >= 33 && !notificationAsked
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                notificationAsked = true;
                requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, NOTIFICATION_PERMISSION);
            }
        } catch (IllegalStateException | SecurityException error) {
            TrackingService.publish(this, "error", attendanceId, null, "앱을 다시 열어 위치 기록을 시작해주세요.");
        }
    }

    private void askLocationPermission() {
        if (locationRequestInFlight) return;
        if (locationAsked && locationDenied
                && !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION)) {
            if (geolocationCallback != null) {
                deliverGeolocationPermission(false);
                new AlertDialog.Builder(this).setMessage("출근과 퇴근을 등록하려면 휴대전화 설정에서 위치 권한을 허용해주세요.")
                        .setNegativeButton("닫기", null).setPositiveButton("설정 열기", (dialog, which) -> openAppSettings()).show();
            }
            return;
        }
        locationAsked = true;
        locationRequestInFlight = true;
        requestPermissions(new String[] { Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION }, LOCATION_PERMISSION);
    }

    private void openAppSettings() {
        startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
    }

    private void deliverGeolocationPermission(boolean allowed) {
        if (geolocationCallback == null) return;
        geolocationCallback.invoke(geolocationOrigin, allowed && webView != null && trustedPage(webView.getUrl()), false);
        geolocationCallback = null;
        geolocationOrigin = null;
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != LOCATION_PERMISSION) return;
        locationRequestInFlight = false;
        locationDenied = !TrackingService.hasLocationPermission(this);
        deliverGeolocationPermission(!locationDenied);
        if (!locationDenied) startPendingTracking(false);
        sendTrackingStatus();
    }

    private void sendTrackingStatus() {
        if (pendingToken != null && !TrackingService.hasLocationPermission(this)) {
            sendStatus("{\"state\":\"permission_required\",\"attendanceId\":" + JSONObject.quote(pendingAttendanceId)
                    + ",\"message\":\"휴대전화에서 위치 권한을 허용해주세요.\"}");
        } else {
            sendStatus(TrackingService.status());
        }
    }

    private void sendStatus(String json) {
        if (webView == null || !trustedPage(webView.getUrl())) return;
        webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('dbmt-native-tracking-status',{detail:JSON.parse("
                + JSONObject.quote(json) + ")}));", null);
    }

    private boolean showImageChooser(ValueCallback<Uri[]> callback, boolean capture) {
        if (photoCallback != null) photoCallback.onReceiveValue(null);
        clearCameraFile();
        photoCallback = callback;
        if (capture) {
            try {
                File directory = new File(getCacheDir(), "driver-temperature");
                if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Camera cache unavailable");
                File[] previous = directory.listFiles();
                if (previous != null) for (File photo : previous) photo.delete();
                cameraFile = File.createTempFile("photo-", ".jpg", directory);
                cameraUri = FileProvider.getUriForFile(this, getPackageName() + ".temperature", cameraFile);
                Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
                camera.setClipData(ClipData.newRawUri("temperature", cameraUri));
                camera.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                startActivityForResult(camera, PHOTO_REQUEST);
                return true;
            } catch (ActivityNotFoundException | IOException ignored) {
                clearCameraFile();
            }
        }
        try {
            Intent gallery = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*");
            startActivityForResult(gallery, PHOTO_REQUEST);
        } catch (ActivityNotFoundException error) {
            photoCallback.onReceiveValue(null);
            photoCallback = null;
        }
        return true;
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PHOTO_REQUEST || photoCallback == null) return;
        Uri[] selected = null;
        if (cameraUri != null) {
            revokeUriPermission(cameraUri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            if (resultCode == RESULT_OK && cameraFile.length() > 0) selected = new Uri[] { cameraUri };
            else clearCameraFile();
        } else {
            selected = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
        }
        photoCallback.onReceiveValue(selected);
        photoCallback = null;
    }

    private void clearCameraFile() {
        if (cameraFile != null) cameraFile.delete();
        cameraFile = null;
        cameraUri = null;
    }
}
