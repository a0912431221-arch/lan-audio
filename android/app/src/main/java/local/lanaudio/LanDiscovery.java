package local.lanaudio;

import java.io.IOException;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.Collection;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;

/** IPv4 discovery on a socket already bound to the selected LAN or VPN route. */
final class LanDiscovery {
    static final int PORT = 8789;
    static final String GROUP = "239.255.87.89";

    static URI parse(String raw) throws IOException {
        String value = raw.trim().replaceAll("/+$", "");
        try {
            URI uri = URI.create(value.contains("://") ? value : "http://" + value);
            if ("http".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null
                    && !uri.getHost().contains(":") && uri.getUserInfo() == null
                    && (uri.getPath() == null || uri.getPath().isEmpty()) && !value.endsWith(":")
                    && uri.getQuery() == null && uri.getFragment() == null && uri.getPort() != 0 && uri.getPort() <= 65535) {
                return URI.create("http://" + uri.getHost() + ":" + (uri.getPort() == -1 ? 8787 : uri.getPort()));
            }
        } catch (IllegalArgumentException ignored) { }
        throw new IOException("请填写电脑的局域网 IPv4 地址或主机名，可包含端口");
    }

    static boolean isLocal(InetAddress address) {
        if (!(address instanceof Inet4Address)) return false;
        if (address.isSiteLocalAddress() || address.isLinkLocalAddress()) return true;
        byte[] bytes = address.getAddress();
        int first = bytes[0] & 255, second = bytes[1] & 255;
        // Tailscale and some other VPN overlays use the shared CGNAT range.
        if (first == 100 && second >= 64 && second <= 127) return true;
        // WireGuard/TUN implementations sometimes expose RFC 2544's benchmark range.
        return first == 198 && second >= 18 && second <= 19;
    }

    static InetAddress broadcast(InetAddress address, int prefix) throws UnknownHostException {
        if (!(address instanceof Inet4Address) || prefix < 1 || prefix > 30) return null;
        byte[] bytes = address.getAddress();
        for (int bit = prefix; bit < 32; bit++) bytes[bit / 8] |= (byte) (128 >> (bit % 8));
        return InetAddress.getByAddress(bytes);
    }

    static void scan(DatagramSocket socket, Collection<InetAddress> targets, int port, String requestId,
                     int durationMs, BiConsumer<InetAddress, Integer> onReply) throws IOException {
        String suffix = requestId == null ? "" : ":" + requestId;
        byte[] query = ("LAN_AUDIO_DISCOVER_V1" + suffix).getBytes(StandardCharsets.UTF_8);
        DatagramPacket reply = new DatagramPacket(new byte[128], 128);
        long deadline = now() + durationMs;
        while (!socket.isClosed() && !Thread.currentThread().isInterrupted() && now() < deadline) {
            for (InetAddress target : targets) {
                try { socket.send(new DatagramPacket(query, query.length, target, port)); }
                catch (IOException | SecurityException unavailableRoute) { /* Try the remaining routes. */ }
            }
            long until = Math.min(deadline, now() + 350);
            while (!socket.isClosed() && !Thread.currentThread().isInterrupted() && now() < until) {
                socket.setSoTimeout((int) Math.max(1, until - now()));
                reply.setLength(128);
                try { socket.receive(reply); }
                catch (SocketTimeoutException timeout) { break; }
                String text = new String(reply.getData(), 0, reply.getLength(), StandardCharsets.UTF_8);
                String prefix = "LAN_AUDIO_HERE_V1:";
                if (!text.startsWith(prefix) || !text.endsWith(suffix) || text.length() <= prefix.length() + suffix.length()) continue;
                String number = text.substring(prefix.length(), text.length() - suffix.length());
                if (!number.matches("[0-9]{1,5}")) continue;
                int httpPort = Integer.parseInt(number);
                if (httpPort > 0 && httpPort <= 65535) onReply.accept(reply.getAddress(), httpPort);
            }
        }
    }

    private static long now() { return TimeUnit.NANOSECONDS.toMillis(System.nanoTime()); }
}
