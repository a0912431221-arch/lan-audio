package local.lanaudio;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.wifi.WifiManager;
import android.os.SystemClock;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONException;
import org.json.JSONObject;

/** All requests in one attempt use the same physical Wi-Fi route, including when mobile data is the default. */
final class LanClient implements AutoCloseable {
    static final class Link {
        final String address, token;
        final TrustedPeer peer;
        final long networkId;

        Link(String address, String token, TrustedPeer peer, long networkId) {
            this.address = address;
            this.token = token;
            this.peer = peer;
            this.networkId = networkId;
        }
    }

    static final class Response {
        final int code;
        final JSONObject data;
        Response(int code, JSONObject data) { this.code = code; this.data = data; }
    }

    static final class Unrecognized extends IOException {
        Unrecognized() { super("未找到认可此手机的电脑，请确认电脑是否已忘记设备，或重新配对。"); }
    }

    static final class Revoked extends IOException {
        Revoked() { super("电脑已明确忘记此手机，需要重新配对。"); }
    }

    private final Context context;
    private final Set<HttpURLConnection> calls = ConcurrentHashMap.newKeySet();
    private final Set<Closeable> sockets = ConcurrentHashMap.newKeySet();
    private final AtomicBoolean closed = new AtomicBoolean();
    private Network network;
    private LinkProperties properties;

    LanClient(Context context) { this.context = context.getApplicationContext(); }

    private void ensureOpen() throws InterruptedIOException {
        if (closed.get() || Thread.currentThread().isInterrupted()) throw new InterruptedIOException("已取消连接");
    }

    boolean isClosed() { return closed.get(); }

