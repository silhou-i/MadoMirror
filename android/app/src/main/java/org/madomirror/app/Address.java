package org.madomirror.app;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The address of a PC running MadoMirror. Only addresses on a local network are accepted. */
final class Address {
    static final int DEFAULT_PORT = 8765;
    private static final Pattern FORM = Pattern.compile("(?:https?://)?(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})(?::(\\d{1,5}))?/?");
    final String host;
    final int port;

    private Address(String host, int port) { this.host = host; this.port = port; }

    /** Returns null for anything that is not a local IPv4 address with an optional port. */
    static Address parse(String text) {
        if (text == null) return null;
        Matcher m = FORM.matcher(text.trim());
        if (!m.matches()) return null;
        int[] b = new int[4];
        for (int i = 0; i < 4; i++) if ((b[i] = Integer.parseInt(m.group(i + 1))) > 255) return null;
        int port = m.group(5) == null ? DEFAULT_PORT : Integer.parseInt(m.group(5));
        if (port < 1 || port > 65535) return null;
        boolean local = b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] < 32) || (b[0] == 192 && b[1] == 168) || (b[0] == 169 && b[1] == 254)
                || (b[0] == 100 && b[1] >= 64 && b[1] < 128);
        return local ? new Address(b[0] + "." + b[1] + "." + b[2] + "." + b[3], port) : null;
    }

    @Override public String toString() { return host + ":" + port; }
}
