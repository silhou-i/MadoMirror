package org.madomirror.app;

/** The size to send: the screen's own shape, at most 1920 on the long side, with even numbers for the encoder. */
final class ScreenSize {
    static final int LONG_SIDE = 1920;

    static int[] fit(int w, int h) {
        double k = Math.min(1.0, (double) LONG_SIDE / Math.max(w, h));
        return new int[] {Math.max(2, (int) Math.round(w * k) & ~1), Math.max(2, (int) Math.round(h * k) & ~1)};
    }

    private ScreenSize() {}
}
