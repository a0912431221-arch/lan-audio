package local.lanaudio;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;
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

/** All requests in one attempt use the same selected LAN or VPN route. */
final class LanClient implements AutoCloseable {
    static final class Route {
        final Network network;
        final LinkProperties properties;
        final boolean vpn;
        final boolean wifi;

        Route(Network network, LinkProperties properties, boolean vpn, boolean wifi) {
            this.network = network;
            this.properties = properties;
            this.vpn = vpn;
            this.wifi = wifi;
        }
    }

    static final class Resolved {
        final String endpoint;
        final Route route;

        Resolved(String endpoint, Route route) {
            this.endpoint = endpoint;
            this.route = route;
        }
    }

    static final class Link {
        final String address, token;
        final TrustedPeer peer;
        final long networkId;
        final Route route;

        Link(String address, String token, TrustedPeer peer, long networkId) {
            this(address, token, peer, networkId, null);
        }

        Link(String address, String token, TrustedPeer peer, long networkId, Route route) {
            this.address = address; this.token = token; this.peer = peer;
            this.networkId = networkId; this.route = route;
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

    private ConnectivityManager connectivity() throws IOException {
        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        if (manager == null) throw new IOException("系统没有可用的网络管理器");
        return manager;
    }

    private List<Route> routes() throws IOException {
        ConnectivityManager manager = connectivity();
        Set<Network> available = new LinkedHashSet<>();
        Network active = manager.getActiveNetwork();
        if (active != null) available.add(active);
        Collections.addAll(available, manager.getAllNetworks());
        List<Route> result = new ArrayList<>();
        for (Network candidate : available) {
            NetworkCapabilities caps = manager.getNetworkCapabilities(candidate);
            if (caps == null) continue;
            boolean wifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
            boolean vpn = caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
            if (!wifi && !vpn) continue;
            LinkProperties link = manager.getLinkProperties(candidate);
            if (link == null || link.getLinkAddresses().stream().noneMatch(item -> item.getAddress() instanceof Inet4Address)) continue;
            result.add(new Route(candidate, link, vpn, wifi));
        }
        result.sort((left, right) -> Boolean.compare(right.wifi && !right.vpn, left.wifi && !left.vpn));
        if (result.isEmpty()) throw new IOException("未找到可用的 Wi-Fi 或 VPN 网络");
        return result;
    }

    @SuppressWarnings("deprecation")
    long selectRoute() throws IOException {
        ensureOpen();
        Route selected = routes().get(0);
        network = selected.network;
        properties = selected.properties;
        return selected.network.getNetworkHandle();
    }

    List<PhoneAddress> phoneAddresses() throws IOException {
        Set<String> excluded = new HashSet<>();
        List<PhoneAddress> candidates = new ArrayList<>();
        List<Route> available;
        try { available = routes(); }
        catch (IOException noManagedNetwork) { available = Collections.emptyList(); }
        for (Route route : available) {
            if (route.vpn) {
                excluded.add(route.properties.getInterfaceName());
                continue;
            }
            if (!route.wifi) continue;
            for (LinkAddress local : route.properties.getLinkAddresses()) {
                PhoneAddress wifi = PhoneAddress.wifi(local.getAddress(), route.network.getNetworkHandle(),
                        route.properties.getInterfaceName());
                if (wifi != null) candidates.add(wifi);
            }
        }
        try { candidates.addAll(PhoneAddress.tethered(excluded)); }
        catch (SocketException | SecurityException unavailable) {
            if (candidates.isEmpty()) throw unavailable;
        }
        return PhoneAddress.choices(candidates);
    }

    private Resolved resolve(String raw) throws IOException {
        URI uri = LanDiscovery.parse(raw);
        List<Route> candidates = routes();
        InetAddress chosen = null;
        Route chosenRoute = null;
        int chosenSpecificity = -1;
        for (Route candidate : candidates) {
            try {
                for (InetAddress address : candidate.network.getAllByName(uri.getHost())) {
                    if (!LanDiscovery.isLocal(address)) continue;
                    int specificity = routeSpecificity(candidate.properties, address);
                    if (specificity > chosenSpecificity || (specificity == chosenSpecificity
                            && chosenRoute != null && chosenRoute.vpn && !candidate.vpn)) {
                        chosen = address; chosenRoute = candidate; chosenSpecificity = specificity;
                    }
                }
            } catch (IOException | RuntimeException ignored) { /* Try the other physical or VPN route. */ }
        }
        if (chosen != null) {
            network = chosenRoute.network; properties = chosenRoute.properties;
            return new Resolved("http://" + chosen.getHostAddress() + ":" + uri.getPort(), chosenRoute);
        }
        throw new IOException("仅支持局域网 IPv4 地址");
    }

    private static int routeSpecificity(LinkProperties link, InetAddress address) {
        int best = -1;
        for (RouteInfo route : link.getRoutes()) if (route.matches(address))
            best = Math.max(best, route.getDestination().getPrefixLength());
        for (LinkAddress local : link.getLinkAddresses()) {
            if (sameSubnet(local.getAddress(), address, local.getPrefixLength()))
                best = Math.max(best, local.getPrefixLength());
        }
        return best;
    }

    private static boolean sameSubnet(InetAddress left, InetAddress right, int prefix) {
        if (!(left instanceof Inet4Address) || !(right instanceof Inet4Address) || prefix < 0 || prefix > 32)
            return false;
        byte[] a = left.getAddress(), b = right.getAddress();
        int whole = prefix / 8, remainder = prefix % 8;
        for (int i = 0; i < whole; i++) if (a[i] != b[i]) return false;
        int mask = (255 << (8 - remainder)) & 255;
        return remainder == 0 || ((a[whole] & 255) & mask) == ((b[whole] & 255) & mask);
    }

    /** Only an explicit discovery has a requestId. A remembered PC is always looked up silently. */
    Link discover(String preferred, String requestId, boolean explicitAddress) throws IOException, InterruptedException {
        selectRoute();
        Resolved target = explicitAddress ? resolve(preferred) : null;
        return search(target == null ? preferred : target.endpoint, requestId, null, false,
                target == null ? null : target.endpoint, target == null ? null : target.route);
    }

    Link known(String preferred, TrustedPeer peer, boolean readyOnly) throws IOException, InterruptedException {
        return search(preferred, null, Objects.requireNonNull(peer), readyOnly, null, null);
    }

    private Link search(String preferred, String requestId, TrustedPeer peer, boolean readyOnly, String target, Route targetRoute)
            throws IOException, InterruptedException {
        selectRoute();
        BlockingQueue<Link> results = new LinkedBlockingQueue<>(1);
        Set<String> tested = ConcurrentHashMap.newKeySet();
        AtomicBoolean revoked = new AtomicBoolean();
        ExecutorService workers = Executors.newFixedThreadPool(5);
        try {
            if (!preferred.isEmpty()) {
                workers.submit(() -> {
                    try {
                        Resolved resolved = resolve(preferred);
                        String endpoint = resolved.endpoint;
                        if (peer != null) {
                            if (tested.add(endpoint)) authenticateCandidate(endpoint, peer, readyOnly, results, revoked, resolved.route);
                        } else {
                            JSONObject body = new JSONObject().put("requestId", requestId);
                            Response reply = request(endpoint, "/api/connection-requests", body, null, 1800, resolved.route);
                            if (reply.code == 200 && requestId.equals(reply.data.optString("requestId")))
                                results.offer(new Link(endpoint, null, null, resolved.route.network.getNetworkHandle(), resolved.route));
                        }
                    } catch (IOException | JSONException ignored) { /* UDP may still succeed. */ }
                });
            }
            List<Route> scanRoutes = target != null
                    ? List.of(targetRoute == null ? new Route(network, properties, false, true) : targetRoute) : routes();
            for (Route route : scanRoutes) workers.submit(() -> {
                try {
                    scan(route, preferred, requestId, target != null, (address, port) -> {
                        if (!LanDiscovery.isLocal(address) || isClosed() || workers.isShutdown()) return;
                        String endpoint = "http://" + address.getHostAddress() + ":" + port;
                        if (target != null && !target.equals(endpoint)) return;
                        if (peer == null) results.offer(new Link(endpoint, null, null, route.network.getNetworkHandle(), route));
                        else if (tested.size() < 32 && tested.add(endpoint)) {
                            workers.submit(() -> authenticateCandidate(endpoint, peer, readyOnly, results, revoked, route));
                        }
                    });
                } catch (IOException | SecurityException | RejectedExecutionException ignored) {
                    // A missing route or an unavailable UDP socket must not cancel HTTP.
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
                                       BlockingQueue<Link> results, AtomicBoolean revoked, Route route) {
        if (!results.isEmpty()) return;
        try { results.offer(authenticate(endpoint, peer, readyOnly, route)); }
        catch (Unrecognized denied) { /* An unverified candidate cannot revoke a pairing. */ }
        catch (Revoked denied) { revoked.set(true); }
        catch (IOException ignored) { /* A response is only a candidate until the proof checks out. */ }
    }

    private void scan(Route routeChoice, String preferred, String requestId, boolean directedOnly, java.util.function.BiConsumer<InetAddress, Integer> onReply)
            throws IOException {
        LinkedHashSet<InetAddress> targets = new LinkedHashSet<>();
        if (!directedOnly) {
            for (LinkAddress local : routeChoice.properties.getLinkAddresses()) {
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
        try (MulticastSocket bound = socket) {
            ensureOpen();
            routeChoice.network.bindSocket(socket);
            try { bound.setBroadcast(true); } catch (SocketException ignored) { }
            try {
                String name = routeChoice.properties.getInterfaceName();
                NetworkInterface nic = name == null ? null : NetworkInterface.getByName(name);
                if (nic != null) bound.setNetworkInterface(nic);
                bound.setTimeToLive(1);
            } catch (IOException | RuntimeException ignored) { }
            try {
                WifiManager wifi = context.getSystemService(WifiManager.class);
                if (wifi != null) {
                    lock = wifi.createMulticastLock("LanAudioDiscovery");
                    lock.setReferenceCounted(false);
                    lock.acquire();
                }
            } catch (RuntimeException ignored) { /* Unicast responses may still work without a lock. */ }
            LanDiscovery.scan(bound, targets, LanDiscovery.PORT, requestId, 1950, onReply);
        } finally {
            sockets.remove(socket);
            if (lock != null) try { if (lock.isHeld()) lock.release(); } catch (RuntimeException ignored) { }
        }
    }

    Link pair(String raw, String pin, String requestId, long deadline) throws IOException, InterruptedException {
        selectRoute();
        Resolved resolved = resolve(raw);
        String endpoint = resolved.endpoint;
        long networkId = resolved.route.network.getNetworkHandle();
        try {
            JSONObject payload = new JSONObject().put("remember", true);
            if (requestId != null) payload.put("requestId", requestId);
            else payload.put("code", pin);
            while (true) {
                long remaining = deadline == 0 ? 5000 : deadline - SystemClock.elapsedRealtime();
                if (remaining <= 0) throw new IOException("连接请求已过期，请重新寻找电脑");
                Response result = request(endpoint, "/api/pair", payload, null, (int) Math.min(5000, remaining), resolved.route);
                if (result.code == 200) {
                    String token = pcmToken(result.data);
                    TrustedPeer peer = null;
                    if (result.data.has("deviceId") || result.data.has("deviceSecret"))
                        peer = new TrustedPeer(result.data.optString("deviceId"), result.data.optString("deviceSecret"));
                    return new Link(endpoint, token, peer, networkId, resolved.route);
                }
                if (result.code == 403 || result.code == 410) throw new IOException("电脑已拒绝或请求已过期，请重新寻找电脑");
                if (result.code == 401) throw new IOException("配对码错误");
                if (result.code == 429) throw new IOException("尝试过多，请一分钟后重试");
                if (result.code != 202 || deadline == 0) throw new IOException("电脑未接受连接（HTTP " + result.code + "）");
                Thread.sleep(Math.min(1000, Math.max(0, deadline - SystemClock.elapsedRealtime())));
            }
        } catch (JSONException invalid) { throw new IOException("配对响应无效"); }
    }

    private Link authenticate(String endpoint, TrustedPeer peer, boolean readyOnly, Route route) throws IOException {
        try {
            String nonce = TrustedPeer.nonce();
            JSONObject body = new JSONObject().put("deviceId", peer.id).put("clientNonce", nonce);
            JSONObject challenge = reconnect(endpoint, body, peer, route);
            String server = challenge.optString("serverNonce");
            TrustedPeer.Challenge verified = peer.verify(nonce, server, challenge.optString("proof"));
            if (readyOnly) return new Link(endpoint, null, peer, route.network.getNetworkHandle(), route);
            body.put("serverNonce", server).put("proof", verified.phoneProof());
            JSONObject session = reconnect(endpoint, body, peer, route);
            String token = verified.accept(pcmToken(session), session.optString("proof"));
            return new Link(endpoint, token, peer, route.network.getNetworkHandle(), route);
        } catch (JSONException invalid) { throw new IOException("电脑身份验证响应无效"); }
    }

    private JSONObject reconnect(String endpoint, JSONObject body, TrustedPeer peer, Route route) throws IOException {
        Response result = request(endpoint, "/api/reconnect", body, null, 1400, route);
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
        return request(link.address, "/api/status", null, link.token, 1800, link.route);
    }

    Socket uploadSocket(Link link) throws IOException {
        Socket socket = new Socket();
        sockets.add(socket);
        try {
            ensureOpen();
            Route selected = link.route;
            if (selected == null) selected = resolve(link.address).route;
            selected.network.bindSocket(socket);
            return socket;
        } catch (IOException | RuntimeException error) {
            closeQuietly(socket);
            throw error;
        }
    }

    private Response request(String address, String path, JSONObject body, String token, int timeout) throws IOException {
        return request(address, path, body, token, timeout, null);
    }

    private Response request(String address, String path, JSONObject body, String token, int timeout, Route route) throws IOException {
        ensureOpen();
        Network selected = route == null ? null : route.network;
        if (selected == null) {
            try { selected = resolve(address).route.network; }
            catch (IOException ignored) { selectRoute(); selected = network; }
        }
        HttpURLConnection connection = (HttpURLConnection) selected.openConnection(new URL(address + path), Proxy.NO_PROXY);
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
