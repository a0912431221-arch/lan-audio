package local.lanaudio;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.media.*;
import android.media.projection.*;
import android.os.*;
import java.io.*;
import java.net.*;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

public class AudioService extends Service {
    public static final String STATUS_ACTION = "local.lanaudio.STATUS";
    public static final String STOP_ACTION = "local.lanaudio.STOP";
    static final String WAIT_FOR_PC = "waitForPc";
    private static volatile boolean active;
    private static volatile String message = "授权后会显示手机地址。只有你允许的电脑才能收到声音。";
    private static volatile Share share;

    static final class Share {
        final boolean internal;
        final String network;
        final PhoneAudioServer.State state;
        final List<PhoneAddress> addresses;
        final Consumer<PhoneAddress> select;
        Share(boolean internal, String network, PhoneAudioServer.State state,
              List<PhoneAddress> addresses, Consumer<PhoneAddress> select) {
            this.internal = internal; this.network = network; this.state = state;
            this.addresses = addresses; this.select = select;
        }
    }

    static Share currentShare() { return share; }
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile CaptureSession session;
    public static boolean isActive() { return active; }
    public static String currentMessage() { return message; }
    private void report(String text) {
        message = text;
        sendBroadcast(new Intent(STATUS_ACTION).setPackage(getPackageName()));
    }
    @Override public IBinder onBind(Intent intent) { return null; }

