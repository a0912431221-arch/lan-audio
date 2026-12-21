package local.lanaudio;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.media.*;
import android.media.projection.*;
import android.os.*;
import java.io.*;
import java.net.*;
import java.util.UUID;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

public class AudioService extends Service {
    public static final String STATUS_ACTION = "local.lanaudio.STATUS";
    public static final String STOP_ACTION = "local.lanaudio.STOP";
    private static volatile boolean active;
    private static volatile String message = "打开电脑端，再点“自动寻找电脑”。也可填写地址和配对码手动连接。";
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile CaptureSession session;
    public static boolean isActive() { return active; }
    public static String currentMessage() { return message; }
    private void report(String text) {
        message = text;
        sendBroadcast(new Intent(STATUS_ACTION).setPackage(getPackageName()));
    }
    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) { stopSelf(startId); return START_NOT_STICKY; }
        CaptureSession current = session;
        if (STOP_ACTION.equals(intent.getAction())) {
            if (current != null) { current.startId = startId; report("正在停止传音…"); current.cancel(null); }
            else { active = false; report("已停止传音。"); stopSelf(startId); }
            return START_NOT_STICKY;
        }
        if (current != null) { current.startId = startId; return START_NOT_STICKY; }
        boolean internal = intent.hasExtra("projection");
        CaptureSession created = new CaptureSession(intent, startId, internal);
        session = created; active = true;
        try {
            NotificationManager notifications = getSystemService(NotificationManager.class);
            notifications.createNotificationChannel(new NotificationChannel("stream", "实时音频传输", NotificationManager.IMPORTANCE_LOW));
            PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
            PendingIntent stop = PendingIntent.getService(this, 0, new Intent(this, AudioService.class).setAction(STOP_ACTION), PendingIntent.FLAG_IMMUTABLE);
            Notification notification = new Notification.Builder(this, "stream")
                    .setContentTitle("局域听 · 音频采集中")
                    .setContentText("点击打开控制台，或点停止结束采集")
                    .setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentIntent(open).setOngoing(true)
                    .addAction(new Notification.Action.Builder(null, "停止", stop).build()).build();
            int type = internal ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                    : (Build.VERSION.SDK_INT >= 30 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : 0);
            startForeground(1, notification, type);
            report("正在连接电脑并启动采集…");
            new Thread(created, "audio-capture").start();
        } catch (Exception error) {
            session = null; active = false; report("无法启动采集：" + error.getMessage()); stopSelf(startId);
        }
        return START_NOT_STICKY;
    }

    private final class CaptureSession implements Runnable {
        private final Intent intent;
        private final boolean internal;
        private final String streamId = UUID.randomUUID().toString();
        private final AtomicBoolean canceled = new AtomicBoolean();
        private volatile int startId;
        private volatile HttpURLConnection upload, statusConnection;
        private volatile AudioRecord recorder;
        private MediaProjection projection;
        private PowerManager.WakeLock wake;
        private volatile long lastWrite;
        private long startedAt;
        private long lastWakeRenewed;
        private static final long WAKE_TIMEOUT_MS = 10 * 60 * 1000L;
        private static final long RECONNECT_BASE_DELAY_MS = 500L;
        private static final long RECONNECT_MAX_DELAY_MS = 5000L;
        private volatile boolean confirmed;
        private volatile boolean reconnectRequested;
        private volatile boolean reconnectMessageShown;
        private volatile String failure;
        private ScheduledExecutorService monitor;
        CaptureSession(Intent intent, int startId, boolean internal) { this.intent = intent; this.startId = startId; this.internal = internal; }

        void cancel(String reason) {
            if (!canceled.compareAndSet(false, true)) return;
            if (reason != null) failure = reason;
            new Thread(() -> {
                AudioRecord recording = recorder;
                if (recording != null) try { recording.stop(); } catch (IllegalStateException ignored) { }
                HttpURLConnection status = statusConnection;
                if (status != null) status.disconnect();
                HttpURLConnection connection = upload;
                if (connection != null) connection.disconnect();
            }, "audio-cancel").start();
        }

        @Override public void run() {
            try {
                String endpoint = intent.getStringExtra("base"), token = intent.getStringExtra("token");
                if (endpoint == null || token == null) throw new IOException("配对信息缺失，请重新配对");
                if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED)
                    throw new IOException("录音权限已撤回，请重新授权");
                wake = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LanAudio:stream");
                // Renew only while our stream is confirmed healthy; a stuck worker cannot hold it forever.
                wake.setReferenceCounted(false);
                wake.acquire(WAKE_TIMEOUT_MS);
                lastWakeRenewed = SystemClock.elapsedRealtime();
                AudioFormat format = new AudioFormat.Builder().setSampleRate(48000).setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build();
                int minimum = AudioRecord.getMinBufferSize(48000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                if (minimum <= 0) throw new IOException("设备不支持 48kHz 音频采集");
                int bufferBytes = Math.max(minimum, 3840);
                if (canceled.get()) return;
                if (internal) {
                    MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
                    projection = manager.getMediaProjection(intent.getIntExtra("result", Activity.RESULT_CANCELED), intent.getParcelableExtra("projection"));
                    if (projection == null) throw new IOException("内部音频授权无效，请重新开始");
                    projection.registerCallback(new MediaProjection.Callback() {
                        @Override public void onStop() { cancel("系统已结束内部音频共享（锁屏或授权被撤回）。请返回 App 重新授权。"); }
                    }, main);
                    AudioPlaybackCaptureConfiguration capture = new AudioPlaybackCaptureConfiguration.Builder(projection)
                            .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME)
                            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN).build();
                    if (canceled.get()) return;
                    recorder = new AudioRecord.Builder().setAudioFormat(format).setBufferSizeInBytes(bufferBytes)
                            .setAudioPlaybackCaptureConfig(capture).build();
                } else {
                    recorder = createMicrophone(format, bufferBytes);
                }
                if (canceled.get()) return;
                if (recorder.getState() != AudioRecord.STATE_INITIALIZED) throw new IOException("音频采集初始化失败");
                startedAt = lastWrite = SystemClock.elapsedRealtime();
                monitor = Executors.newSingleThreadScheduledExecutor();
                monitor.scheduleWithFixedDelay(() -> checkConnection(endpoint, token), 1, 1, TimeUnit.SECONDS);
                recorder.startRecording();
                if (recorder.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new IOException("系统未能启动录音");
                byte[] buffer = new byte[960];
                long reconnectDelay = RECONNECT_BASE_DELAY_MS;
                while (!canceled.get()) {
                    reconnectRequested = false;
                    try {
                        streamUntilReconnect(endpoint, token, buffer);
                        reconnectDelay = RECONNECT_BASE_DELAY_MS;
                    } catch (Exception error) {
                        if (canceled.get()) break;
                        requestReconnect(null);
                    }
                    if (!canceled.get()) {
                        SystemClock.sleep(reconnectDelay);
                        reconnectDelay = Math.min(RECONNECT_MAX_DELAY_MS, reconnectDelay * 2);
                    }
                }
            } catch (Exception error) { if (!canceled.get()) failure = "传音中断：" + error.getMessage(); }
            finally {
                canceled.set(true);
                if (monitor != null) monitor.shutdownNow();
                AudioRecord recording = recorder; recorder = null;
                if (recording != null) { try { recording.stop(); } catch (IllegalStateException ignored) { } recording.release(); }
                if (projection != null) projection.stop();
                if (upload != null) upload.disconnect();
                if (statusConnection != null) statusConnection.disconnect();
                synchronized (this) { if (wake != null && wake.isHeld()) wake.release(); }
                main.post(() -> {
                    if (session != this) return;
                    session = null; active = false;
                    report(failure == null ? "已停止传音。" : failure);
                    stopForeground(STOP_FOREGROUND_REMOVE); stopSelfResult(startId);
                });
            }
        }

        private void streamUntilReconnect(String endpoint, String token, byte[] buffer) throws IOException {
            HttpURLConnection connection = (HttpURLConnection) new URL(endpoint + "/api/audio").openConnection();
            upload = connection;
            try {
                connection.setConnectTimeout(5000); connection.setReadTimeout(5000); connection.setInstanceFollowRedirects(false);
                connection.setRequestMethod("POST"); connection.setDoOutput(true); connection.setChunkedStreamingMode(960);
                connection.setRequestProperty("Authorization", "Bearer " + token);
                connection.setRequestProperty("Content-Type", "application/octet-stream");
                connection.setRequestProperty("X-Stream-Id", streamId);
                try (OutputStream output = connection.getOutputStream()) {
                    while (!canceled.get() && !reconnectRequested) {
                        int count = recorder.read(buffer, 0, buffer.length, AudioRecord.READ_BLOCKING);
                        if (canceled.get() || reconnectRequested) break;
                        if (count < 0) throw new IOException("录音读取失败 " + count);
                        if (count > 0) {
                            if ((count & 1) != 0) throw new IOException("设备返回了不完整的音频采样");
                            output.write(buffer, 0, count); output.flush(); lastWrite = SystemClock.elapsedRealtime();
                        }
                    }
                }
            } finally {
                if (upload == connection) upload = null;
                connection.disconnect();
            }
        }

        @androidx.annotation.RequiresPermission(android.Manifest.permission.RECORD_AUDIO)
        private AudioRecord createMicrophone(AudioFormat format, int bufferBytes) {
            AudioRecord raw = null;
            try {
                raw = new AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.UNPROCESSED)
                        .setAudioFormat(format).setBufferSizeInBytes(bufferBytes).build();
                if (raw.getState() == AudioRecord.STATE_INITIALIZED) return raw;
            } catch (UnsupportedOperationException | IllegalArgumentException | IllegalStateException unsupported) {
                // Some devices reject the raw source in build() instead of returning an uninitialized recorder.
            }
            if (raw != null) raw.release();
            return new AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.MIC)
                    .setAudioFormat(format).setBufferSizeInBytes(bufferBytes).build();
        }

        private void checkConnection(String endpoint, String token) {
            if (canceled.get()) return;
            if (SystemClock.elapsedRealtime() - lastWrite > 8000) { requestReconnect("网络暂时不可用"); return; }
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(endpoint + "/api/status").openConnection(); statusConnection = connection;
                connection.setConnectTimeout(2000); connection.setReadTimeout(2000); connection.setInstanceFollowRedirects(false);
                connection.setRequestProperty("Authorization", "Bearer " + token);
                int response = connection.getResponseCode();
                if (response == 401) { cancel("电脑服务已重启，请重新连接"); return; }
                if (response != 200) throw new IOException("电脑状态查询失败（HTTP " + response + "）");
                JSONObject status = new JSONObject(MainActivity.readText(connection.getInputStream()));
                if (canceled.get()) return;
                if (streamId.equals(status.optString("activeStreamId"))) {
                    if (reconnectMessageShown) {
                        reconnectMessageShown = false;
                        report("已恢复连接，正在传音 · " + (internal ? "内部声音" : "麦克风"));
                    }
                    synchronized (this) {
                        if (!canceled.get() && SystemClock.elapsedRealtime() - lastWakeRenewed >= 60000) {
                            wake.acquire(WAKE_TIMEOUT_MS);
                            lastWakeRenewed = SystemClock.elapsedRealtime();
                        }
                    }
                    if (!confirmed) { confirmed = true; report("正在传音 · " + (internal ? "内部声音" : "麦克风") + " · 48 kHz / 单声道 / 10 ms 帧"); }
                } else if (status.optBoolean("streaming")) requestReconnect("电脑正在被另一台设备使用");
                else if (confirmed) requestReconnect("网络暂时不可用");
                else if (SystemClock.elapsedRealtime() - startedAt > 5000) requestReconnect("正在等待电脑接受音频");
            } catch (Exception error) { if (!canceled.get()) requestReconnect("网络暂时不可用"); }
            finally { if (connection != null) connection.disconnect(); statusConnection = null; }
        }

        private void requestReconnect(String reason) {
            if (canceled.get()) return;
            reconnectRequested = true;
            if (!reconnectMessageShown) {
                reconnectMessageShown = true;
                report(reason == null ? "网络中断，正在自动重连…" : reason + "，正在自动重连…");
            }
            HttpURLConnection connection = upload;
            if (connection != null) connection.disconnect();
        }
    }

    @Override public void onDestroy() {
        CaptureSession current = session;
        if (current != null) current.cancel(null);
        super.onDestroy();
    }
}
