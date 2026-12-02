package kr.co.dongbumt.erp.driver;

import android.location.Location;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

final class LocationUpload {
    private static final String ENDPOINT = "https://hdwjwtmbsxfjrlvicgnn.supabase.co/rest/v1/rpc/dbmt_driver_record_location";
    private static final String PUBLISHABLE_KEY = "sb_publishable_40Sg1P9a5KKA-2pXtzXJZA_qSXDqPZg";
    private volatile HttpURLConnection connection;
    private volatile boolean cancelled;

    JSONObject send(String token, String attendanceId, Location location) throws IOException, JSONException {
        JSONObject payload = new JSONObject()
                .put("p_token", token)
                .put("p_attendance_id", attendanceId)
                .put("p_latitude", location.getLatitude())
                .put("p_longitude", location.getLongitude())
                .put("p_accuracy_m", location.getAccuracy());
        byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
        HttpURLConnection request = (HttpURLConnection) new URL(ENDPOINT).openConnection();
        connection = request;
        try {
            if (cancelled) throw new IOException("Location upload cancelled");
            request.setInstanceFollowRedirects(false);
            request.setConnectTimeout(7000);
            request.setReadTimeout(9000);
            request.setRequestMethod("POST");
            request.setRequestProperty("apikey", PUBLISHABLE_KEY);
            request.setRequestProperty("Authorization", "Bearer " + PUBLISHABLE_KEY);
            request.setRequestProperty("Content-Type", "application/json");
            request.setFixedLengthStreamingMode(bytes.length);
            request.setDoOutput(true);
            try (OutputStream out = request.getOutputStream()) { out.write(bytes); }
            if (request.getResponseCode() != 200) throw new IOException("Location upload failed");
            try (InputStream body = request.getInputStream(); ByteArrayOutputStream response = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[1024];
                int read;
                while ((read = body.read(buffer)) != -1) {
                    if (response.size() + read > 8192) throw new IOException("Location response is too large");
                    response.write(buffer, 0, read);
                }
                return new JSONObject(new String(response.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            request.disconnect();
            connection = null;
        }
    }

    void cancel() {
        cancelled = true;
        HttpURLConnection request = connection;
        if (request != null) request.disconnect();
    }
}
