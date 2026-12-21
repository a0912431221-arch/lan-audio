package local.lanaudio;

import android.Manifest;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.projection.MediaProjectionManager;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.View;
import android.widget.*;
import androidx.core.content.ContextCompat;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.UUID;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private EditText address, code;
    private RadioButton internal, mic;
    private Button discover, manual, start, stop;
    private TextView status;
    private int generation, pendingPermission;
    private boolean searching, pairing, awaitingProjection, launching;
    private String pairedAddress, pairedToken, discoveryRequestId;
    private long expiresAt;
    private Thread worker;
    private PairingClient pairingClient;
    private final Runnable expireRequest = () -> {
        if (discoveryRequestId != null) useManual("连接请求已过期，请重新寻找电脑或手动配对。");
    };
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
        intro.setText("手机和电脑接入同一局域网。\n选择声音来源，点“连接”后按系统提示授权传音。");
        intro.setPadding(0, dp(24), 0, dp(16)); layout.addView(intro);
        discover = new Button(this); discover.setText("自动寻找电脑"); discover.setOnClickListener(v -> discoverComputer()); layout.addView(discover);
        address = new EditText(this); address.setHint("电脑地址，如 http://192.168.1.5:8787");
        address.setSingleLine(); address.setInputType(17);
        address.setText(getPreferences(MODE_PRIVATE).getString("address", "")); layout.addView(address);
        code = new EditText(this); code.setHint("手动连接时填写电脑的 6 位配对码"); code.setInputType(2); layout.addView(code);
        manual = new Button(this); manual.setText("切换到手动配对");
        manual.setOnClickListener(v -> useManual("请填写电脑地址和 6 位配对码。")); layout.addView(manual);
        address.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) { }
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) { }
            @Override public void afterTextChanged(Editable text) {
                if (discoveryRequestId != null) useManual("已切换到手动配对，请填写 6 位配对码。");
            }
        });
        RadioGroup modes = new RadioGroup(this);
        internal = new RadioButton(this); internal.setId(R.id.source_internal);
        internal.setText("手机内部声音 · 音乐 / 视频 / 游戏"); modes.addView(internal);
        mic = new RadioButton(this); mic.setId(R.id.source_microphone); mic.setText("麦克风 · 说话与环境声音"); modes.addView(mic);
        modes.check(R.id.source_internal); layout.addView(modes);
        start = new Button(this); start.setText("连接"); start.setOnClickListener(v -> begin()); layout.addView(start);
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
        boolean busy = searching || pendingPermission != 0 || pairing || awaitingProjection || launching || AudioService.isActive();
        discover.setEnabled(!busy); start.setEnabled(!busy); stop.setEnabled(busy);
        address.setEnabled(!busy); code.setEnabled(!busy); internal.setEnabled(!busy); mic.setEnabled(!busy);
        code.setVisibility(discoveryRequestId == null ? View.VISIBLE : View.GONE);
        manual.setVisibility(searching || discoveryRequestId != null ? View.VISIBLE : View.GONE);
        if (!searching && !pairing && !awaitingProjection && discoveryRequestId == null && pendingPermission == 0)
            status.setText(AudioService.currentMessage());
    }
    private void show(String text) { if (!isDestroyed()) status.setText(text); }

    private void clearRequest() {
        status.removeCallbacks(expireRequest);
        discoveryRequestId = null; expiresAt = 0;
    }
    private void cancelPending() {
        generation++;
        if (worker != null) worker.interrupt();
        if (pairingClient != null) pairingClient.cancel();
        worker = null; pairingClient = null;
        searching = pairing = false; pendingPermission = 0;
        clearRequest();
    }
    private void useManual(String message) {
        cancelPending(); refreshStatus(); show(message);
    }
    private boolean current(int attempt) {
        return attempt == generation && !isFinishing() && !isDestroyed();
    }

    private void discoverComputer() {
        if (!discover.isEnabled()) return;
        cancelPending();
        final int attempt = generation;
        searching = true; refreshStatus(); show("正在寻找局域网电脑…");
        worker = new Thread(() -> {
            WifiManager.MulticastLock multicastLock = null;
            try (DatagramSocket socket = new DatagramSocket()) {
                WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
                if (wifi != null) {
                    multicastLock = wifi.createMulticastLock("LanAudioDiscovery");
                    multicastLock.setReferenceCounted(false);
                    multicastLock.acquire();
                }
                socket.setBroadcast(true); socket.setSoTimeout(350);
                String requestId = UUID.randomUUID().toString().replace("-", "");
                byte[] query = ("LAN_AUDIO_DISCOVER_V1:" + requestId).getBytes(StandardCharsets.UTF_8);
                List<InetAddress> targets = discoveryTargets();
                byte[] responseBytes = new byte[128]; DatagramPacket response = new DatagramPacket(responseBytes, responseBytes.length);
                long started = SystemClock.elapsedRealtime();
                while (!Thread.currentThread().isInterrupted() && SystemClock.elapsedRealtime() - started < 1400) {
                    for (InetAddress target : targets)
                        socket.send(new DatagramPacket(query, query.length, target, 8789));
                    long roundEnds = SystemClock.elapsedRealtime() + 300;
                    try {
                        while (SystemClock.elapsedRealtime() < roundEnds) {
                            response.setLength(responseBytes.length); socket.receive(response);
                        String message = new String(response.getData(), response.getOffset(), response.getLength(), StandardCharsets.UTF_8);
                        String prefix = "LAN_AUDIO_HERE_V1:";
                        if (!message.startsWith(prefix)) continue;
                        String[] fields = message.substring(prefix.length()).split(":", 2);
                        if (fields.length != 2 || !requestId.equals(fields[1])) continue;
                        int port = Integer.parseInt(fields[0]);
                        if (port < 1 || port > 65535) continue;
                        String endpoint = "http://" + response.getAddress().getHostAddress() + ":" + port;
                        runOnUiThread(() -> {
                            if (!current(attempt)) return;
                            searching = false; worker = null;
                            address.setText(endpoint); getPreferences(MODE_PRIVATE).edit().putString("address", endpoint).apply();
                            discoveryRequestId = requestId; expiresAt = started + 60000;
                            status.postDelayed(expireRequest, Math.max(0, expiresAt - SystemClock.elapsedRealtime()));
                            refreshStatus(); show("已找到电脑。选择声音来源后点“连接”，并在电脑点“允许并监听”。");
                        });
                        return;
                        }
                    } catch (SocketTimeoutException | NumberFormatException ignored) { }
                }
                runOnUiThread(() -> { if (current(attempt)) useManual("未找到电脑，请检查同一 Wi-Fi 或手动配对。"); });
            } catch (Exception error) {
                runOnUiThread(() -> { if (current(attempt)) useManual("自动寻找失败，请手动配对。"); });
            } finally {
                if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
            }
        }, "lan-audio-discovery");
        worker.start();
    }

    private List<InetAddress> discoveryTargets() {
        List<InetAddress> targets = new ArrayList<>();
        addDiscoveryTarget(targets, "255.255.255.255");
        String remembered = getPreferences(MODE_PRIVATE).getString("address", "");
        try {
            URI uri = URI.create(remembered);
            if (uri.getHost() != null) addDiscoveryTarget(targets, uri.getHost());
        } catch (Exception ignored) { }
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface network = interfaces.nextElement();
                if (!network.isUp() || network.isLoopback()) continue;
                for (InterfaceAddress address : network.getInterfaceAddresses()) {
                    InetAddress broadcast = address.getBroadcast();
                    if (broadcast != null) addDiscoveryTarget(targets, broadcast.getHostAddress());
                }
            }
        } catch (Exception ignored) { }
        return targets;
    }

    private static void addDiscoveryTarget(List<InetAddress> targets, String host) {
        try {
            InetAddress address = InetAddress.getByName(host);
            for (InetAddress existing : targets) if (existing.equals(address)) return;
            targets.add(address);
        } catch (Exception ignored) { }
    }

    private void begin() {
        if (searching || pendingPermission != 0 || pairing || awaitingProjection || launching || AudioService.isActive()) return;
        if (discoveryRequestId != null && SystemClock.elapsedRealtime() >= expiresAt) { expireRequest.run(); return; }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingPermission = 10; refreshStatus();
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 10); return;
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && !getPreferences(MODE_PRIVATE).getBoolean("notificationAsked", false)) {
            getPreferences(MODE_PRIVATE).edit().putBoolean("notificationAsked", true).apply();
            pendingPermission = 11; refreshStatus();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 11); return;
        }
        final String endpoint;
        final String pin = code.getText().toString().trim();
        final String requestId = discoveryRequestId;
        final boolean playback = internal.isChecked();
        try {
            endpoint = address.getText().toString().trim().replaceAll("/+$", "");
            URI uri = URI.create(endpoint);
            if (!"http".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null
                    || !(uri.getPath() == null || uri.getPath().isEmpty()) || uri.getQuery() != null || uri.getFragment() != null
                || uri.getPort() > 65535 || uri.getPort() == 0 || (requestId == null && !pin.matches("[0-9]{6}"))) throw new Exception();
        } catch (Exception invalid) { useManual("请输入完整的电脑 HTTP 地址和 6 位配对码。"); return; }
        pairing = true; final int attempt = ++generation; refreshStatus();
        show(requestId == null ? "正在连接…" : "等待电脑点“允许并监听”，无需再次点击连接。");
        final long deadline = expiresAt;
        final PairingClient client = new PairingClient();
        pairingClient = client;
        worker = new Thread(() -> {
            try {
                JSONObject pair = new JSONObject(); if (requestId != null) pair.put("requestId", requestId); else pair.put("code", pin);
                byte[] body = pair.toString().getBytes(StandardCharsets.UTF_8);
                JSONObject result = new JSONObject(client.exchange(endpoint, body, deadline));
                if (result.optInt("sampleRate") != 48000 || result.optInt("channels") != 1 || !"s16le".equals(result.optString("format")))
                    throw new IOException("电脑音频协议不兼容，请更新电脑端");
                String token = result.getString("token");
                if (!token.matches("[a-fA-F0-9]{48}")) throw new IOException("无效的配对凭据");
                runOnUiThread(() -> {
                    if (!current(attempt)) return;
                    if (deadline != 0 && SystemClock.elapsedRealtime() >= deadline) { expireRequest.run(); return; }
                    worker = null; pairingClient = null; pairing = false;
                    pairedAddress = endpoint; pairedToken = token; clearRequest();
                    getPreferences(MODE_PRIVATE).edit().putString("address", endpoint).apply();
                    if (playback) {
                        awaitingProjection = true; refreshStatus(); show("请在系统弹窗中授权内部音频共享。");
                        MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
                        startActivityForResult(manager.createScreenCaptureIntent(), 20);
                    } else launch(null, 0);
                });
            } catch (Exception error) {
                runOnUiThread(() -> { if (current(attempt)) useManual("连接失败：" + error.getMessage()); });
            }
        }, "audio-pairing");
        worker.start();
    }

    static final class PairingClient {
        private volatile HttpURLConnection active;
        private volatile boolean canceled;

        void cancel() {
            canceled = true;
            HttpURLConnection connection = active;
            if (connection != null) new Thread(connection::disconnect, "cancel-pairing").start();
        }

        String exchange(String endpoint, byte[] body, long deadline) throws IOException, InterruptedException {
            URL url = new URL(endpoint + "/api/pair");
            while (!canceled && !Thread.currentThread().isInterrupted()) {
                long remaining = deadline == 0 ? 5000 : deadline - SystemClock.elapsedRealtime();
                if (remaining <= 0) break;
                HttpURLConnection connection = (HttpURLConnection) url.openConnection();
                active = connection;
                try {
                    if (canceled) throw new InterruptedException();
                    int timeout = (int) Math.min(5000, remaining);
                    connection.setConnectTimeout(timeout); connection.setReadTimeout(timeout);
                    connection.setInstanceFollowRedirects(false); connection.setRequestMethod("POST"); connection.setDoOutput(true);
                    connection.setRequestProperty("Content-Type", "application/json");
                    connection.setFixedLengthStreamingMode(body.length);
                    try (OutputStream output = connection.getOutputStream()) { output.write(body); }
                    int response = connection.getResponseCode();
                    if (response == 200) return readText(connection.getInputStream());
                    if (response == 403 || response == 410) throw new IOException("电脑已拒绝或请求已过期，请重新寻找电脑。");
                    if (response == 401) throw new IOException("配对码错误。");
                    if (response == 429) throw new IOException("尝试过多，请一分钟后重试。");
                    if (response != 202 || deadline == 0) throw new IOException("电脑未接受连接（HTTP " + response + "）。");
                } finally {
                    active = null; connection.disconnect();
                }
                Thread.sleep(Math.min(1000, Math.max(0, deadline - SystemClock.elapsedRealtime())));
            }
            if (canceled || Thread.currentThread().isInterrupted()) throw new InterruptedException();
            throw new IOException("连接请求已过期，请重新寻找电脑。");
        }
    }

    private void launch(Intent projection, int result) {
        awaitingProjection = false;
        Intent intent = new Intent(this, AudioService.class).putExtra("base", pairedAddress).putExtra("token", pairedToken).putExtra("result", result);
        if (projection != null) intent.putExtra("projection", projection);
        try { launching = true; refreshStatus(); startForegroundService(intent); show("正在启动音频采集…"); }
        catch (Exception error) { launching = false; refreshStatus(); show("无法启动音频采集：" + error.getMessage()); }
    }
    private void stopCapture() {
        boolean stopService = launching || AudioService.isActive();
        cancelPending(); awaitingProjection = false; launching = false; pairedToken = null;
        if (!stopService) { refreshStatus(); show("已取消连接。"); return; }
        startService(new Intent(this, AudioService.class).setAction(AudioService.STOP_ACTION));
        refreshStatus(); show("正在停止…");
    }
    @Override protected void onResume() {
        super.onResume();
        if (discoveryRequestId != null && SystemClock.elapsedRealtime() >= expiresAt) expireRequest.run();
        else if (status != null) refreshStatus();
    }
    @Override public void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == 20 && awaitingProjection) { awaitingProjection = false;
            if (result == RESULT_OK && data != null) launch(data, result);
            else { refreshStatus(); show("未授权内部音频采集。"); }
        }
    }
    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request != pendingPermission || pendingPermission == 0) return;
        pendingPermission = 0;
        if (request == 11 || (request == 10 && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED)) begin();
        else useManual("需要录音权限才能采集音频。");
    }
    static String readText(InputStream input) throws IOException {
        try (InputStream source = input; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[1024]; int count;
            while ((count = source.read(buffer)) != -1) { bytes.write(buffer, 0, count); if (bytes.size() > 4096) throw new IOException("电脑响应过大"); }
            return bytes.toString("UTF-8");
        }
    }
    @Override public void onDestroy() { cancelPending(); unregisterReceiver(receiver); super.onDestroy(); }
}
