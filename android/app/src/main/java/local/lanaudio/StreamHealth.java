package local.lanaudio;

/** One upload attempt. A late response cannot revive or terminate a newer upload. */
final class StreamHealth {
    enum Event { NONE, CONFIRMED, RETRY, BUSY, DENIED }
    private final long started;
    private long lastWrite;
    private int misses;
    private boolean confirmed, retired;

    StreamHealth(long now) { started = lastWrite = now; }

    synchronized void wrote(long now) { lastWrite = now; }

    synchronized Event watchdog(long now) {
        return !retired && now - lastWrite >= 8000 ? finish(Event.RETRY) : Event.NONE;
    }

    synchronized Event status(long now, int code, boolean streaming, boolean own) {
        if (retired) return Event.NONE;
        if (code == 409 || (code == 200 && streaming && !own)) return finish(Event.BUSY);
        if (code == 401 || code == 403) return finish(Event.DENIED);
        if (code == 200 && streaming && own) {
            misses = 0;
            if (confirmed) return Event.NONE;
            confirmed = true;
            return Event.CONFIRMED;
        }
        if (++misses >= 3 && (confirmed || now - started >= 5000)) return finish(Event.RETRY);
        return Event.NONE;
    }

    synchronized boolean wasConfirmed() { return confirmed; }
    synchronized void retire() { retired = true; }

    private Event finish(Event event) {
        retired = true;
        return event;
    }

    static long backoff(int consecutiveFailures) {
        return Math.min(5000L, 500L << Math.min(4, consecutiveFailures));
    }
}
