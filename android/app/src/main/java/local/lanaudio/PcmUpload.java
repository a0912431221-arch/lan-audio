package local.lanaudio;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;

/** One chunked POST on a Wi-Fi-bound socket. Closing it interrupts a blocked write or response read. */
final class PcmUpload {
    private static final byte[] CRLF = {13, 10};
    private static final byte[] FRAME_SIZE = chunkSize(LatestPcm.FRAME_BYTES);
    private final Socket socket;
    private final OutputStream output;

    PcmUpload(Socket socket, String endpoint, String token, String streamId) throws IOException {
        URI uri = URI.create(endpoint);
        if (!token.matches("[a-f0-9]{48}") || !streamId.matches("[-A-Za-z0-9_]{1,64}"))
            throw new IOException("无效的音频连接");
        this.socket = socket;
        socket.setTcpNoDelay(true);
        socket.setSendBufferSize(8192);
        socket.connect(new InetSocketAddress(uri.getHost(), uri.getPort()), 3000);
        output = new BufferedOutputStream(socket.getOutputStream(), 2048);
        String headers = "POST /api/audio HTTP/1.1\r\nHost: " + uri.getAuthority()
                + "\r\nAuthorization: Bearer " + token + "\r\nX-Stream-Id: " + streamId
                + "\r\nContent-Type: application/octet-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
        output.write(headers.getBytes(StandardCharsets.US_ASCII));
        output.flush();
    }

    private static byte[] chunkSize(int bytes) {
        return (Integer.toHexString(bytes) + "\r\n").getBytes(StandardCharsets.US_ASCII);
    }

    void write(byte[] data, int count) throws IOException {
        output.write(count == LatestPcm.FRAME_BYTES ? FRAME_SIZE : chunkSize(count));
        output.write(data, 0, count);
        output.write(CRLF);
        output.flush();
    }

    /** The relay sends a response before the end of a live upload only if it rejected the request. */
    int response() {
        try {
            InputStream input = socket.getInputStream();
            byte[] start = new byte[12];
            for (int offset = 0; offset < start.length;) {
                int count = input.read(start, offset, start.length - offset);
                if (count < 0) return 0;
                offset += count;
            }
            String status = new String(start, StandardCharsets.US_ASCII);
            if (status.matches("HTTP/1[.][01] [1-5][0-9]{2}")) return Integer.parseInt(status.substring(9));
        } catch (IOException ignored) { }
        return 0;
    }
}
