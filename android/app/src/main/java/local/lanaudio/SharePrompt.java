package local.lanaudio;

/** Only the outstanding system dialog is restorable. Its result must still come from Android. */
final class SharePrompt {
    static final int AUDIO = 10, NOTIFICATIONS = 11, PROJECTION = 20;
    final boolean internal, projection;
    final int permission;

    private SharePrompt(boolean internal, int permission, boolean projection) {
        this.internal = internal; this.permission = permission; this.projection = projection;
    }

    static SharePrompt restore(boolean waiting, boolean internal, int permission, boolean projection, boolean active) {
        if (!waiting || active) return null;
        if (projection) return internal && permission == 0 ? new SharePrompt(true, 0, true) : null;
        if (permission != AUDIO && permission != NOTIFICATIONS) return null;
        return new SharePrompt(internal, permission, false);
    }
}
