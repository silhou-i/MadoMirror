package org.madomirror.app;

import static org.junit.Assert.*;
import org.junit.Test;

public class LogicTest {
    @Test public void localAddressesOnly() {
        assertEquals("192.168.1.10:8765", Address.parse(" 192.168.1.10 ").toString());
        assertEquals("10.0.0.2:9000", Address.parse("http://10.0.0.2:9000/").toString());
        for (String bad : new String[] {null, "", "null:null", "8.8.8.8", "example.com", "192.168.1.300", "192.168.1.1:99999", "192.168.1.1:80@evil.example"}) assertNull(bad, Address.parse(bad));
    }
    @Test public void sizeKeepsShapeAndIsEven() {
        assertArrayEquals(new int[] {886, 1920}, ScreenSize.fit(1080, 2340));
        assertArrayEquals(new int[] {1920, 886}, ScreenSize.fit(2340, 1080));
        assertArrayEquals(new int[] {720, 1280}, ScreenSize.fit(720, 1280));
    }
}
