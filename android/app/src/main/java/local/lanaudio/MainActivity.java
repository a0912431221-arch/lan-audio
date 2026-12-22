package local.lanaudio;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.*;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.View;
import android.widget.*;
import androidx.core.content.ContextCompat;
import java.io.IOException;

public class MainActivity extends Activity {
    private EditText address, code;
    private RadioButton internal, mic;
    private Button discover, manual, start, stop, forget;
    private Button waitForPc, allow, deny, switchAddress;
    private AlertDialog addressPicker;
    private LinearLayout outgoing, decisions;
    private TextView phoneLabel, phoneIp, request;
    private ScrollView scroll;
    private PhoneAudioServer.Request displayedRequest;
    private TextView status, remembered;
    private SavedComputer saved;
    private int generation, pendingPermission;
    private boolean searching, pairing, awaitingProjection, launching, resumed, checking, trustedMode, settingAddress;
    private boolean waiting;
    private String discoveryRequestId;
    private LanClient.Link paired;
    private long expiresAt;
    private Thread worker;
    private LanClient client;
    private final Runnable expireRequest = () -> {
        if (discoveryRequestId != null) useManual("连接请求已过期，请重新寻找电脑或手动配对。");
    };
    private final Runnable checkSaved = this::checkRemembered;
    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            launching = false;
            refreshStatus();
            show(AudioService.currentMessage());
            if (!AudioService.isActive() && trustedMode) {
                setAddress(saved.address());
                scheduleCheck(500);
            }
        }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        saved = new SavedComputer(this);
        trustedMode = saved.peer() != null;
        int padding = dp(22);
        scroll = new ScrollView(this);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(padding, dp(24), padding, dp(24));
        layout.setBackgroundColor(Color.rgb(12, 17, 21));
        scroll.addView(layout); setContentView(scroll);
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(0, insets.getSystemWindowInsetTop(), 0, insets.getSystemWindowInsetBottom());
            return insets;
        });
        TextView title = new TextView(this);
        title.setText("局域听"); title.setTextSize(30);
        title.setTextColor(Color.rgb(184, 243, 107)); layout.addView(title);
        TextView intro = new TextView(this);
        intro.setText(R.string.connect_intro);
        intro.setPadding(0, dp(18), 0, dp(12)); layout.addView(intro);
        RadioGroup modes = new RadioGroup(this);
        internal = new RadioButton(this); internal.setId(R.id.source_internal);
        internal.setText("手机内部声音 · 音乐 / 视频 / 游戏"); modes.addView(internal);
        mic = new RadioButton(this); mic.setId(R.id.source_microphone); mic.setText("麦克风 · 说话与环境声音"); modes.addView(mic);
        modes.check(R.id.source_internal); layout.addView(modes);
        addSharingControls(layout);
        status = new TextView(this); status.setPadding(0, dp(10), 0, dp(10));
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE); layout.addView(status);
        stop = new Button(this); stop.setText("停止传音"); stop.setOnClickListener(v -> stopCapture()); layout.addView(stop);
        outgoing = new LinearLayout(this);
        outgoing.setOrientation(LinearLayout.VERTICAL);
        layout.addView(outgoing);
        TextView heading = new TextView(this);
        heading.setText("也可以从手机连接电脑"); heading.setTextSize(17);
        heading.setPadding(0, dp(18), 0, dp(8)); outgoing.addView(heading);
        remembered = new TextView(this);
        remembered.setTextColor(Color.rgb(184, 243, 107));
        remembered.setPadding(0, 0, 0, dp(10));
        remembered.setText("已记住电脑，正在检查连接…"); outgoing.addView(remembered);
        address = new EditText(this); address.setHint("电脑 IP 或主机名，可带端口");
        address.setSingleLine(); address.setInputType(17);
        address.setText(saved.address()); outgoing.addView(address);
        discover = new Button(this); discover.setOnClickListener(v -> {
            if (trustedMode) checkRemembered();
            else discoverComputer(false);
        }); outgoing.addView(discover);
        code = new EditText(this); code.setHint("手动连接时填写电脑的 6 位配对码");
        code.setInputType(2); code.setSaveEnabled(false); outgoing.addView(code);
        manual = new Button(this);
        manual.setOnClickListener(v -> {
            if (!trustedMode && !searching && discoveryRequestId == null && saved.peer() != null) {
                cancelPending(); trustedMode = true; setAddress(saved.address()); code.setText("");
                refreshStatus(); show("点“连接”后按系统提示授权。"); checkRemembered();
            } else useManual("可填写电脑地址后点“自动寻找电脑”，或再填写 6 位配对码直接连接。");
        }); outgoing.addView(manual);
        address.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) { }
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) { }
            @Override public void afterTextChanged(Editable text) {
                if (!settingAddress && (discoveryRequestId != null || trustedMode))
                    useManual("地址已修改。请重新寻找电脑或输入 6 位配对码。");
            }
        });
        start = new Button(this); start.setText("连接"); start.setOnClickListener(v -> begin()); outgoing.addView(start);
        forget = new Button(this); forget.setText("在手机上忘记电脑");
        forget.setOnClickListener(v -> {
            cancelPending(); saved.forget(); trustedMode = false; setAddress(""); code.setText("");
            refreshStatus(); show("手机已忘记电脑。下次连接需要重新配对。");
        }); outgoing.addView(forget);
        TextView note = new TextView(this);
        note.setText("内部声音需要系统授权，部分应用禁止捕获，锁屏可能结束共享。监听麦克风时建议电脑戴耳机。\n配对和声音未经加密，请只在可信局域网使用。停止后需重新授权。");
        note.setTextSize(12); note.setPadding(0, dp(12), 0, 0); layout.addView(note);
        ContextCompat.registerReceiver(this, receiver, new IntentFilter(AudioService.STATUS_ACTION), ContextCompat.RECEIVER_NOT_EXPORTED);
        if (state != null) {
            SharePrompt prompt = SharePrompt.restore(state.getBoolean("waiting"), state.getBoolean("internal"),
                    state.getInt("permission"), state.getBoolean("awaitingProjection"), AudioService.isActive());
            if (prompt != null) {
                waiting = true;
                pendingPermission = prompt.permission;
                awaitingProjection = prompt.projection;
                modes.check(prompt.internal ? R.id.source_internal : R.id.source_microphone);
            }
        }
        refreshStatus();
        show(waiting ? "请在系统弹窗中完成授权。" : AudioService.currentMessage());
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        if (!waiting || (pendingPermission == 0 && !awaitingProjection)) return;
        state.putBoolean("waiting", true);
        state.putBoolean("internal", internal.isChecked());
        state.putInt("permission", pendingPermission);
        state.putBoolean("awaitingProjection", awaitingProjection);
    }

    private void addSharingControls(LinearLayout layout) {
        waitForPc = new Button(this);
        waitForPc.setText("等电脑连接"); waitForPc.setTextSize(18);
        waitForPc.setOnClickListener(v -> beginWaiting());
        highlight(waitForPc);
        layout.addView(waitForPc);
        phoneLabel = new TextView(this);
        phoneLabel.setPadding(0, dp(18), 0, dp(4));
        layout.addView(phoneLabel);
        phoneIp = new TextView(this);
        phoneIp.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        phoneIp.setTextColor(Color.rgb(184, 243, 107));
        phoneIp.setTextSize(28); phoneIp.setTextIsSelectable(true);
        layout.addView(phoneIp);
        switchAddress = new Button(this);
        switchAddress.setText(R.string.choose_address);
        switchAddress.setOnClickListener(v -> chooseAddress());
        layout.addView(switchAddress);
        request = new TextView(this);
        request.setTextSize(18); request.setPadding(0, dp(14), 0, dp(6));
        request.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_ASSERTIVE);
        layout.addView(request);
        decisions = new LinearLayout(this);
        deny = new Button(this); deny.setText("拒绝");
        allow = new Button(this); allow.setText("允许"); highlight(allow);
        decisions.addView(deny, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        decisions.addView(allow, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        layout.addView(decisions);
    }

    private void highlight(Button button) {
        button.setBackgroundTintList(ColorStateList.valueOf(Color.rgb(184, 243, 107)));
        button.setTextColor(Color.rgb(12, 17, 21));
    }

    private void showShare(AudioService.Share share) {
        PhoneAudioServer.State state = share == null ? null : share.state;
        boolean hasAddress = state != null && state.address != null;
        phoneLabel.setVisibility(hasAddress ? View.VISIBLE : View.GONE);
        phoneIp.setVisibility(hasAddress ? View.VISIBLE : View.GONE);
        if (share != null) {
            if (share.internal) internal.setChecked(true); else mic.setChecked(true);
            if (hasAddress) {
                phoneLabel.setText(getString(R.string.phone_address, share.network));
                phoneIp.setText(state.address);
            }
        }
        PhoneAudioServer.Request incoming = state == null ? null : state.request;
        boolean canSwitch = share != null && share.addresses.size() > 1 && incoming == null;
        switchAddress.setVisibility(canSwitch ? View.VISIBLE : View.GONE);
        if (!canSwitch && addressPicker != null) addressPicker.dismiss();
        decisions.setVisibility(incoming != null ? View.VISIBLE : View.GONE);
        request.setVisibility(incoming != null ? View.VISIBLE : View.GONE);
        if (incoming != null && incoming != displayedRequest) {
            request.setText(getString(share.internal ? R.string.approve_playback : R.string.approve_microphone,
                    incoming.computer));
            allow.setEnabled(true); deny.setEnabled(true);
            allow.setOnClickListener(v -> decide(incoming, true));
            deny.setOnClickListener(v -> decide(incoming, false));
            scroll.post(() -> scroll.scrollTo(0, 0));
        } else if (incoming == null) {
            allow.setOnClickListener(null); deny.setOnClickListener(null);
        }
        displayedRequest = incoming;
    }

    private void chooseAddress() {
        AudioService.Share share = AudioService.currentShare();
        if (share == null || share.addresses.size() < 2 || share.state.request != null) return;
        String[] choices = new String[share.addresses.size()];
        int checked = -1;
        for (int i = 0; i < choices.length; i++) {
            PhoneAddress address = share.addresses.get(i);
            choices[i] = getString(R.string.address_option, address.label, address.ip.getHostAddress());
            if (address.ip.getHostAddress().equals(share.state.address)) checked = i;
        }
        addressPicker = new AlertDialog.Builder(this)
                .setTitle(share.state.connected == null ? R.string.choose_address : R.string.switch_disconnects)
                .setSingleChoiceItems(choices, checked, (dialog, index) -> {
                    dialog.dismiss();
                    if (AudioService.currentShare() == share) share.select.accept(share.addresses.get(index));
                })
                .setNegativeButton(android.R.string.cancel, null)
                .setOnDismissListener(dialog -> addressPicker = null)
                .show();
    }

    private void decide(PhoneAudioServer.Request incoming, boolean accepted) {
        if (incoming != displayedRequest) return;
        allow.setEnabled(false); deny.setEnabled(false);
        incoming.decide(accepted);
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private boolean busy() {
        return searching || pendingPermission != 0 || pairing || awaitingProjection || launching || AudioService.isActive();
    }
    private void refreshStatus() {
        boolean busy = busy();
        AudioService.Share share = AudioService.currentShare();
        showShare(share);
        outgoing.setVisibility(share != null || waiting || launching || AudioService.isActive() ? View.GONE : View.VISIBLE);
        waitForPc.setVisibility(AudioService.isActive() || launching ? View.GONE : View.VISIBLE);
        waitForPc.setEnabled(!busy);
        waitForPc.setAlpha(busy ? 0.5f : 1f);
        stop.setVisibility(busy || checking || discoveryRequestId != null ? View.VISIBLE : View.GONE);
        stop.setText(AudioService.isActive() || launching ? "停止传音" : "取消连接");
        discover.setText(trustedMode ? "重新查找已记住的电脑" : "自动寻找电脑");
        discover.setEnabled(!busy); start.setEnabled(!busy); stop.setEnabled(busy || checking || discoveryRequestId != null);
        address.setEnabled(!busy); code.setEnabled(!busy); internal.setEnabled(!busy); mic.setEnabled(!busy);
        code.setVisibility(!trustedMode && discoveryRequestId == null ? View.VISIBLE : View.GONE);
        manual.setVisibility(searching || discoveryRequestId != null || saved.peer() != null ? View.VISIBLE : View.GONE);
        manual.setText(!trustedMode && !searching && discoveryRequestId == null ? "使用已记住的电脑" : "切换到手动配对");
        manual.setEnabled(!busy || searching || (pairing && discoveryRequestId != null));
        forget.setVisibility(saved.address().isEmpty() ? View.GONE : View.VISIBLE);
        forget.setEnabled(!busy);
        remembered.setVisibility(trustedMode && !AudioService.isActive() ? View.VISIBLE : View.GONE);
    }
    private void show(String text) { if (!isDestroyed()) status.setText(text); }
    private void setAddress(String value) {
        if (address.getText().toString().equals(value)) return;
        settingAddress = true;
        try { address.setText(value); } finally { settingAddress = false; }
    }

    private void clearRequest() {
        status.removeCallbacks(expireRequest);
        discoveryRequestId = null; expiresAt = 0;
    }
    private void interruptWork() {
        generation++;
        status.removeCallbacks(checkSaved);
        if (worker != null) worker.interrupt();
        if (client != null) client.close();
        worker = null; client = null; checking = false;
    }
    private void cancelPending() {
        interruptWork();
        searching = pairing = awaitingProjection = waiting = false;
        paired = null; pendingPermission = 0;
        clearRequest();
    }
    private void useManual(String message) {
        cancelPending(); trustedMode = false; refreshStatus(); show(message);
    }
    private boolean current(int attempt) {
        return attempt == generation && !isFinishing() && !isDestroyed();
    }
    private static String reason(Exception error) {
        if (error.getClass() == IOException.class || error instanceof LanClient.Unrecognized) return error.getMessage();
        return "电脑未响应，请检查局域网地址、Wi-Fi/VPN 和防火墙";
    }

    private void scheduleCheck(long delay) {
        status.removeCallbacks(checkSaved);
        if (resumed && trustedMode && !busy()) status.postDelayed(checkSaved, delay);
    }

    /** Foreground readiness only. This path cannot request pairing, obtain an upload token or start the service. */
    private void checkRemembered() {
        TrustedPeer peer = saved.peer();
        if (!resumed || !trustedMode || busy() || peer == null) return;
        interruptWork();
        int attempt = generation;
        checking = true; refreshStatus();
        LanClient lookup = new LanClient(this);
        client = lookup;
        worker = new Thread(() -> {
            try (LanClient unused = lookup) {
                LanClient.Link link = lookup.known(saved.address(), peer, true);
                runOnUiThread(() -> {
                    if (!current(attempt)) return;
                    checking = false; client = null; worker = null; refreshStatus();
                    saved.verifiedAddress(link.address, peer); setAddress(link.address);
                    remembered.setText("已验证电脑，连接就绪 · 尚未采集");
                    scheduleCheck(15000);
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    if (!current(attempt)) return;
                    checking = false; client = null; worker = null; refreshStatus();
                    remembered.setText(error instanceof LanClient.Unrecognized ? "电脑不认可此手机，请重新配对。"
                            : "已记住电脑，暂未连上。请检查同一 Wi-Fi/VPN、电脑端和防火墙。");
                    scheduleCheck(5000);
                });
            }
        }, "wifi-ready");
        worker.start();
    }

    private void discoverComputer(boolean connectAfter) {
        if (busy()) return;
        cancelPending();
        int attempt = generation;
        String preferred = address.getText().toString().trim();
        String requestId = TrustedPeer.nonce();
        long started = SystemClock.elapsedRealtime();
        searching = true; refreshStatus(); show("正在通过 Wi-Fi/VPN 寻找电脑…");
        LanClient lookup = new LanClient(this);
        client = lookup;
        worker = new Thread(() -> {
            try (LanClient unused = lookup) {
                LanClient.Link link = lookup.discover(preferred, requestId, !preferred.isEmpty() && !preferred.equals(saved.address()));
                runOnUiThread(() -> {
                    if (!current(attempt)) return;
                    searching = false; worker = null; client = null;
                    setAddress(link.address); code.setText("");
                    discoveryRequestId = requestId; expiresAt = started + 60000;
                    status.postDelayed(expireRequest, Math.max(0, expiresAt - SystemClock.elapsedRealtime()));
                    refreshStatus();
                    if (connectAfter) begin();
                    else show("已找到电脑。点“连接”，再在电脑上点“允许并监听”。");
                });
            } catch (Exception error) {
                runOnUiThread(() -> { if (current(attempt)) useManual(reason(error)); });
            }
        }, "wifi-discovery");
        worker.start();
    }

    private boolean hasPermissions() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingPermission = SharePrompt.AUDIO; refreshStatus();
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, pendingPermission); return false;
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && !getPreferences(MODE_PRIVATE).getBoolean("notificationAsked", false)) {
            getPreferences(MODE_PRIVATE).edit().putBoolean("notificationAsked", true).apply();
            pendingPermission = SharePrompt.NOTIFICATIONS; refreshStatus();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, pendingPermission); return false;
        }
        return true;
    }

    private void beginWaiting() {
        if (busy()) return;
        cancelPending();
        waiting = true;
        if (hasPermissions()) authorizeSource(internal.isChecked());
    }

    private void begin() {
        if (busy()) return;
        interruptWork();
        if (discoveryRequestId != null && SystemClock.elapsedRealtime() >= expiresAt) { expireRequest.run(); return; }
        String endpoint = address.getText().toString().trim();
        String pin = code.getText().toString().trim();
        String requestId = discoveryRequestId;
        TrustedPeer peer = trustedMode ? saved.peer() : null;
        if (peer == null && requestId == null && pin.isEmpty()) { discoverComputer(true); return; }
        if (peer == null && requestId == null && (!pin.matches("[0-9]{6}") || endpoint.isEmpty())) {
            useManual("请填写电脑地址和 6 位配对码。"); return;
        }
        if (!hasPermissions()) return;
        boolean playback = internal.isChecked();
        pairing = true;
        int attempt = generation;
        long deadline = expiresAt;
        refreshStatus();
        show(peer != null ? "正在验证已记住的电脑…" : requestId == null ? "正在配对…" : "等待电脑点“允许并监听”，无需再次点击连接。");
        LanClient pairingCall = new LanClient(this);
        client = pairingCall;
        worker = new Thread(() -> {
            try (LanClient unused = pairingCall) {
                LanClient.Link link = peer == null ? pairingCall.pair(endpoint, pin, requestId, deadline)
                        : pairingCall.known(endpoint, peer, false);
                runOnUiThread(() -> {
                    if (!current(attempt)) return;
                    if (deadline != 0 && SystemClock.elapsedRealtime() >= deadline) { expireRequest.run(); return; }
                    if (!resumed) { cancelPending(); refreshStatus(); show("请返回页面后点“连接”继续。"); return; }
                    worker = null; client = null; pairing = false;
                    paired = link; clearRequest(); setAddress(link.address); code.setText("");
                    saved.paired(link.address, link.peer);
                    trustedMode = link.peer != null;
                    if (trustedMode) remembered.setText("已验证电脑，连接就绪 · 尚未采集");
                    authorizeSource(playback);
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    if (!current(attempt)) return;
                    cancelPending();
                    if (peer != null) remembered.setText("电脑暂未就绪。可以重试，或切换到手动配对。");
                    refreshStatus(); show("连接失败，" + reason(error)); scheduleCheck(5000);
                });
            }
        }, "wifi-pair");
        worker.start();
    }

    private void authorizeSource(boolean playback) {
        if (!playback) { launch(null, 0); return; }
        awaitingProjection = true; refreshStatus(); show("请在系统弹窗中授权内部音频共享。");
        MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
        try { startActivityForResult(manager.createScreenCaptureIntent(), SharePrompt.PROJECTION); }
        catch (RuntimeException unavailable) { cancelPending(); refreshStatus(); show("系统无法启动内部音频授权。"); }
    }

    private void launch(Intent projection, int result) {
        awaitingProjection = false;
        LanClient.Link link = paired;
        paired = null;
        if (link == null && !waiting) return;
        Intent intent = new Intent(this, AudioService.class).putExtra("result", result);
        if (waiting) {
            intent.putExtra(AudioService.WAIT_FOR_PC, true);
            waiting = false;
        } else {
            intent.putExtra("base", link.address).putExtra("token", link.token).putExtra("wifi", link.networkId);
            if (link.peer != null) intent.putExtra("deviceId", link.peer.id);
        }
        if (projection != null) intent.putExtra("projection", projection);
        try { launching = true; refreshStatus(); startForegroundService(intent); show("正在启动音频采集…"); }
        catch (RuntimeException error) { launching = false; refreshStatus(); show("无法启动采集，请返回应用重新授权。"); }
    }
    private void stopCapture() {
        boolean stopService = launching || AudioService.isActive();
        cancelPending(); launching = false;
        if (!stopService) {
            if (trustedMode) remembered.setText("已暂停查找，记录仍保留。");
            refreshStatus(); show("已取消连接。"); return;
        }
        startService(new Intent(this, AudioService.class).setAction(AudioService.STOP_ACTION));
        refreshStatus(); show("正在停止…");
    }
    @Override protected void onResume() {
        super.onResume(); resumed = true;
        if (discoveryRequestId != null && SystemClock.elapsedRealtime() >= expiresAt) expireRequest.run();
        else {
            refreshStatus();
            if (AudioService.isActive()) show(AudioService.currentMessage());
            else scheduleCheck(0);
        }
    }
    @Override protected void onPause() {
        resumed = false;
        status.removeCallbacks(checkSaved);
        if (checking) interruptWork();
        super.onPause();
    }
    @Override protected void onStop() {
        if (pairing || searching) {
            cancelPending(); refreshStatus(); show("已离开连接页面，请点“连接”继续。");
        }
        super.onStop();
    }
    @Override public void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == SharePrompt.PROJECTION && awaitingProjection) {
            awaitingProjection = false;
            if (result == RESULT_OK && data != null) launch(data, result);
            else { cancelPending(); refreshStatus(); show("未授权内部音频采集。"); }
        }
    }
    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request != pendingPermission || pendingPermission == 0) return;
        pendingPermission = 0;
        if (request == SharePrompt.NOTIFICATIONS || (request == SharePrompt.AUDIO && results.length > 0
                && results[0] == PackageManager.PERMISSION_GRANTED)) {
            if (waiting) beginWaiting(); else begin();
        }
        else { cancelPending(); refreshStatus(); show("需要录音权限才能采集音频。"); }
    }
    @Override public void onDestroy() {
        if (addressPicker != null) addressPicker.dismiss();
        cancelPending(); unregisterReceiver(receiver); super.onDestroy();
    }
}
