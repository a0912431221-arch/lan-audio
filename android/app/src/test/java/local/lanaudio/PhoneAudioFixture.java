package local.lanaudio;

import java.io.*;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;

/** Runs the production transport with a deterministic synthetic source, never a microphone. */
public final class PhoneAudioFixture {
    public static void main(String[] args) throws Exception {
        InetAddress local = InetAddress.getByName(args.length > 0 ? args[0] : "127.0.0.1");
        int requestedPort = args.length > 1 ? Integer.parseInt(args[1]) : 0;
        AtomicBoolean first = new AtomicBoolean(true);
        PhoneAudioServer[] server = new PhoneAudioServer[1];
        try (PhoneAudioServer phone = new PhoneAudioServer(() -> {
            PhoneAudioServer.Request request = server[0].state().request;
            if (request != null) request.decide(first.getAndSet(false));
        })) {
            server[0] = phone;
            int port = phone.listen(local, requestedPort);
            Thread source = new Thread(() -> {
                byte[] pattern = {0x34, 0x12, (byte) 0xcc, (byte) 0xed};
                byte[] pcm = new byte[LatestPcm.FRAME_BYTES];
                for (int i = 0; i < pcm.length; i++) pcm[i] = pattern[i % pattern.length];
                try {
                    while (!Thread.currentThread().isInterrupted()) {
                        phone.offer(pcm, pcm.length);
                        Thread.sleep(10);
                    }
                } catch (InterruptedException done) { Thread.currentThread().interrupt(); }
                catch (IOException failure) { throw new UncheckedIOException(failure); }
            }, "fixture-pcm");
            source.setDaemon(true);
            source.start();
            System.out.println("LISTEN " + port);
            BufferedReader commands = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.US_ASCII));
            for (String line; (line = commands.readLine()) != null && !line.equals("stop");) {
                if (line.equals("drop")) { phone.listen(local, port); System.out.println("LISTEN " + port); }
            }
            source.interrupt();
        }
    }
}
