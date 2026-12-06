package local.lanaudio;

import android.Manifest;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.widget.*;
import androidx.core.content.ContextCompat;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private EditText address, code;
    private RadioButton internal;
    private Button start, stop;
    private TextView status;
    private int generation;
    private boolean pairing, awaitingProjection, launching;
    private String pairedAddress, pairedToken;
    private volatile HttpURLConnection pairingConnection;
    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { launching = false; refreshStatus(); }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        int padding = dp(24);
        ScrollView scroll = new ScrollView(this);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(padding, dp(32), padding, dp(24));
        layout.setBackgroundColor(Color.rgb(12, 17, 21));
        scroll.addView(layout); setContentView(scroll);
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(0, insets.getSystemWindowInsetTop(), 0, insets.getSystemWindowInsetBottom());
            return insets;
        });
        TextView title = new TextView(this);
        title.setText("局域听\nLAN AUDIO"); title.setTextSize(30);
        title.setTextColor(Color.rgb(184, 243, 107)); layout.addView(title);
        TextView intro = new TextView(this);
        intro.setText("让手机声音，在电脑里听见。\n手机与电脑连接同一 Wi-Fi。");
        intro.setPadding(0, dp(24), 0, dp(16)); layout.addView(intro);
        address = new EditText(this); address.setHint("电脑地址，如 http://192.168.1.5:8787");
        address.setSingleLine(); address.setInputType(17);
        address.setText(getPreferences(MODE_PRIVATE).getString("address", "")); layout.addView(address);
        code = new EditText(this); code.setHint("电脑启动窗口中的 6 位配对码"); code.setInputType(2); layout.addView(code);
        RadioGroup modes = new RadioGroup(this);
        internal = new RadioButton(this); internal.setId(R.id.source_internal);
        internal.setText("手机内部声音 · 音乐 / 视频 / 游戏"); modes.addView(internal);
        RadioButton mic = new RadioButton(this); mic.setId(R.id.source_microphone); mic.setText("麦克风 · 说话与环境声音"); modes.addView(mic);
        modes.check(R.id.source_internal); layout.addView(modes);
        start = new Button(this); start.setText("配对并开始传音"); start.setOnClickListener(v -> begin()); layout.addView(start);
        stop = new Button(this); stop.setText("停止传音"); stop.setOnClickListener(v -> stopCapture()); layout.addView(stop);
        status = new TextView(this); status.setPadding(0, dp(16), 0, 0);
        status.setAccessibilityLiveRegion(android.view.View.ACCESSIBILITY_LIVE_REGION_POLITE); layout.addView(status);
        TextView note = new TextView(this);
        note.setText("内部音频需在系统弹窗中授权；部分应用禁止捕获，传输可能是静音。Android 15 QPR1 / 16 锁屏可能结束共享，需要重新授权。\n配对与音频使用局域网 HTTP，仅在可信 Wi-Fi 上使用。监听麦克风时建议电脑戴耳机，避免回声。");
        note.setTextSize(12); note.setPadding(0, dp(24), 0, 0); layout.addView(note);
        IntentFilter filter = new IntentFilter(AudioService.STATUS_ACTION);
        ContextCompat.registerReceiver(this, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
        refreshStatus();
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private void refreshStatus() {
        boolean busy = pairing || awaitingProjection || launching || AudioService.isActive();
        start.setEnabled(!busy); stop.setEnabled(busy);
        if (!pairing && !awaitingProjection) status.setText(AudioService.currentMessage());
    }
    private void show(String text) { if (!isDestroyed()) status.setText(text); }

    private void begin() {
        if (pairing || awaitingProjection || launching || AudioService.isActive()) return;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 10); return;
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && !getPreferences(MODE_PRIVATE).getBoolean("notificationAsked", false)) {
            getPreferences(MODE_PRIVATE).edit().putBoolean("notificationAsked", true).apply();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 11); return;
        }
        final String endpoint;
        final String pin = code.getText().toString().trim();
        final boolean playback = internal.isChecked();
        try {
            endpoint = address.getText().toString().trim().replaceAll("/+$", "");
            URI uri = URI.create(endpoint);
            if (!"http".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null
                    || !(uri.getPath() == null || uri.getPath().isEmpty()) || uri.getQuery() != null || uri.getFragment() != null
                    || uri.getPort() > 65535 || uri.getPort() == 0 || !pin.matches("[0-9]{6}")) throw new Exception();
        } catch (Exception invalid) { show("请输入完整的电脑 HTTP 地址和 6 位配对码。"); return; }
        pairing = true; final int attempt = ++generation; refreshStatus(); show("正在配对…");
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(endpoint + "/api/pair").openConnection();
                pairingConnection = connection;
                connection.setConnectTimeout(5000); connection.setReadTimeout(5000);
                connection.setInstanceFollowRedirects(false); connection.setRequestMethod("POST"); connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                byte[] body = new JSONObject().put("code", pin).toString().getBytes(StandardCharsets.UTF_8);
                connection.setFixedLengthStreamingMode(body.length);
                try (OutputStream output = connection.getOutputStream()) { output.write(body); }
                int response = connection.getResponseCode();
                if (response != 200) throw new IOException(response == 401 ? "配对码错误" : response == 429 ? "配对尝试过多，请一分钟后重试" : "电脑拒绝配对（HTTP " + response + "）");
                JSONObject result = new JSONObject(readText(connection.getInputStream()));
                if (result.optInt("sampleRate") != 48000 || result.optInt("channels") != 1 || !"s16le".equals(result.optString("format")))
                    throw new IOException("电脑音频协议不兼容，请更新电脑端");
                String token = result.getString("token");
                if (!token.matches("[a-fA-F0-9]{48}")) throw new IOException("无效的配对凭据");
                runOnUiThread(() -> {
                    if (isDestroyed() || attempt != generation) return;
                    pairing = false; pairedAddress = endpoint; pairedToken = token;
                    getPreferences(MODE_PRIVATE).edit().putString("address", endpoint).apply();
                    if (playback) {
                        awaitingProjection = true; refreshStatus(); show("请在系统弹窗中授权内部音频共享。");
                        MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
                        startActivityForResult(manager.createScreenCaptureIntent(), 20);
                    } else launch(null, 0);
                });
            } catch (Exception error) {
                runOnUiThread(() -> { if (isDestroyed() || attempt != generation) return;
                    pairing = false; refreshStatus(); show("连接失败：" + error.getMessage() + "。检查同一 Wi-Fi、电脑服务和 TCP 8787 防火墙权限。"); });
            } finally { if (connection != null) connection.disconnect(); if (pairingConnection == connection) pairingConnection = null; }
        }, "audio-pairing").start();
    }

    private void launch(Intent projection, int result) {
        awaitingProjection = false;
        Intent intent = new Intent(this, AudioService.class).putExtra("base", pairedAddress).putExtra("token", pairedToken).putExtra("result", result);
        if (projection != null) intent.putExtra("projection", projection);
        try { launching = true; startForegroundService(intent); show("正在启动音频采集…"); start.setEnabled(false); stop.setEnabled(true); }
        catch (Exception error) { launching = false; refreshStatus(); show("无法启动音频采集：" + error.getMessage()); }
    }
    private void stopCapture() {
        generation++; pairing = false; awaitingProjection = false; launching = false; pairedToken = null;
        HttpURLConnection connection = pairingConnection;
        if (connection != null) new Thread(connection::disconnect, "cancel-pairing").start();
        startService(new Intent(this, AudioService.class).setAction(AudioService.STOP_ACTION));
        refreshStatus(); show("正在停止…");
    }
    @Override protected void onResume() { super.onResume(); if (status != null) refreshStatus(); }
    @Override public void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == 20 && awaitingProjection) { awaitingProjection = false;
            if (result == RESULT_OK && data != null) launch(data, result);
            else { refreshStatus(); show("未授权内部音频采集。"); }
        }
    }
    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == 11 || (request == 10 && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED)) begin();
        else show("需要录音权限才能采集音频。");
    }
    static String readText(InputStream input) throws IOException {
        try (InputStream source = input; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[1024]; int count;
            while ((count = source.read(buffer)) != -1) { bytes.write(buffer, 0, count); if (bytes.size() > 4096) throw new IOException("电脑响应过大"); }
            return bytes.toString("UTF-8");
        }
    }
    @Override public void onDestroy() { generation++; unregisterReceiver(receiver); super.onDestroy(); }
}