    private Notification notification(boolean internal, String detail) {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 0, new Intent(this, AudioService.class).setAction(STOP_ACTION), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, "stream")
                .setContentTitle(internal ? "局域听 · 正在采集内部声音" : "局域听 · 正在采集麦克风")
                .setContentText(detail).setOnlyAlertOnce(true)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentIntent(open).setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "停止", stop).build()).build();
    }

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
            int type = internal ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                    : (Build.VERSION.SDK_INT >= 30 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : 0);
            startForeground(1, notification(internal, "点击打开控制台，或点停止结束采集"), type);
            report(created.waiting ? "正在启动采集，获取手机地址…" : "正在连接电脑并启动采集…");
            new Thread(created, "audio-capture").start();
        } catch (Exception error) {
            session = null; active = false; report("无法启动采集，请检查系统录音或投影授权。"); stopSelf(startId);
        }
        return START_NOT_STICKY;
    }

    private final class CaptureSession implements Runnable {
        private final Intent intent;
        private final boolean internal, waiting;
        private final String streamId = UUID.randomUUID().toString();
        private final AtomicBoolean canceled = new AtomicBoolean();
        private volatile int startId;
        private final SavedComputer saved = new SavedComputer(AudioService.this);
        private final LatestPcm frames = new LatestPcm();
        private volatile Thread sender, captureThread;
        private volatile LanClient activeClient;
        private volatile PhoneAudioServer phone;
        private volatile PhoneAddress target;
        private final Object addressLock = new Object();
        private volatile String networkIssue, preferredInterface;
        private volatile List<PhoneAddress> addresses = Collections.emptyList();
        private List<PhoneAddress> shownAddresses;
        private PhoneAudioServer.State shownState;
        private String shownIssue;
        private volatile AudioRecord recorder;
        private volatile MediaProjection projection;
        private PowerManager.WakeLock wake;
        private long lastWakeRenewed;
        private static final long WAKE_TIMEOUT_MS = 10 * 60 * 1000L;
        private volatile String failure;
        private final ScheduledExecutorService monitor = Executors.newScheduledThreadPool(2);
        private Attempt currentAttempt;

        CaptureSession(Intent intent, int startId, boolean internal) {
            this.intent = intent; this.startId = startId; this.internal = internal;
            waiting = intent.getBooleanExtra(WAIT_FOR_PC, false);
        }

        void cancel(String reason) {
            synchronized (this) {
                if (!canceled.compareAndSet(false, true)) return;
                failure = reason;
            }
            Thread upload = sender;
            if (upload != null) upload.interrupt();
            Thread capture = captureThread;
            if (capture != null && capture != Thread.currentThread()) capture.interrupt();
            monitor.shutdownNow();
            PhoneAudioServer server = phone;
            if (server != null) server.close();
            LanClient client = activeClient;
            if (client != null) client.close();
            // Stop a blocking AudioRecord.read even during discovery, backoff or a blocked TCP write.
            new Thread(() -> {
                AudioRecord recording = recorder;
                if (recording != null) try { recording.stop(); } catch (IllegalStateException ignored) { }
            }, "audio-cancel").start();
        }

        @Override public void run() {
            captureThread = Thread.currentThread();
            try {
                String endpoint = intent.getStringExtra("base"), token = intent.getStringExtra("token");
                String deviceId = intent.getStringExtra("deviceId");
                TrustedPeer peer = deviceId == null ? null : saved.peer();
                if (deviceId != null && (peer == null || !deviceId.equals(peer.id)))
                    throw new IOException("配对已取消，请重新配对");
                if (!waiting && (endpoint == null || token == null)) throw new IOException("配对信息缺失，请重新配对");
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
                recorder.startRecording();
                if (recorder.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new IOException("系统未能启动录音");
                if (waiting) {
                    synchronized (this) {
                        if (canceled.get()) return;
                        phone = new PhoneAudioServer(() -> main.post(this::publishShare), SystemClock::elapsedRealtime);
                    }
                    monitor.scheduleWithFixedDelay(this::refreshAddress, 0, 1500, TimeUnit.MILLISECONDS);
                } else {
                    LanClient.Link initial = new LanClient.Link(endpoint, token, peer, intent.getLongExtra("wifi", 0));
                    sender = new Thread(() -> send(initial), "audio-upload");
                    sender.start();
                }
                byte[] buffer = new byte[LatestPcm.FRAME_BYTES];
                long lastRead = SystemClock.elapsedRealtime();
                while (!canceled.get()) {
                    int count = recorder.read(buffer, 0, buffer.length, AudioRecord.READ_BLOCKING);
                    if (canceled.get()) break;
                    if (count == 0) {
                        if (recorder.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING
                                || SystemClock.elapsedRealtime() - lastRead >= 2000)
                            throw new IOException("录音已被系统停止，请重新授权");
                        SystemClock.sleep(5);
                        continue;
                    }
                    lastRead = SystemClock.elapsedRealtime();
                    if (waiting) phone.offer(buffer, count);
                    else frames.offer(buffer, count);
                }
            } catch (IOException error) { cancel("传音中断，" + error.getMessage()); }
            catch (SecurityException revoked) { cancel("录音或投影授权已撤回，请重新授权。"); }
            catch (RuntimeException error) { cancel("系统无法继续采集声音，请检查音频权限。"); }
            finally {
                cancel(null);
                AudioRecord recording = recorder; recorder = null;
                if (recording != null) {
                    try { recording.stop(); } catch (IllegalStateException ignored) { }
                    recording.release();
                }
                if (projection != null) try { projection.stop(); } catch (RuntimeException ignored) { }
                synchronized (this) { if (wake != null && wake.isHeld()) wake.release(); }
                main.post(() -> {
                    if (session != this) return;
                    session = null; active = false; share = null;
                    report(failure == null ? "已停止传音。" : failure);
                    stopForeground(STOP_FOREGROUND_REMOVE); stopSelfResult(startId);
                });
            }
        }

        private synchronized void progress(String text) {
            if (!canceled.get()) report(text);
        }

        /** Keep the capture and approval alive across Wi-Fi loss, never the old listener or PCM. */
        private void refreshAddress() {
            synchronized (addressLock) { updateAddress(); }
        }

        private void selectAddress(PhoneAddress choice) {
            if (canceled.get() || !addresses.contains(choice)) return;
            preferredInterface = choice.interfaceName;
            try { monitor.execute(this::refreshAddress); }
            catch (RejectedExecutionException stopped) { /* The user ended capture as the picker closed. */ }
        }

        private void updateAddress() {
            if (canceled.get()) return;
            if (phone.isClosed()) {
                cancel("手机端连接服务已停止，请重新开启共享。"); return;
            }
            if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                cancel("录音权限已撤回，请重新授权。"); return;
            }
            try (LanClient routes = new LanClient(AudioService.this)) {
                addresses = routes.phoneAddresses();
                PhoneAddress next = PhoneAddress.selected(addresses, preferredInterface);
                if (canceled.get()) return;
                if (next == null) {
                    networkIssue = "未找到手机地址。请接入 Wi-Fi 或开启手机热点，连接后会自动更新。";
                    target = null;
                    if (phone.state().address != null) phone.unbind();
                } else if (!next.equals(target) || phone.state().address == null) {
                    target = next;
                    networkIssue = null;
                    phone.listen(next.ip, PhoneAudioServer.PORT);
                }
                if (phone.state().connected != null) renewWake();
            } catch (IOException | RuntimeException unavailable) {
                if (canceled.get()) return;
                networkIssue = "手机地址暂时不可用，正在重试。请检查局域网权限和 Wi-Fi。";
                target = null;
                phone.unbind();
            }
            main.post(this::publishShare);
        }

        private void publishShare() {
            if (session != this || canceled.get()) return;
            PhoneAudioServer.State state = phone.state();
            String issue = networkIssue;
            List<PhoneAddress> available = addresses;
            if (shownState == state && java.util.Objects.equals(issue, shownIssue) && available.equals(shownAddresses)) return;
            shownState = state; shownIssue = issue; shownAddresses = available;
            PhoneAddress bound = target;
            share = new Share(internal, bound == null ? "局域网" : bound.label, state, available, this::selectAddress);
            String source = internal ? "内部声音" : "麦克风";
            String detail;
            if (state.request != null) {
                detail = "电脑 " + state.request.computer + " 请求监听，点此允许或拒绝";
                report("请核对电脑地址，在 45 秒内选择允许或拒绝。");
            } else if (state.connected != null) {
                detail = "正在向 " + state.connected + " 传音";
                report(detail + " · " + source);
            } else if (state.address != null) {
                detail = "等待电脑连接 · " + state.address;
                report("正在采集" + source + "，等电脑连接。请在电脑输入上方地址，再回到这里允许。");
            } else {
                detail = "正在采集" + source + "，等待可用网络";
                report(issue == null ? "正在更新手机地址…" : issue);
            }
            if (Build.VERSION.SDK_INT < 33 || checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                getSystemService(NotificationManager.class).notify(1, notification(internal, detail));
            }
        }

        private synchronized void renewWake() {
            long now = SystemClock.elapsedRealtime();
            if (!canceled.get() && now - lastWakeRenewed >= 60000) {
                wake.acquire(WAKE_TIMEOUT_MS);
                lastWakeRenewed = now;
            }
        }

        private void send(LanClient.Link initial) {
            int failures = 0;
            boolean recovering = false;
            while (!canceled.get()) {
                LanClient client = new LanClient(AudioService.this);
                activeClient = client;
                Attempt attempt = null;
                try (LanClient unused = client) {
                    if (canceled.get()) return;
                    LanClient.Link link;
                    if (initial.peer != null) {
                        // The network or IP owner may have changed while the projection dialog was open.
                        link = client.known(saved.address(), initial.peer, false);
                        if (canceled.get()) return;
                        saved.verifiedAddress(link.address, initial.peer);
                    } else {
                        link = initial;
                    }
                    if (canceled.get()) return;
                    LanClient.Response initialStatus = client.status(link);
                    if (initialStatus.code == 409 || occupied(initialStatus)) {
                        cancel("电脑正在接收其他设备的音频。请先在原设备停止传音。"); return;
                    }
                    if (initialStatus.code != 200) throw new IOException("电脑未确认连接");
                    if (canceled.get()) return;
                    attempt = new Attempt(client, link, recovering);
                    synchronized (this) {
                        if (canceled.get()) return;
                        currentAttempt = attempt;
                    }
                    attempt.stream();
                } catch (LanClient.Revoked denied) {
                    saved.forget();
                    cancel("电脑已明确忘记此手机，请重新配对。"); return;
                } catch (LanClient.Unrecognized denied) {
                    progress("暂未找到已配对的电脑，继续寻找中…");
                } catch (InterruptedException interrupted) {
                    if (canceled.get()) return;
                } catch (IOException transientError) {
                    if (canceled.get()) return;
                } catch (RuntimeException error) {
                    cancel("网络连接异常，请检查 Wi-Fi 与系统网络权限。"); return;
                } finally {
                    if (attempt != null) {
                        attempt.retire();
                        if (attempt.health.wasConfirmed()) failures = 0;
                    }
                    activeClient = null;
                }
                if (canceled.get()) return;
                if (initial.peer == null) {
                    cancel("本次配对未记住电脑，连接中断。请重新配对，更新两端后可自动重连。"); return;
                }
                recovering = true;
                progress("电脑暂时离线，正在自动重连… 采集仍在进行，可点停止结束。");
                // Retire the previous attempt's interrupt before waiting. User cancellation takes priority.
                Thread.interrupted();
                if (canceled.get()) return;
                try { Thread.sleep(StreamHealth.backoff(failures)); }
                catch (InterruptedException stop) { if (canceled.get()) return; }
                failures = Math.min(4, failures + 1);
            }
        }

        private boolean occupied(LanClient.Response response) {
            return response.code == 200 && response.data.optBoolean("streaming")
                    && !streamId.equals(response.data.optString("activeStreamId"));
        }

        private final class Attempt {
            private final StreamHealth health = new StreamHealth(SystemClock.elapsedRealtime());
            private final LanClient client;
            private final LanClient.Link link;
            private final boolean recovering;
            private ScheduledFuture<?> polling, watchdog;

            Attempt(LanClient client, LanClient.Link link, boolean recovering) {
                this.client = client;
                this.link = link;
                this.recovering = recovering;
            }

            void stream() throws IOException, InterruptedException {
                Socket socket = client.uploadSocket(link);
                PcmUpload upload = new PcmUpload(socket, link.address, link.token, streamId);
                if (canceled.get()) return;
                // The response reader catches an early rejection without waiting for the next status poll.
                new Thread(() -> {
                    int code = upload.response();
                    if (code == 409 || code == 401 || code == 403)
                        apply(health.status(SystemClock.elapsedRealtime(), code, false, false));
                    else apply(StreamHealth.Event.RETRY);
                }, "audio-response").start();
                polling = monitor.scheduleWithFixedDelay(this::poll, 500, 1000, TimeUnit.MILLISECONDS);
                watchdog = monitor.scheduleWithFixedDelay(() -> apply(health.watchdog(SystemClock.elapsedRealtime())),
                        1, 1, TimeUnit.SECONDS);
                frames.discard();
                byte[] frame = new byte[LatestPcm.FRAME_BYTES];
                while (!canceled.get() && !client.isClosed()) {
                    int count = frames.take(frame);
                    if (canceled.get() || client.isClosed()) return;
                    upload.write(frame, count);
                    health.wrote(SystemClock.elapsedRealtime());
                }
            }

            void poll() {
                if (canceled.get() || client.isClosed()) return;
                try {
                    LanClient.Response response = client.status(link);
                    boolean streaming = response.code == 200 && response.data.optBoolean("streaming");
                    boolean own = streaming && streamId.equals(response.data.optString("activeStreamId"));
                    apply(health.status(SystemClock.elapsedRealtime(), response.code, streaming, own));
                    if (own) synchronized (CaptureSession.this) {
                        if (currentAttempt == this) renewWake();
                    }
                } catch (IOException | RuntimeException error) {
                    apply(health.status(SystemClock.elapsedRealtime(), 0, false, false));
                }
            }

            private void apply(StreamHealth.Event event) {
                if (event == StreamHealth.Event.NONE) return;
                synchronized (CaptureSession.this) {
                    if (currentAttempt != this || canceled.get() || client.isClosed()) return;
                    switch (event) {
                        case CONFIRMED:
                            String mode = internal ? "内部声音" : "麦克风";
                            progress((recovering ? "已恢复连接，正在传音" : "正在传音") + " · " + mode
                                    + " · 48 kHz / 单声道 / 10 ms 帧"
                                    + (link.peer == null ? "\n仅本次连接，电脑未保存配对。更新两端后可自动重连。" : ""));
                            break;
                        case BUSY:
                            cancel("电脑正在接收其他设备的音频。请先在原设备停止传音。");
                            break;
                        case DENIED:
                        case RETRY:
                            currentAttempt = null;
                            client.close();
                            sender.interrupt();
                            break;
                        default: break;
                    }
                }
            }

            void retire() {
                synchronized (CaptureSession.this) {
                    if (currentAttempt == this) currentAttempt = null;
                    health.retire();
                }
                if (polling != null) polling.cancel(true);
                if (watchdog != null) watchdog.cancel(true);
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

    }

    @Override public void onDestroy() {
        CaptureSession current = session;
        if (current != null) current.cancel(null);
        super.onDestroy();
    }
}
