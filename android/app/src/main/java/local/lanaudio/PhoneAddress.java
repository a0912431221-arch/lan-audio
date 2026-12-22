package local.lanaudio;

import java.net.*;
import java.util.*;

/** The desktop accepts private IPv4 literals only. A VPN's address must never be offered as Wi-Fi. */
final class PhoneAddress {
    private enum Kind {
        WIFI("Wi-Fi"), HOTSPOT("手机热点"), USB("USB 共享"), WLAN("Wi-Fi / 手机热点");
        final String label;
        Kind(String label) { this.label = label; }
    }

    final InetAddress ip;
    final String label, interfaceName;
    private final Kind kind;
    private final long networkId;

    private PhoneAddress(InetAddress ip, Kind kind, String interfaceName, long networkId) {
        this.ip = ip; this.kind = kind; this.label = kind.label;
        this.interfaceName = interfaceName; this.networkId = networkId;
    }

    @Override public boolean equals(Object value) {
        if (!(value instanceof PhoneAddress)) return false;
        PhoneAddress other = (PhoneAddress) value;
        return ip.equals(other.ip) && interfaceName.equals(other.interfaceName)
                && kind == other.kind && networkId == other.networkId;
    }
    @Override public int hashCode() { return Objects.hash(ip, interfaceName, kind, networkId); }

    static PhoneAddress wifi(InetAddress ip, long networkId, String name) {
        return isPrivate(ip) ? new PhoneAddress(ip, Kind.WIFI, name == null ? "wifi-" + networkId : name, networkId) : null;
    }

    private static boolean isPrivate(InetAddress ip) {
        return ip instanceof Inet4Address && ip.isSiteLocalAddress();
    }

    // Some Android versions expose tethering only via the physical interface.
    static PhoneAddress fromInterface(String name, InetAddress ip) {
        if (!isPrivate(ip) || name == null) return null;
        if (name.matches("(ap|softap|swlan|wlan_ap)\\d*")) return new PhoneAddress(ip, Kind.HOTSPOT, name, 0);
        if (name.matches("(rndis|usb|ncm)\\d*")) return new PhoneAddress(ip, Kind.USB, name, 0);
        if (name.matches("wlan\\d+")) return new PhoneAddress(ip, Kind.WLAN, name, 0);
        return null;
    }

    static List<PhoneAddress> choices(List<PhoneAddress> discovered) {
        List<PhoneAddress> ordered = new ArrayList<>(discovered);
        ordered.sort(Comparator.comparing(value -> value.kind));
        Set<InetAddress> ips = new HashSet<>();
        Set<String> interfaces = new HashSet<>();
        ordered.removeIf(value -> !ips.add(value.ip) || !interfaces.add(value.interfaceName));
        return Collections.unmodifiableList(ordered);
    }

    static PhoneAddress selected(List<PhoneAddress> choices, String preferred) {
        for (PhoneAddress candidate : choices) if (candidate.interfaceName.equals(preferred)) return candidate;
        return choices.isEmpty() ? null : choices.get(0);
    }

    static List<PhoneAddress> tethered(Set<String> excluded) throws SocketException {
        Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
        List<PhoneAddress> candidates = new ArrayList<>();
        while (interfaces != null && interfaces.hasMoreElements()) {
            NetworkInterface network = interfaces.nextElement();
            try {
                if (excluded.contains(network.getName()) || !network.isUp() || network.isLoopback()) continue;
            } catch (SocketException disappeared) { continue; }
            for (InetAddress ip : Collections.list(network.getInetAddresses())) {
                PhoneAddress address = fromInterface(network.getName(), ip);
                if (address != null) candidates.add(address);
            }
        }
        return candidates;
    }
}
