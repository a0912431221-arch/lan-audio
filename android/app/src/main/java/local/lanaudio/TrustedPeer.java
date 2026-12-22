package local.lanaudio;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Validating the server is required before producing a phone proof or trusting a new token. */
final class TrustedPeer {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final String HEX = "0123456789abcdef";
    final String id;
    final String secret;

    TrustedPeer(String id, String secret) throws IOException {
        checkHex(id, 32);
        checkHex(secret, 64);
        this.id = id;
        this.secret = secret;
    }

    static String nonce() {
        byte[] bytes = new byte[16];
        RANDOM.nextBytes(bytes);
        return hex(bytes);
    }

    Challenge verify(String client, String server, String proof) throws IOException {
        checkHex(client, 32);
        checkHex(server, 32);
        String payload = id + ":" + client + ":" + server;
        verifyProof("server:" + payload, proof);
        return new Challenge(payload);
    }

    void verifyRevocation(String proof) throws IOException {
        checkHex(proof, 64);
        if (!MessageDigest.isEqual(sign("revoked:" + id), decode(proof)))
            throw new IOException("撤销证明无效");
    }

    boolean wasRevoked(int status, String proof) {
        if (status != 401 && status != 403 || proof == null) return false;
        try { verifyRevocation(proof); return true; }
        catch (IOException ignored) { return false; }
    }

    final class Challenge {
        private final String payload;
        private Challenge(String payload) { this.payload = payload; }

        String phoneProof() throws IOException { return hex(sign("phone:" + payload)); }

        String accept(String token, String proof) throws IOException {
            checkHex(token, 48);
            verifyProof("token:" + payload + ":" + token, proof);
            return token;
        }
    }

    private void verifyProof(String message, String proof) throws IOException {
        checkHex(proof, 64);
        if (!MessageDigest.isEqual(sign(message), decode(proof))) throw new IOException("电脑身份验证失败");
    }

    private byte[] sign(String message) throws IOException {
        return sign(secret, message);
    }

    static String proof(String secret, String message) throws IOException {
        return hex(sign(secret, message));
    }

    private static byte[] sign(String secret, String message) throws IOException {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(decode(secret), "HmacSHA256"));
            return mac.doFinal(message.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException error) {
            throw new IOException("无法验证电脑身份", error);
        }
    }

    private static void checkHex(String value, int length) throws IOException {
        if (value == null || value.length() != length || !value.matches("[0-9a-f]+"))
            throw new IOException("电脑返回的凭据无效");
    }

    private static byte[] decode(String hex) {
        byte[] bytes = new byte[hex.length() / 2];
        for (int i = 0; i < bytes.length; i++)
            bytes[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        return bytes;
    }

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) result.append(HEX.charAt((value & 255) >> 4)).append(HEX.charAt(value & 15));
        return result.toString();
    }
}
