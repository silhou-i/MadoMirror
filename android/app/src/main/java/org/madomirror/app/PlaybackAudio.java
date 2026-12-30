package org.madomirror.app;

import android.annotation.SuppressLint;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.projection.MediaProjection;
import android.os.Build;
import java.nio.ByteBuffer;
import org.webrtc.audio.JavaAudioDeviceModule;

/** Replaces every microphone buffer with what the device is playing, or with silence. */
final class PlaybackAudio implements JavaAudioDeviceModule.AudioBufferCallback {
    private volatile MediaProjection projection;
    private AudioRecord record;
    private boolean failed, closed;

    void start(MediaProjection p) { projection = p; }

    @Override public synchronized long onBuffer(ByteBuffer out, int format, int channels, int rate, int bytes, long time) {
        if (Build.VERSION.SDK_INT >= 29 && record == null && !failed && !closed && projection != null) open(format, channels, rate, bytes);
        int got = 0;
        out.position(0);
        if (record != null) got = Math.max(0, record.read(out, bytes, AudioRecord.READ_NON_BLOCKING));
        for (int i = got; i < bytes; i++) out.put(i, (byte) 0);
        out.position(0);
        return time;
    }

    @SuppressLint({"MissingPermission", "NewApi"})
    private void open(int format, int channels, int rate, int bytes) {
        try {
            record = new AudioRecord.Builder()
                    .setAudioFormat(new AudioFormat.Builder().setEncoding(format).setSampleRate(rate)
                            .setChannelMask(channels == 2 ? AudioFormat.CHANNEL_IN_STEREO : AudioFormat.CHANNEL_IN_MONO).build())
                    .setBufferSizeInBytes(bytes * 8)
                    .setAudioPlaybackCaptureConfig(new AudioPlaybackCaptureConfiguration.Builder(projection)
                            .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME)
                            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN).build())
                    .build();
            record.startRecording();
        } catch (RuntimeException e) { // the picture is worth sending without sound
            failed = true;
            if (record != null) record.release();
            record = null;
        }
    }

    synchronized void close() {
        closed = true;
        if (record != null) record.release();
        record = null;
    }
}