    @SuppressWarnings("deprecation")
    long wifi() throws IOException {
        ensureOpen();
        if (network != null) return network.getNetworkHandle();
        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        if (manager != null) {
            Set<Network> available = new LinkedHashSet<>();
            Network active = manager.getActiveNetwork();
            if (active != null) available.add(active);
            Collections.addAll(available, manager.getAllNetworks());
            for (Network candidate : available) {
                NetworkCapabilities caps = manager.getNetworkCapabilities(candidate);
                if (caps == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue;
                LinkProperties link = manager.getLinkProperties(candidate);
                if (link == null) continue;
                for (LinkAddress local : link.getLinkAddresses()) {
                    if (!(local.getAddress() instanceof Inet4Address)) continue;
                    network = candidate;
                    properties = link;
                    return candidate.getNetworkHandle();
                }
            }
        }
        throw new IOException("未连接 Wi-Fi，请将手机与电脑连接至同一局域网");
    }

    private String resolve(String raw) throws IOException {
        URI uri = LanDiscovery.parse(raw);
        for (InetAddress address : network.getAllByName(uri.getHost())) {
            if (LanDiscovery.isLocal(address)) return "http://" + address.getHostAddress() + ":" + uri.getPort();
        }
        throw new IOException("仅支持局域网 IPv4 地址");
    }

    /** Only an explicit discovery has a requestId. A remembered PC is always looked up silently. */
    Link discover(String preferred, String requestId, boolean explicitAddress) throws IOException, InterruptedException {
        wifi();
        String target = explicitAddress ? resolve(preferred) : null;
        return search(target == null ? preferred : target, requestId, null, false, target);
    }

    Link known(String preferred, TrustedPeer peer, boolean readyOnly) throws IOException, InterruptedException {
        return search(preferred, null, Objects.requireNonNull(peer), readyOnly, null);
    }

    private Link search(String preferred, String requestId, TrustedPeer peer, boolean readyOnly, String target)
            throws IOException, InterruptedException {
        long networkId = wifi();
        BlockingQueue<Link> results = new LinkedBlockingQueue<>(1);
        Set<String> tested = ConcurrentHashMap.newKeySet();
        AtomicBoolean revoked = new AtomicBoolean();
        ExecutorService workers = Executors.newFixedThreadPool(5);
        try {
            if (!preferred.isEmpty()) {
                workers.submit(() -> {
                    try {
                        String endpoint = resolve(preferred);
                        if (peer != null) {
                            if (tested.add(endpoint)) authenticateCandidate(endpoint, peer, readyOnly, results, revoked);
                        } else {
                            JSONObject body = new JSONObject().put("requestId", requestId);
                            Response reply = request(endpoint, "/api/connection-requests", body, null, 1800);
                            if (reply.code == 200 && requestId.equals(reply.data.optString("requestId")))
                                results.offer(new Link(endpoint, null, null, networkId));
                        }
                    } catch (IOException | JSONException ignored) { /* UDP may still succeed. */ }
                });
            }
            workers.submit(() -> {
                try {
                    scan(preferred, requestId, target != null, (address, port) -> {
                        if (!LanDiscovery.isLocal(address) || isClosed() || workers.isShutdown()) return;
                        String endpoint = "http://" + address.getHostAddress() + ":" + port;
                        if (target != null && !target.equals(endpoint)) return;
                        if (peer == null) results.offer(new Link(endpoint, null, null, networkId));
                        else if (tested.size() < 32 && tested.add(endpoint)) {
                            workers.submit(() -> authenticateCandidate(endpoint, peer, readyOnly, results, revoked));
                        }
                    });
                } catch (IOException | SecurityException | RejectedExecutionException ignored) {
                    // A missing multicast route or an unavailable UDP socket must not cancel HTTP.
                }
            });
            Link result = results.poll(peer == null ? 2550 : 3250, TimeUnit.MILLISECONDS);
            ensureOpen();
            if (result != null) return result;
            if (revoked.get()) throw new Revoked();
            throw new IOException("未找到电脑，请检查同一 Wi-Fi、电脑端和防火墙，或填写电脑地址后重试");
        } finally {
            workers.shutdownNow();
            for (Closeable socket : sockets) closeQuietly(socket);
        }
    }

    private void authenticateCandidate(String endpoint, TrustedPeer peer, boolean readyOnly,
                                       BlockingQueue<Link> results, AtomicBoolean revoked) {
        if (!results.isEmpty()) return;
        try { results.offer(authenticate(endpoint, peer, readyOnly)); }
        catch (Unrecognized denied) { /* An unverified candidate cannot revoke a pairing. */ }
        catch (Revoked denied) { revoked.set(true); }
        catch (IOException ignored) { /* A response is only a candidate until the proof checks out. */ }
    }

    private void scan(String preferred, String requestId, boolean directedOnly, java.util.function.BiConsumer<InetAddress, Integer> onReply)
            throws IOException {
        LinkedHashSet<InetAddress> targets = new LinkedHashSet<>();
        if (!directedOnly) {
            for (LinkAddress local : properties.getLinkAddresses()) {
                InetAddress directed = LanDiscovery.broadcast(local.getAddress(), local.getPrefixLength());
                if (directed != null) targets.add(directed);
            }
            targets.add(InetAddress.getByName("255.255.255.255"));
            targets.add(InetAddress.getByName(LanDiscovery.GROUP));
        }
        if (!preferred.isEmpty()) {
            try {
                String host = LanDiscovery.parse(preferred).getHost();
                if (host.matches("[0-9.]+")) {
                    InetAddress destination = InetAddress.getByName(host);
                    if (LanDiscovery.isLocal(destination)) targets.add(destination);
                }
            } catch (IOException ignored) { }
        }
        WifiManager.MulticastLock lock = null;
        MulticastSocket socket = new MulticastSocket(0);
        sockets.add(socket);
        try (MulticastSocket route = socket) {
            ensureOpen();
            network.bindSocket(route);
            try { route.setBroadcast(true); } catch (SocketException ignored) { }
            try {
                String name = properties.getInterfaceName();
                NetworkInterface nic = name == null ? null : NetworkInterface.getByName(name);
                if (nic != null) route.setNetworkInterface(nic);
                route.setTimeToLive(1);
            } catch (IOException | RuntimeException ignored) { }
            try {
                WifiManager wifi = context.getSystemService(WifiManager.class);
                if (wifi != null) {
                    lock = wifi.createMulticastLock("LanAudioDiscovery");
                    lock.setReferenceCounted(false);
                    lock.acquire();
                }
            } catch (RuntimeException ignored) { /* Unicast responses may still work without a lock. */ }
            LanDiscovery.scan(route, targets, LanDiscovery.PORT, requestId, 1950, onReply);
        } finally {
            sockets.remove(socket);
            if (lock != null) try { if (lock.isHeld()) lock.release(); } catch (RuntimeException ignored) { }
        }
    }

    Link pair(String raw, String pin, String requestId, long deadline) throws IOException, InterruptedException {
        long networkId = wifi();
        String endpoint = resolve(raw);
        try {
            JSONObject payload = new JSONObject().put("remember", true);
            if (requestId != null) payload.put("requestId", requestId);
            else payload.put("code", pin);
            while (true) {
                long remaining = deadline == 0 ? 5000 : deadline - SystemClock.elapsedRealtime();
                if (remaining <= 0) throw new IOException("连接请求已过期，请重新寻找电脑");
                Response result = request(endpoint, "/api/pair", payload, null, (int) Math.min(5000, remaining));
                if (result.code == 200) {
                    String token = pcmToken(result.data);
                    TrustedPeer peer = null;
                    if (result.data.has("deviceId") || result.data.has("deviceSecret"))
                        peer = new TrustedPeer(result.data.optString("deviceId"), result.data.optString("deviceSecret"));
                    return new Link(endpoint, token, peer, networkId);
                }
                if (result.code == 403 || result.code == 410) throw new IOException("电脑已拒绝或请求已过期，请重新寻找电脑");
                if (result.code == 401) throw new IOException("配对码错误");
                if (result.code == 429) throw new IOException("尝试过多，请一分钟后重试");
                if (result.code != 202 || deadline == 0) throw new IOException("电脑未接受连接（HTTP " + result.code + "）");
                Thread.sleep(Math.min(1000, Math.max(0, deadline - SystemClock.elapsedRealtime())));
            }
        } catch (JSONException invalid) { throw new IOException("配对响应无效"); }
    }

    private Link authenticate(String endpoint, TrustedPeer peer, boolean readyOnly) throws IOException {
        try {
            String nonce = TrustedPeer.nonce();
            JSONObject body = new JSONObject().put("deviceId", peer.id).put("clientNonce", nonce);
            JSONObject challenge = reconnect(endpoint, body, peer);
            String server = challenge.optString("serverNonce");
            TrustedPeer.Challenge verified = peer.verify(nonce, server, challenge.optString("proof"));
            if (readyOnly) return new Link(endpoint, null, peer, network.getNetworkHandle());
            body.put("serverNonce", server).put("proof", verified.phoneProof());
            JSONObject session = reconnect(endpoint, body, peer);
            String token = verified.accept(pcmToken(session), session.optString("proof"));
            return new Link(endpoint, token, peer, network.getNetworkHandle());
        } catch (JSONException invalid) { throw new IOException("电脑身份验证响应无效"); }
    }

    private JSONObject reconnect(String endpoint, JSONObject body, TrustedPeer peer) throws IOException {
        Response result = request(endpoint, "/api/reconnect", body, null, 1400);
        if (result.code == 401 || result.code == 403) {
            String revocation = result.data == null ? "" : result.data.optString("revocationProof", "");
            if (!revocation.isEmpty()) {
                try { peer.verifyRevocation(revocation); } catch (IOException invalid) { throw new Unrecognized(); }
                throw new Revoked();
            }
            throw new Unrecognized();
        }
        if (result.code != 200) throw new IOException("电脑暂时无法恢复配对");
        return result.data;
    }

    private static String pcmToken(JSONObject data) throws IOException {
        if (data.optInt("sampleRate") != 48000 || data.optInt("channels") != 1 || !"s16le".equals(data.optString("format")))
            throw new IOException("电脑音频协议不兼容，请更新电脑端");
        String token = data.optString("token");
        if (!token.matches("[0-9a-f]{48}")) throw new IOException("无效的配对凭据");
        return token;
    }

    Response status(Link link) throws IOException {
        return request(link.address, "/api/status", null, link.token, 1800);
    }

    Socket uploadSocket() throws IOException {
        Socket socket = new Socket();
        sockets.add(socket);
        try {
            ensureOpen();
            network.bindSocket(socket);
            return socket;
        } catch (IOException | RuntimeException error) {
            closeQuietly(socket);
            throw error;
        }
    }

    private Response request(String address, String path, JSONObject body, String token, int timeout) throws IOException {
        ensureOpen();
        HttpURLConnection connection = (HttpURLConnection) network.openConnection(new URL(address + path), Proxy.NO_PROXY);
        calls.add(connection);
        try {
            ensureOpen();
            connection.setConnectTimeout(timeout);
            connection.setReadTimeout(timeout);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream output = connection.getOutputStream()) { output.write(bytes); }
            }
            int code = connection.getResponseCode();
            InputStream responseStream = code >= 400 ? connection.getErrorStream() : connection.getInputStream();
            if (responseStream == null) return new Response(code, null);
            try (InputStream input = responseStream; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[1024];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    bytes.write(buffer, 0, count);
                    if (bytes.size() > 4096) throw new IOException("电脑响应过大");
                }
                return new Response(code, new JSONObject(bytes.toString("UTF-8")));
            } catch (JSONException malformed) { throw new IOException("电脑响应无效"); }
        } finally {
            calls.remove(connection);
            connection.disconnect();
        }
    }

    private static void closeQuietly(Closeable resource) {
        try { resource.close(); } catch (IOException ignored) { }
    }

    @Override public void close() {
        if (!closed.compareAndSet(false, true)) return;
        for (Closeable socket : sockets) closeQuietly(socket);
        if (!calls.isEmpty()) new Thread(() -> {
            for (HttpURLConnection call : calls) call.disconnect();
        }, "wifi-abort").start();
    }
}
