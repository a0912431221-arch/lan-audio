package local.lanaudio;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Exercises the real TCP stream. Loopback is confined to the test adapter. */
public final class PhoneAudioServerTest {
    private static final String CLIENT = "0123456789abcdef0123456789abcdef";
    private static final byte[] PCM = {0x34, 0x12, (byte) 0xcc, (byte) 0xed};
    private static final InetAddress LOCAL = InetAddress.getLoopbackAddress();

    public static void main(String[] args) throws Exception {
        approvalStartsLiveAudioOnly();
        drainMergedWakeupsWithoutAnotherCapture();
        oneSecondOfBurstyAudioIsNotHalved();
        onlyCurrentComputerCanResume();
        offerOnlyPhysicalLanAddresses();
        switchBetweenWifiAndTethering();
        restoreOnlyOutstandingSharePrompts();
        rejectAndStopReleaseConnections();
        reconnectAfterNetworkChangeKeepsThePort();
        expireHalfOpenAndUnansweredConnections();
        System.out.println("Phone audio tests passed");
    }

    private static void oneSecondOfBurstyAudioIsNotHalved() throws Exception {
        try (PhoneAudioServer phone = new PhoneAudioServer(() -> {});
             Client pc = new Client(phone.listen(LOCAL, 0))) {
            pc.challenge(); pc.send("PAIR"); pc.expect("WAIT");
            phone.state().request.decide(true);
            pc.ready();
            byte[] frame = new byte[960];
            int bytes = 0;
            long start = System.nanoTime();
            for (int batch = 0; batch < 50; batch++) {
                long due = start + (batch + 1) * 20_000_000L;
                TimeUnit.NANOSECONDS.sleep(Math.max(0, due - System.nanoTime()));
                for (int index = 0; index < 2; index++) {
                    Arrays.fill(frame, (byte) (batch * 2 + index));
                    phone.offer(frame, frame.length);
                }
                byte[] received = pc.getInputStream().readNBytes(1920);
                for (int i = 0; i < received.length; i++)
                    check(received[i] == (byte) (batch * 2 + i / 960), "out-of-order 20 ms burst");
                bytes += received.length;
            }
            check(bytes == 96000, "48 kHz mono s16le must deliver 96000 bytes per second of source audio");
            System.out.println("50 x 20 ms capture batches: " + bytes + " bytes in "
                    + TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) + " ms");
        }
    }

    private static void drainMergedWakeupsWithoutAnotherCapture() throws Exception {
        // AudioRecord may hand the capture thread two 10 ms reads before the sender next runs.
        CountDownLatch connected = new CountDownLatch(1), burstQueued = new CountDownLatch(1);
        PhoneAudioServer[] server = new PhoneAudioServer[1];
        try (PhoneAudioServer phone = new PhoneAudioServer(() -> {
            if (server[0].state().connected == null) return;
            connected.countDown();
            try { burstQueued.await(2, TimeUnit.SECONDS); }
            catch (InterruptedException stop) { Thread.currentThread().interrupt(); }
        })) {
            server[0] = phone;
            try (Client pc = new Client(phone.listen(LOCAL, 0))) {
                pc.challenge(); pc.send("PAIR"); pc.expect("WAIT");
                phone.state().request.decide(true);
                check(connected.await(2, TimeUnit.SECONDS), "phone never approved the stream");
                byte[] capture = new byte[960];
                Arrays.fill(capture, (byte) 1); phone.offer(capture, capture.length);
                Arrays.fill(capture, (byte) 2); phone.offer(capture, capture.length);
                burstQueued.countDown();
                pc.ready();
                pc.setSoTimeout(150);
                byte[] actual = pc.getInputStream().readNBytes(1920);
                check(actual.length == 1920, "20 ms of audio must contain 1920 bytes");
                for (int i = 0; i < actual.length; i++)
                    check(actual[i] == (i < 960 ? 1 : 2), "a frame was lost or reordered");
            }
        }
    }

    private static void restoreOnlyOutstandingSharePrompts() {
        for (boolean internal : new boolean[]{false, true}) {
            for (int permission : new int[]{10, 11}) {
                SharePrompt prompt = SharePrompt.restore(true, internal, permission, false, false);
                check(prompt != null && prompt.internal == internal && prompt.permission == permission
                        && !prompt.projection, "permission or source lost on recreation");
            }
        }
        SharePrompt projection = SharePrompt.restore(true, true, 0, true, false);
        check(projection != null && projection.internal && projection.projection, "projection callback lost");
        check(SharePrompt.restore(true, false, 0, true, false) == null, "projection for microphone");
        check(SharePrompt.restore(false, true, 10, false, false) == null, "outgoing flow restored as waiting");
        check(SharePrompt.restore(true, true, 0, false, false) == null, "idle state replayed");
        check(SharePrompt.restore(true, true, 0, true, true) == null, "already active capture replayed");
        check(SharePrompt.restore(true, true, 10, true, false) == null, "ambiguous request replayed");
    }

    private static void switchBetweenWifiAndTethering() throws Exception {
        InetAddress wireless = InetAddress.getByName("192.168.101.5");
        PhoneAddress wifi = PhoneAddress.wifi(wireless, 42, "wlan0");
        PhoneAddress duplicate = PhoneAddress.fromInterface("wlan0", wireless);
        PhoneAddress hotspot = PhoneAddress.fromInterface("ap0", InetAddress.getByName("192.168.43.1"));
        PhoneAddress usb = PhoneAddress.fromInterface("rndis0", InetAddress.getByName("192.168.62.128"));
        List<PhoneAddress> all = PhoneAddress.choices(List.of(usb, duplicate, wifi, hotspot));
        check(all.size() == 3 && PhoneAddress.selected(all, null) == wifi, "Wi-Fi must be first and unique");
        check(PhoneAddress.selected(all, "ap0") == hotspot, "hotspot hidden by home Wi-Fi");
        check(PhoneAddress.selected(all, "rndis0") == usb, "USB unavailable");
        check(PhoneAddress.selected(List.of(wifi), "ap0") == wifi, "offline network selected");
        check(PhoneAddress.selected(List.of(), "ap0") == null, "stale address offline");
        PhoneAddress back = PhoneAddress.fromInterface("ap0", InetAddress.getByName("192.168.96.1"));
        check(PhoneAddress.selected(List.of(wifi, back), "ap0") == back && !back.equals(hotspot),
                "changed hotspot IP was not selected on return");
        check(!wifi.equals(PhoneAddress.wifi(wireless, 43, "wlan0")), "new Wi-Fi using same IP needs rebind");
    }

    private static void expireHalfOpenAndUnansweredConnections() throws Exception {
        AtomicLong time = new AtomicLong(1000);
        try (PhoneAudioServer phone = new PhoneAudioServer(() -> {}, time::get)) {
            int port = phone.listen(LOCAL, 0);
            try (Client stalled = new Client(port)) {
                stalled.challenge();
                time.addAndGet(5001);
                stalled.expect("ERROR TIMEOUT");
            }
            try (Client waiting = new Client(port)) {
                waiting.challenge(); waiting.send("PAIR"); waiting.expect("WAIT");
                PhoneAudioServer.Request expired = phone.state().request;
                time.addAndGet(45001);
                expired.decide(true);
                waiting.expect("ERROR TIMEOUT");
                check(waiting.getInputStream().read() == -1, "late approval accepted");
            }
            try (Client fresh = new Client(port)) {
                fresh.challenge(); fresh.send("PAIR"); fresh.expect("WAIT");
                phone.state().request.decide(true);
                fresh.ready();
                phone.close();
                check(fresh.getInputStream().read() == -1, "active connection survived stop");
            }
        }
    }

    private static void reconnectAfterNetworkChangeKeepsThePort() throws Exception {
        try (PhoneAudioServer phone = new PhoneAudioServer(() -> {})) {
            int port = phone.listen(LOCAL, 0);
            for (int switchCount = 0; switchCount < 30; switchCount++) {
                try (Client pc = new Client(port)) {
                    pc.challenge();
                    check(phone.listen(LOCAL, port) == port, "network change lost listener");
                    check(pc.getInputStream().read() == -1, "obsolete connection survived network change");
                }
            }
        }
    }

    private static void rejectAndStopReleaseConnections() throws Exception {
        try (PhoneAudioServer phone = new PhoneAudioServer(() -> {})) {
            int port = phone.listen(LOCAL, 0);
            for (String bad : new String[]{"bad", "LAN_AUDIO_PULL_V1 " + CLIENT.toUpperCase(), "a".repeat(201)}) {
                try (Client malformed = new Client(port)) {
                    malformed.send(bad);
                    malformed.expect("ERROR INVALID");
                }
            }
            PhoneAudioServer.Request old;
            try (Client closed = new Client(port)) {
                closed.challenge(); closed.send("PAIR"); closed.expect("WAIT");
                old = phone.state().request;
            }
            long deadline = System.nanoTime() + 2_000_000_000L;
            while (phone.state().request != null && System.nanoTime() < deadline) Thread.sleep(5);
            check(phone.state().request == null, "disconnected request still visible");
            try (Client declined = new Client(port)) {
                declined.challenge(); declined.send("PAIR"); declined.expect("WAIT");
                old.decide(true);
                declined.expectSilence();
                phone.state().request.decide(false);
                declined.expect("ERROR DENIED");
                check(declined.getInputStream().read() == -1, "declined client kept open");
            }
            try (Client pending = new Client(port); Client halfOpen = new Client(port)) {
                pending.challenge(); pending.send("PAIR"); pending.expect("WAIT");
                halfOpen.challenge();
                phone.close();
                check(pending.getInputStream().read() == -1 && halfOpen.getInputStream().read() == -1, "stop left sockets open");
                check(phone.state().address == null && phone.state().request == null, "stale UI after stop");
                try (Client unexpected = new Client(port)) { throw new AssertionError("listener still bound"); }
                catch (ConnectException expected) { /* Closed, including the listening socket. */ }
            }
        }
    }

    private static void offerOnlyPhysicalLanAddresses() throws Exception {
        InetAddress lan = InetAddress.getByName("192.168.101.5");
        check(PhoneAddress.fromInterface("wlan0", lan).ip.equals(lan), "real WLAN address lost");
        check(PhoneAddress.fromInterface("ap0", lan).label.contains("热点"), "hotspot not labelled");
        check(PhoneAddress.fromInterface("rndis0", lan).label.contains("USB"), "USB not labelled");
        for (String name : new String[]{"tun0", "rmnet_data1", "lo", "p2p0", "vpn0", "v4-wlan0", "wg0"}) {
            check(PhoneAddress.fromInterface(name, lan) == null, "offered " + name);
        }
        for (String host : new String[]{"127.0.0.1", "169.254.169.254", "100.64.0.2", "8.8.8.8", "::1"}) {
            check(PhoneAddress.fromInterface("wlan0", InetAddress.getByName(host)) == null, "offered " + host);
        }
    }

    private static void onlyCurrentComputerCanResume() throws Exception {
        try (PhoneAudioServer phone = new PhoneAudioServer(() -> {})) {
            int port = phone.listen(LOCAL, 0);
            String secret;
            try (Client pc = new Client(port)) {
                pc.challenge(); pc.send("PAIR"); pc.expect("WAIT");
                phone.state().request.decide(true);
                secret = pc.ready();
                try (Client stranger = new Client(port)) {
                    stranger.challenge(); stranger.send("PAIR"); stranger.expect("ERROR BUSY");
                }
                try (Client stranger = new Client(port)) {
                    stranger.challenge(); stranger.send("RESUME " + "0".repeat(64)); stranger.expect("ERROR EXPIRED");
                }
                phone.offer(PCM, PCM.length);
                pc.expectPcm();
                try (Client resumed = new Client(port)) {
                    String nonce = resumed.challenge();
                    String proof = sign(secret, "resume", nonce);
                    resumed.send("RESUME " + proof);
                    resumed.expect("RESUMED " + sign(secret, "ready", nonce) + " 48000 1 s16le");
                    check(pc.getInputStream().read() == -1, "stale connection was retained");
                    try (Client replay = new Client(port)) {
                        replay.challenge(); replay.send("RESUME " + proof); replay.expect("ERROR EXPIRED");
                    }
                    phone.offer(PCM, PCM.length);
                    resumed.expectPcm();
                }
            }
            phone.unbind();
            phone.offer(new byte[]{1, 2}, 2);
            try (Client back = new Client(phone.listen(LOCAL, 0))) {
                String nonce = back.challenge();
                back.send("RESUME " + sign(secret, "resume", nonce));
                back.expect("RESUMED " + sign(secret, "ready", nonce) + " 48000 1 s16le");
                back.expectSilence();
                phone.offer(PCM, PCM.length);
                back.expectPcm();
            }
            try (PhoneAudioServer restarted = new PhoneAudioServer(() -> {});
                 Client stale = new Client(restarted.listen(LOCAL, 0))) {
                stale.send("RESUME " + sign(secret, "resume", stale.challenge()));
                stale.expect("ERROR EXPIRED");
            }
        }
    }

    private static String sign(String key, String kind, String nonce) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(HexFormat.of().parseHex(key), "HmacSHA256"));
        return HexFormat.of().formatHex(mac.doFinal((kind + ":" + CLIENT + ":" + nonce).getBytes(StandardCharsets.US_ASCII)));
    }

    private static void approvalStartsLiveAudioOnly() throws Exception {
        try (PhoneAudioServer phone = new PhoneAudioServer(() -> {});
             Client pc = new Client(phone.listen(LOCAL, 0))) {
            pc.challenge();
            pc.send("PAIR");
            pc.expect("WAIT");
            PhoneAudioServer.Request request = phone.state().request;
            check(request != null && request.computer.equals(LOCAL.getHostAddress()), "wrong requesting computer");
            phone.offer(new byte[]{1, 2}, 2);
            pc.expectSilence();
            request.decide(true);
            pc.ready();
            pc.expectSilence();
            phone.offer(PCM, PCM.length);
            pc.expectPcm();
        }
    }

    private static final class Client extends Socket {
        Client(int port) throws IOException { super(LOCAL, port); setSoTimeout(2000); }
        void send(String command) throws IOException {
            getOutputStream().write((command + "\r\n").getBytes(StandardCharsets.US_ASCII));
        }
        String line() throws IOException {
            StringBuilder text = new StringBuilder();
            for (int value; (value = getInputStream().read()) != -1;) {
                if (value == '\n') return text.toString();
                check(text.length() < 200, "oversize response");
                text.append((char) value);
            }
            throw new EOFException("missing response");
        }
        void expect(String expected) throws IOException { check(expected.equals(line()), "expected " + expected); }
        String challenge() throws IOException {
            send("LAN_AUDIO_PULL_V1 " + CLIENT);
            String reply = line();
            check(reply.matches("CHALLENGE [a-f0-9]{32}"), "bad challenge");
            return reply.substring(10);
        }
        String ready() throws IOException {
            String reply = line();
            check(reply.matches("READY [a-f0-9]{64} 48000 1 s16le"), "bad READY");
            return reply.split(" ")[1];
        }
        void expectSilence() throws IOException {
            setSoTimeout(120);
            try { getInputStream().read(); throw new AssertionError("unexpected data or disconnect"); }
            catch (SocketTimeoutException expected) { /* Waiting for an authorised, live frame. */ }
            finally { setSoTimeout(2000); }
        }
        void expectPcm() throws IOException {
            check(Arrays.equals(getInputStream().readNBytes(PCM.length), PCM), "wrong or stale PCM");
        }
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }
}
