package local.lanaudio;

import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.nio.channels.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

/** One explicitly started capture. Only the listening address changes when Wi-Fi is lost. */
final class PhoneAudioServer implements AutoCloseable {
    static final int PORT = 8790;
    private static final String FORMAT = " 48000 1 s16le";
    private static final int MAX_CLIENTS = 6;
    private final Selector selector;
    private final Runnable changed;
    private final LongSupplier clock;
    private final LatestPcm frames = new LatestPcm();
    private final Set<Client> clients = new LinkedHashSet<>();
    private ServerSocketChannel listener;
    private Client pending, streaming;
    private String address, secret;
    private volatile State state = new State(null, null, null);

    static final class State {
        final String address, connected;
        final Request request;
        State(String address, String connected, Request request) {
            this.address = address; this.connected = connected; this.request = request;
        }
    }

    final class Request {
        final String computer;
        private volatile Boolean allowed;
        Request(String computer) { this.computer = computer; }
        synchronized void decide(boolean allow) {
            if (allowed != null) return;
            allowed = allow;
            selector.wakeup();
        }
    }

    PhoneAudioServer(Runnable changed) throws IOException {
        this(changed, () -> TimeUnit.NANOSECONDS.toMillis(System.nanoTime()));
    }

    PhoneAudioServer(Runnable changed, LongSupplier clock) throws IOException {
        this.changed = changed;
        this.clock = clock;
        selector = Selector.open();
        new Thread(this::run, "phone-audio-server").start();
    }

    State state() { return state; }
    boolean isClosed() { return !selector.isOpen(); }

    synchronized int listen(InetAddress local, int port) throws IOException {
        if (!selector.isOpen()) throw new ClosedChannelException();
        if (!(local instanceof Inet4Address) || !(local.isSiteLocalAddress() || local.isLoopbackAddress()))
            throw new IOException("仅支持局域网 IPv4 地址");
        unbind();
        // NIO can keep the old native listener alive until cancelled keys are deregistered.
        // Process those keys before rebinding a returning Wi-Fi network to the same port.
        selector.selectNow();
        ServerSocketChannel channel = ServerSocketChannel.open();
        try {
            channel.configureBlocking(false);
            channel.socket().setReuseAddress(true);
            channel.bind(new InetSocketAddress(local, port), MAX_CLIENTS);
            selector.wakeup();
            channel.register(selector, SelectionKey.OP_ACCEPT);
            listener = channel;
            address = local.getHostAddress();
            publish();
            return channel.socket().getLocalPort();
        } catch (IOException | RuntimeException failure) {
            closeQuietly(channel);
            throw failure;
        }
    }

    synchronized void unbind() {
        if (listener != null) closeQuietly(listener);
        listener = null; address = null;
        for (Client client : new ArrayList<>(clients)) client.close();
        frames.discard();
        publish();
        selector.wakeup();
    }

    void offer(byte[] data, int count) throws IOException {
        frames.offer(data, count);
        if (state.connected != null) selector.wakeup();
    }

    @Override public synchronized void close() {
        if (!selector.isOpen()) return;
        unbind();
        secret = null;
        closeQuietly(selector);
    }

    private static void closeQuietly(Closeable channel) {
        try { channel.close(); } catch (IOException ignored) { }
    }

    private void publish() {
        String connected = streaming == null ? null : streaming.computer;
        Request request = pending == null ? null : pending.request;
        if (Objects.equals(state.address, address) && Objects.equals(state.connected, connected)
                && state.request == request) return;
        state = new State(address, connected, request);
        changed.run();
    }

    private void run() {
        try {
            while (selector.isOpen()) {
                selector.select(250);
                synchronized (this) {
                    if (!selector.isOpen()) return;
                    for (SelectionKey key : selector.selectedKeys()) {
                        if (!key.isValid()) continue;
                        if (key.isAcceptable()) {
                            try { accept(); }
                            catch (IOException lostNetwork) { unbind(); }
                        }
                        else if (key.isReadable()) {
                            Client client = (Client) key.attachment();
                            try { client.read(); } catch (IOException error) { client.close(); }
                        }
                    }
                    selector.selectedKeys().clear();
                    for (Client client : new ArrayList<>(clients)) {
                        if (!client.key.isValid()) continue;
                        try { client.pump(); } catch (IOException error) { client.close(); }
                    }
                    publish();
                }
            }
        } catch (IOException | ClosedSelectorException failure) {
            // The capture owner checks isClosed and reports a terminal selector failure.
        } finally {
            close();
        }
    }

    private void accept() throws IOException {
        SocketChannel channel = listener.accept();
        if (channel == null) return;
        try {
            channel.configureBlocking(false);
            InetAddress remote = channel.socket().getInetAddress();
            if (!(remote instanceof Inet4Address) || (remote.isLoopbackAddress()
                    ? !channel.socket().getLocalAddress().isLoopbackAddress() : !remote.isSiteLocalAddress())) {
                closeQuietly(channel); return;
            }
            if (clients.size() >= MAX_CLIENTS) {
                channel.write(ascii("ERROR BUSY\n")); closeQuietly(channel); return;
            }
            channel.socket().setSendBufferSize(6 * LatestPcm.FRAME_BYTES);
            channel.socket().setTcpNoDelay(true);
            clients.add(new Client(channel, remote.getHostAddress()));
        } catch (IOException error) { closeQuietly(channel); }
    }

