package local.lanaudio;

import java.io.IOException;

/** Preserve short AudioRecord bursts, but cap queued audio at four 10 ms frames. */
final class LatestPcm {
    static final int FRAME_BYTES = 960;
    static final int MAX_FRAMES = 4;
    private final byte[][] frames = new byte[MAX_FRAMES][FRAME_BYTES];
    private final int[] lengths = new int[MAX_FRAMES];
    private int first, size;

    synchronized void offer(byte[] buffer, int length) throws IOException {
        if (length < 0) throw new IOException("录音读取失败 " + length);
        if (length > FRAME_BYTES || (length & 1) != 0) throw new IOException("设备返回了不完整的音频采样");
        if (length == 0) return;
        int next = (first + size) % MAX_FRAMES;
        System.arraycopy(buffer, 0, frames[next], 0, length);
        lengths[next] = length;
        if (size == MAX_FRAMES) first = (first + 1) % MAX_FRAMES;
        else size++;
        notifyAll();
    }

    synchronized void discard() { first = size = 0; }

    synchronized int take(byte[] destination) throws InterruptedException {
        while (size == 0) wait();
        return poll(destination);
    }

    synchronized int poll(byte[] destination) {
        if (size == 0) return 0;
        int count = lengths[first];
        System.arraycopy(frames[first], 0, destination, 0, count);
        first = (first + 1) % MAX_FRAMES;
        size--;
        return count;
    }
}
