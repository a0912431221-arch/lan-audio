package local.lanaudio;

import java.io.IOException;

/** The recorder runs continuously. A slow or offline sender cannot queue old samples. */
final class LatestPcm {
    static final int FRAME_BYTES = 960;
    private final byte[] newest = new byte[FRAME_BYTES];
    private int available;

    synchronized void offer(byte[] buffer, int length) throws IOException {
        if (length < 0) throw new IOException("录音读取失败 " + length);
        if (length > FRAME_BYTES || (length & 1) != 0) throw new IOException("设备返回了不完整的音频采样");
        if (length == 0) return;
        System.arraycopy(buffer, 0, newest, 0, length);
        available = length;
        notifyAll();
    }

    synchronized void discard() { available = 0; }

    synchronized int take(byte[] destination) throws InterruptedException {
        while (available == 0) wait();
        int count = available;
        System.arraycopy(newest, 0, destination, 0, count);
        available = 0;
        return count;
    }
}
