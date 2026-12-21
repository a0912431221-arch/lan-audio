package local.lanaudio;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.IOException;

/** Keep the previous address preference, but only persist credentials returned by an approved pairing. */
final class SavedComputer {
    private final SharedPreferences prefs;

    SavedComputer(Context context) {
        prefs = context.getSharedPreferences("MainActivity", Context.MODE_PRIVATE);
    }

    String address() { return prefs.getString("address", ""); }

    TrustedPeer peer() {
        try { return new TrustedPeer(prefs.getString("deviceId", null), prefs.getString("deviceSecret", null)); }
        catch (IOException absent) { return null; }
    }

    void paired(String address, TrustedPeer peer) {
        prefs.edit().putString("address", address)
                .putString("deviceId", peer == null ? null : peer.id)
                .putString("deviceSecret", peer == null ? null : peer.secret).apply();
    }

    void verifiedAddress(String address, TrustedPeer peer) {
        if (peer != null && peer.id.equals(prefs.getString("deviceId", null)))
            prefs.edit().putString("address", address).apply();
    }

    void forget() {
        prefs.edit().remove("address").remove("deviceId").remove("deviceSecret").apply();
    }
}