    private static ByteBuffer ascii(String text) {
        return ByteBuffer.wrap(text.getBytes(StandardCharsets.US_ASCII));
    }

    private long now() { return clock.getAsLong(); }

    private final class Client {
        final SocketChannel socket;
        final SelectionKey key;
        final String computer;
        final ByteBuffer input = ByteBuffer.allocate(202);
        final StringBuilder line = new StringBuilder();
        final byte[] pcm = new byte[LatestPcm.FRAME_BYTES];
        ByteBuffer output = ByteBuffer.allocate(0);
        String challenge;
        Request request;
        boolean ending;
        long deadline = now() + 5000, blockedSince;

        Client(SocketChannel socket, String computer) throws IOException {
            this.socket = socket; this.computer = computer;
            key = socket.register(selector, SelectionKey.OP_READ, this);
        }

        void read() throws IOException {
            if (socket.read(input) < 0) { close(); return; }
            input.flip();
            while (input.hasRemaining() && !ending) {
                int value = input.get() & 255;
                if (this == streaming || this == pending) { close(); return; }
                if (value == '\n') {
                    String command = line.toString();
                    line.setLength(0);
                    handle(command.endsWith("\r") ? command.substring(0, command.length() - 1) : command);
                } else if ((value < 32 && value != '\r') || value > 126
                        || line.length() >= (value == '\r' ? 201 : 200)) {
                    error("INVALID");
                } else line.append((char) value);
            }
            input.clear();
        }

        void handle(String command) throws IOException {
            if (now() >= deadline) { error("TIMEOUT"); return; }
            if (challenge == null) {
                if (!command.matches("LAN_AUDIO_PULL_V1 [0-9a-f]{32}")) { error("INVALID"); return; }
                String nonce = TrustedPeer.nonce();
                challenge = command.substring(command.indexOf(' ') + 1) + ":" + nonce;
                reply("CHALLENGE " + nonce);
            } else if (command.equals("PAIR")) {
                if (pending != null || streaming != null) { error("BUSY"); return; }
                request = new Request(computer);
                pending = this;
                deadline = now() + 45000;
                publish();
                reply("WAIT");
            } else if (command.matches("RESUME [0-9a-f]{64}")) {
                if (secret == null || !MessageDigest.isEqual(
                        TrustedPeer.proof(secret, "resume:" + challenge).getBytes(StandardCharsets.US_ASCII),
                        command.substring(7).getBytes(StandardCharsets.US_ASCII))) {
                    error("EXPIRED"); return;
                }
                String proof = TrustedPeer.proof(secret, "ready:" + challenge);
                if (pending != null) pending.error("BUSY");
                if (streaming != null) streaming.close();
                begin("RESUMED " + proof);
            } else error("INVALID");
        }

        void begin(String greeting) {
            frames.discard();
            streaming = this;
            publish();
            reply(greeting + FORMAT);
        }

        void reply(String message) {
            ByteBuffer bytes = ascii(message + "\n");
            output = ByteBuffer.allocate(output.remaining() + bytes.remaining()).put(output).put(bytes);
            output.flip();
        }

        void error(String reason) {
            if (pending == this) pending = null;
            reply("ERROR " + reason);
            ending = true;
        }

        void pump() throws IOException {
            long time = now();
            if (!ending && this != streaming && time >= deadline) error("TIMEOUT");
            if (this == pending && request.allowed != null) {
                if (!request.allowed) error("DENIED");
                else {
                    pending = null;
                    secret = TrustedPeer.nonce() + TrustedPeer.nonce();
                    begin("READY " + secret);
                }
            }
            if (output.hasRemaining()) socket.write(output);
            // Selector wakeups coalesce. Finish a partial frame first, then drain the entire
            // current AudioRecord burst without waiting for the next read or spinning on a full socket.
            for (int sent = 0; this == streaming && !output.hasRemaining() && sent < LatestPcm.MAX_FRAMES; sent++) {
                int count = frames.poll(pcm);
                if (count == 0) break;
                blockedSince = 0;
                output = ByteBuffer.wrap(pcm, 0, count);
                socket.write(output);
            }
            if (output.hasRemaining()) {
                if (blockedSince == 0) blockedSince = time;
                else if (time - blockedSince > 3000) { close(); return; }
                key.interestOps(SelectionKey.OP_WRITE | SelectionKey.OP_READ);
            } else if (ending) close();
            else {
                blockedSince = 0;
                key.interestOps(SelectionKey.OP_READ);
            }
        }

        void close() {
            if (pending == this) pending = null;
            if (streaming == this) { streaming = null; frames.discard(); }
            clients.remove(this);
            closeQuietly(socket);
        }
    }
}
