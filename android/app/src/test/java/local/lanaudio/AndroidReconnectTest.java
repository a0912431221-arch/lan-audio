package local.lanaudio;

import java.net.*;

public final class AndroidReconnectTest {
    private static void check(boolean condition, String name) {
        if (!condition) throw new AssertionError(name);
    }

    private interface Action { void run() throws Exception; }
    private static void reject(Action action, String name) throws Exception {
        try { action.run(); throw new AssertionError(name); }
        catch (java.io.IOException expected) { }
    }

    // Credentials are exchanged with the local test relay over private stdin, never command-line arguments.
    private static void relay(int port) throws Exception {
        var input = new java.io.BufferedReader(new java.io.InputStreamReader(System.in));
        TrustedPeer peer = new TrustedPeer(input.readLine(), input.readLine());
        String nonce = TrustedPeer.nonce();
        System.out.println(nonce);
        check(!peer.wasRevoked(Integer.parseInt(input.readLine()), input.readLine()),
                "another PC at the old address must not end the capture");
        String serverNonce = input.readLine();
        reject(() -> peer.verify(nonce, serverNonce, "00".repeat(32)), "refuse a spoofed server");
        TrustedPeer.Challenge challenge = peer.verify(nonce, serverNonce, input.readLine());
        System.out.println(challenge.phoneProof());
        String token = challenge.accept(input.readLine(), input.readLine());
        try (Socket socket = new Socket()) {
            PcmUpload upload = new PcmUpload(socket, "http://127.0.0.1:" + port, token, "android-java");
            byte[] frame = new byte[960];
            frame[0] = 3;
            frame[959] = 7;
            upload.write(frame, frame.length);
            System.out.println("streaming");
            int response = upload.response();
            check(response == 0 || response == 403, "PC ends the original upload on forget");
            check(peer.wasRevoked(Integer.parseInt(input.readLine()), input.readLine()),
                    "stop retries only after the original PC proves revocation");
            System.out.println("stopped");
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length == 1) { relay(Integer.parseInt(args[0])); return; }
        StreamHealth first = new StreamHealth(0);
        first.wrote(990);
        check(first.status(1000, 200, true, true) == StreamHealth.Event.CONFIRMED, "upload must be acknowledged by PC");
        check(first.status(2000, 0, false, false) == StreamHealth.Event.NONE, "one timeout must not interrupt audio");
        check(first.status(3000, 200, true, true) == StreamHealth.Event.NONE, "status recovery should be silent");
        check(first.watchdog(9100) == StreamHealth.Event.RETRY, "stalled upload must be closed");
        check(first.watchdog(11000) == StreamHealth.Event.NONE, "only close a stalled upload once");
        StreamHealth next = new StreamHealth(21000);
        check(next.watchdog(21100) == StreamHealth.Event.NONE, "new upload gets a fresh deadline after a long outage");
        check(first.status(21200, 409, true, false) == StreamHealth.Event.NONE, "stale monitor must stay retired");
        check(next.status(21500, 200, true, true) == StreamHealth.Event.CONFIRMED, "new connection can recover");
        check(next.status(22100, 200, true, false) == StreamHealth.Event.BUSY, "do not steal a different active stream");
        check(StreamHealth.backoff(0) == 500 && StreamHealth.backoff(1) == 1000
                && StreamHealth.backoff(2) == 2000 && StreamHealth.backoff(3) == 4000
                && StreamHealth.backoff(12) == 5000, "bounded retry delay");
        StreamHealth broken = new StreamHealth(0);
        broken.status(500, 200, true, true);
        broken.status(1000, 0, false, false);
        broken.status(2000, 0, false, false);
        check(broken.status(3000, 0, false, false) == StreamHealth.Event.RETRY, "repeated failures require recovery");
        // Independent vectors generated with Node's createHmac and raw hex key bytes.
        TrustedPeer peer = new TrustedPeer("10".repeat(16), "50".repeat(32));
        String client = "20".repeat(16), server = "30".repeat(16), token = "40".repeat(24);
        String valid = "7e669186c54a381f6bf2f137b0b2324c3c15c0873c23f687530f721a8718e653";
        String receipt = "5e49b06cabf499e92b09aa7c4551d8cc53c4f5b181d9aef73dc253fd3c6f61b3";
        String revoked = "afd3ee4cde7a876e2554941709cb33fb074d26b84512ddf897c0579f8a146523";
        check(!peer.wasRevoked(401, null), "ordinary 401 is only a failed candidate");
        check(!peer.wasRevoked(403, "00".repeat(32)), "a different PC cannot revoke this pairing");
        check(!peer.wasRevoked(401, valid), "server proof is not a revocation");
        check(peer.wasRevoked(401, revoked), "signed revocation must stop retrying");
        check(!new TrustedPeer("11".repeat(16), "50".repeat(32)).wasRevoked(401, revoked),
                "revocation cannot affect a new pairing");
        TrustedPeer.Challenge challenge = peer.verify(client, server, valid);
        check(challenge.phoneProof().equals("9095c825ab168ab42de22a1d9a4878236c75a8375e7f83150536f19ee79c2222"),
                "phone proof must match the PC implementation");
        check(challenge.accept(token, receipt).equals(token), "verify the returned session");
        reject(() -> peer.verify(client, server, "00".repeat(32)), "wrong computer at a remembered IP");
        reject(() -> peer.verify("21".repeat(16), server, valid), "old challenge replay");
        reject(() -> challenge.accept("41".repeat(24), receipt), "substituted upload token");
        reject(() -> challenge.accept(token, valid), "wrong proof role");
        check(!TrustedPeer.nonce().equals(TrustedPeer.nonce()), "fresh client nonce");
        check(LanDiscovery.parse(" office-pc ").toString().equals("http://office-pc:8787"), "bare hostname");
        check(LanDiscovery.parse("http://192.168.0.9:9000/").getPort() == 9000, "custom port");
        reject(() -> LanDiscovery.parse("http://name@192.168.0.9:9000"), "userinfo forbidden");
        reject(() -> LanDiscovery.parse("https://office-pc"), "unsupported scheme");
        reject(() -> LanDiscovery.parse("192.168.0.5:8787/other"), "path forbidden");
        check(!LanDiscovery.isLocal(InetAddress.getByName("8.8.8.8")), "public address forbidden");
        check(LanDiscovery.isLocal(InetAddress.getByName("100.64.12.3")), "VPN CGNAT address accepted");
        check(LanDiscovery.isLocal(InetAddress.getByName("198.18.0.7")), "VPN benchmark address accepted");
        InetAddress host = InetAddress.getByName("192.168.8.4");
        check(LanDiscovery.broadcast(host, 23).getHostAddress().equals("192.168.9.255"), "Wi-Fi subnet broadcast");
        check(LanDiscovery.broadcast(host, 31) == null, "point-to-point network has no broadcast");
        for (String request : new String[] {null, "test_discovery_id"}) {
            try (DatagramSocket pc = new DatagramSocket(0, InetAddress.getByName("127.0.0.1"));
                 DatagramSocket phone = new DatagramSocket() {
                     @Override public void send(DatagramPacket packet) throws java.io.IOException {
                         if ("127.0.0.2".equals(packet.getAddress().getHostAddress())) throw new NoRouteToHostException();
                         super.send(packet);
                     }
                 }) {
                pc.setSoTimeout(2000);
                String suffix = request == null ? "" : ":" + request;
                var listener = java.util.concurrent.CompletableFuture.runAsync(() -> {
                    try {
                        DatagramPacket query = new DatagramPacket(new byte[150], 150);
                        pc.receive(query);
                        String received = new String(query.getData(), 0, query.getLength(), java.nio.charset.StandardCharsets.UTF_8);
                        check(received.equals("LAN_AUDIO_DISCOVER_V1" + suffix), "silent versus user-initiated discovery");
                        for (String reply : new String[] {"-1", "X", "65536", "8787:wrong-id", "8890" + suffix}) {
                            byte[] data = ("LAN_AUDIO_HERE_V1:" + reply).getBytes(java.nio.charset.StandardCharsets.UTF_8);
                            pc.send(new DatagramPacket(data, data.length, query.getSocketAddress()));
                        }
                    } catch (Exception error) { throw new RuntimeException(error); }
                });
                var found = new java.util.ArrayList<String>();
                LanDiscovery.scan(phone, java.util.List.of(InetAddress.getByName("127.0.0.2"), pc.getLocalAddress()),
                        pc.getLocalPort(), request, 400, (address, port) -> found.add(address.getHostAddress() + ":" + port));
                listener.get();
                check(found.equals(java.util.List.of("127.0.0.1:8890")), "ignore unrelated replies and tolerate individual send failures");
            }
        }
        LatestPcm frames = new LatestPcm();
        byte[] output = new byte[960];
        frames.offer(new byte[]{2, 3}, 2);
        frames.offer(new byte[]{3, 4}, 2);
        frames.discard();
        check(frames.poll(output) == 0, "reconnect drops all offline PCM");
        frames.offer(new byte[]{4, 5}, 2);
        frames.offer(new byte[]{6, 7}, 2);
        check(frames.take(output) == 2 && output[0] == 4, "20 ms capture burst lost its first 10 ms");
        check(frames.take(output) == 2 && output[0] == 6, "20 ms capture burst lost its second 10 ms");
        for (byte i = 0; i < 10; i++) frames.offer(new byte[]{i, 0}, 2);
        for (byte i = 6; i < 10; i++)
            check(frames.poll(output) == 2 && output[0] == i, "slow sender must retain only the latest four frames in order");
        check(frames.poll(output) == 0, "capture backlog exceeded 40 ms");
        reject(() -> frames.offer(output, -6), "recording errors must reach the capture owner");
        reject(() -> frames.offer(output, 3), "reject half PCM samples");
        var propagated = new java.util.concurrent.atomic.AtomicBoolean();
        Thread stopped = new Thread(() -> {
            try { frames.take(output); }
            catch (InterruptedException expected) { propagated.set(true); }
        });
        stopped.start();
        stopped.interrupt();
        stopped.join(500);
        check(!stopped.isAlive() && propagated.get(), "stop must interrupt an idle sender");
        System.out.println("Android reconnect timing, conflict and retired monitor passed");
    }
}

