package org.madomirror.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.media.projection.MediaProjection;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.Display;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.java_websocket.client.WebSocketClient;
import org.java_websocket.handshake.ServerHandshake;
import org.json.JSONException;
import org.json.JSONObject;
import org.webrtc.AudioTrack;
import org.webrtc.DataChannel;
import org.webrtc.DefaultVideoDecoderFactory;
import org.webrtc.DefaultVideoEncoderFactory;
import org.webrtc.EglBase;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.MediaStreamTrack;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RtpCapabilities;
import org.webrtc.RtpParameters;
import org.webrtc.RtpSender;
import org.webrtc.RtpTransceiver;
import org.webrtc.ScreenCapturerAndroid;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;
import org.webrtc.audio.JavaAudioDeviceModule;

/** Captures the screen and sends it to every viewer the PC's hub names. All WebRTC work runs on one thread. */
public class MirrorService extends Service {
    interface Listener { void changed(); }
    static volatile Listener listener;
    static volatile boolean running;
    static volatile String message = "";

    private static final String STOP = "org.madomirror.app.STOP";
    private static final int FPS = 60, MAX_BPS = 10_000_000, START_BPS = 4_000_000, MIN_BPS = 300_000;

    private HandlerThread thread;
    private Handler work;
    private PowerManager.WakeLock wake;
    private WifiManager.WifiLock wifi;
    private EglBase egl;
    private JavaAudioDeviceModule adm;
    private PlaybackAudio playback;
    private PeerConnectionFactory factory;
    private SurfaceTextureHelper texture;
    private ScreenCapturerAndroid capturer;
    private VideoSource videoSource;
    private VideoTrack videoTrack;
    private AudioTrack audioTrack;
    private int[] size;
    private final Map<String, Peer> peers = new HashMap<>();
    private Socket socket;
    private URI uri;
    private String pin;
    private long retryMs = 500;
    private boolean closed;

    private static final class Peer { PeerConnection pc; boolean answered; final List<IceCandidate> early = new ArrayList<>(); }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        if (i == null || STOP.equals(i.getAction())) { stopSelf(); return START_NOT_STICKY; }
        boolean sound = i.getBooleanExtra("sound", false);
        foreground(sound);
        if (thread != null) return START_NOT_STICKY;
        running = true;
        say("パソコンにつないでいます…");
        pin = i.getStringExtra("pin");
        uri = URI.create("ws://" + i.getStringExtra("host") + ":" + i.getIntExtra("port", Address.DEFAULT_PORT) + "/ws");
        Intent screen = Build.VERSION.SDK_INT >= 33 ? i.getParcelableExtra("screen", Intent.class) : i.getParcelableExtra("screen");
        wake = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "madomirror:send");
        wake.acquire();
        wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE)).createWifiLock(
                Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF, "madomirror");
        wifi.acquire();
        thread = new HandlerThread("mirror");
        thread.start();
        work = new Handler(thread.getLooper());
        work.post(() -> {
            try { capture(screen, sound); connect(); }
            catch (RuntimeException e) { fail("画面の取り込みを始められませんでした。もう一度お試しください。（" + e.getMessage() + "）"); }
        });
        return START_NOT_STICKY;
    }

    private void foreground(boolean sound) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("send", "画面の送信", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, MirrorService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(this, "send").setSmallIcon(R.drawable.ic_note).setContentTitle("画面を送っています").setContentIntent(open)
                .setOngoing(true).addAction(new Notification.Action.Builder(null, "止める", stop).build()).build();
        if (Build.VERSION.SDK_INT >= 30) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION | (sound ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : 0));
        else if (Build.VERSION.SDK_INT == 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        else startForeground(1, n);
    }

    // ---- capture ----
    private void capture(Intent screen, boolean sound) {
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(getApplicationContext()).createInitializationOptions());
        egl = EglBase.create();
        PeerConnectionFactory.Builder b = PeerConnectionFactory.builder()
                .setVideoEncoderFactory(new DefaultVideoEncoderFactory(egl.getEglBaseContext(), true, true))
                .setVideoDecoderFactory(new DefaultVideoDecoderFactory(egl.getEglBaseContext()));
        playback = new PlaybackAudio();
        adm = JavaAudioDeviceModule.builder(getApplicationContext()).setUseHardwareAcousticEchoCanceler(false).setUseHardwareNoiseSuppressor(false)
                .setUseStereoInput(true).setAudioBufferCallback(playback).createAudioDeviceModule();
        factory = b.setAudioDeviceModule(adm).createPeerConnectionFactory();

        size = screenSize();
        texture = SurfaceTextureHelper.create("screen", egl.getEglBaseContext());
        videoSource = factory.createVideoSource(true, false);
        capturer = new ScreenCapturerAndroid(screen, new MediaProjection.Callback() {
            @Override public void onStop() { stopSelf(); } // stopped from the system's own button
        });
        capturer.initialize(texture, getApplicationContext(), videoSource.getCapturerObserver());
        capturer.startCapture(size[0], size[1], FPS);
        videoTrack = factory.createVideoTrack("screen", videoSource);
        if (sound && Build.VERSION.SDK_INT >= 29) {
            playback.start(capturer.getMediaProjection());
            MediaConstraints c = new MediaConstraints();
            for (String k : new String[] {"googEchoCancellation", "googAutoGainControl", "googNoiseSuppression", "googHighpassFilter"}) c.mandatory.add(new MediaConstraints.KeyValuePair(k, "false"));
            audioTrack = factory.createAudioTrack("sound", factory.createAudioSource(c));
        }
        refresh();
    }

    /** A still screen produces no frames, so repeat the last one: a new viewer then sees a picture at once. */
    private void refresh() {
        if (closed) return;
        if (!peers.isEmpty()) texture.forceFrame();
        work.postDelayed(this::refresh, 500);
    }

    private int[] screenSize() {
        Point p = new Point();
        getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY).getRealSize(p);
        return ScreenSize.fit(p.x, p.y);
    }

    @Override public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        if (work != null) work.post(() -> {
            if (closed || capturer == null) return;
            int[] now = screenSize();
            if (now[0] == size[0] && now[1] == size[1]) return;
            size = now;
            capturer.changeCaptureFormat(now[0], now[1], FPS);
        });
    }

    // ---- the PC's hub ----
    private final class Socket extends WebSocketClient {
        boolean welcomed;
        Socket(URI u) { super(u); setTcpNoDelay(true); setConnectionLostTimeout(10); }
        private void run(Runnable r) { work.post(() -> { if (!closed && socket == this) r.run(); }); }
        @Override public void onOpen(ServerHandshake h) { run(() -> tell("type", "hello", "pin", pin, "name", deviceName(), "kind", "android")); }
        @Override public void onMessage(String s) { run(() -> { try { receive(new JSONObject(s)); } catch (JSONException e) { /* not for us */ } }); }
        @Override public void onError(Exception e) {}
        @Override public void onClose(int code, String why, boolean remote) {
            run(() -> {
                if (code == 4001) { fail("パソコンの番号が新しくなりました。新しい番号を入れてください。"); return; }
                say(welcomed ? "接続が切れました。つなぎ直しています…" : "パソコンが見つかりません。同じWi-Fiにいるか、パソコンでMadoMirrorが開いているか確かめてください。つなぎ直しています…");
                work.postDelayed(() -> { if (!closed) connect(); }, retryMs);
                retryMs = Math.min(retryMs * 2, 5000);
            });
        }
    }

    private void connect() { socket = new Socket(uri); socket.connect(); }

    private void tell(Object... kv) {
        try {
            JSONObject o = new JSONObject();
            for (int i = 0; i < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]);
            if (socket.isOpen()) socket.send(o.toString());
        } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    private void receive(JSONObject m) throws JSONException {
        switch (m.optString("type")) {
            case "welcome":
                socket.welcomed = true;
                retryMs = 500;
                for (String v : new ArrayList<>(peers.keySet())) drop(v);
                tell("type", "publish", "name", deviceName(), "kind", "android");
                say(m.optString("hub") + " に画面を送っています。このまま別のアプリを開けます。");
                break;
            case "denied":
                fail("blocked".equals(m.optString("reason")) ? "番号を続けて間違えたので、1分待ってからもう一度お試しください。" : "番号が違います。パソコンに出ている番号を確かめてください。");
                break;
            case "join": join(m.getString("viewer")); break;
            case "leave": drop(m.getString("viewer")); break;
            case "signal": signal(m.getString("from"), m.getJSONObject("data")); break;
            default:
        }
    }

    // ---- one connection per viewer ----
    private void join(String viewer) {
        drop(viewer);
        PeerConnection.RTCConfiguration c = new PeerConnection.RTCConfiguration(Collections.emptyList());
        c.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
        c.bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE;
        Peer peer = new Peer();
        peer.pc = factory.createPeerConnection(c, new Events() {
            @Override public void onIceCandidate(IceCandidate i) {
                work.post(() -> {
                    if (closed || peers.get(viewer) != peer) return;
                    try {
                        JSONObject x = new JSONObject().put("candidate", i.sdp).put("sdpMid", i.sdpMid).put("sdpMLineIndex", i.sdpMLineIndex);
                        tell("type", "signal", "to", viewer, "data", new JSONObject().put("candidate", x));
                    } catch (JSONException e) { throw new IllegalStateException(e); }
                });
            }
            @Override public void onConnectionChange(PeerConnection.PeerConnectionState s) {
                if (s == PeerConnection.PeerConnectionState.FAILED) work.post(() -> { if (peers.get(viewer) == peer) drop(viewer); });
            }
        });
        if (peer.pc == null) return;
        peers.put(viewer, peer);
        peer.pc.setBitrate(MIN_BPS, START_BPS, MAX_BPS);
        List<String> stream = Collections.singletonList("mado");
        RtpTransceiver v = peer.pc.addTransceiver(videoTrack, new RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, stream));
        preferH264(v);
        RtpParameters p = v.getSender().getParameters();
        p.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE;
        for (RtpParameters.Encoding e : p.encodings) { e.maxBitrateBps = MAX_BPS; e.maxFramerate = FPS; }
        v.getSender().setParameters(p);
        if (audioTrack != null) peer.pc.addTransceiver(audioTrack, new RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, stream));
        peer.pc.createOffer(new Sdp() {
            @Override public void onCreateSuccess(SessionDescription d) {
                work.post(() -> {
                    if (closed || peers.get(viewer) != peer) return;
                    peer.pc.setLocalDescription(new Sdp(), d);
                    try { tell("type", "signal", "to", viewer, "data", new JSONObject().put("sdp", new JSONObject().put("type", "offer").put("sdp", d.description))); }
                    catch (JSONException e) { throw new IllegalStateException(e); }
                });
            }
        }, new MediaConstraints());
    }

    private void preferH264(RtpTransceiver t) {
        List<RtpCapabilities.CodecCapability> first = new ArrayList<>(), rest = new ArrayList<>();
        for (RtpCapabilities.CodecCapability c : factory.getRtpSenderCapabilities(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO).codecs) ("H264".equalsIgnoreCase(c.name) ? first : rest).add(c);
        first.addAll(rest);
        t.setCodecPreferences(first);
    }

    private void signal(String from, JSONObject d) throws JSONException {
        Peer peer = peers.get(from);
        if (peer == null) return;
        if (d.has("limit")) { limit(peer, d.getJSONObject("limit")); return; }
        if (d.has("sdp")) {
            peer.pc.setRemoteDescription(new Sdp() {
                @Override public void onSetSuccess() {
                    work.post(() -> {
                        if (closed || peers.get(from) != peer) return;
                        peer.answered = true;
                        for (IceCandidate c : peer.early) peer.pc.addIceCandidate(c);
                        peer.early.clear();
                    });
                }
            }, new SessionDescription(SessionDescription.Type.ANSWER, d.getJSONObject("sdp").getString("sdp")));
        } else if (d.has("candidate")) {
            JSONObject x = d.getJSONObject("candidate");
            IceCandidate c = new IceCandidate(x.optString("sdpMid"), x.optInt("sdpMLineIndex"), x.getString("candidate"));
            if (peer.answered) peer.pc.addIceCandidate(c); else peer.early.add(c);
        }
    }

    // the PC shows several devices at once and asks for less, or for everything again
    private void limit(Peer peer, JSONObject l) {
        int fps = Math.max(10, Math.min(FPS, l.optInt("fps", FPS)));
        int bps = Math.max(1_000_000, Math.min(MAX_BPS, l.optInt("kbps", MAX_BPS / 1000) * 1000));
        for (RtpSender s : peer.pc.getSenders()) {
            if (s.track() == null || !"video".equals(s.track().kind())) continue;
            RtpParameters p = s.getParameters();
            for (RtpParameters.Encoding e : p.encodings) { e.maxBitrateBps = bps; e.maxFramerate = fps; }
            s.setParameters(p);
        }
    }

    private void drop(String viewer) { Peer p = peers.remove(viewer); if (p != null) p.pc.dispose(); }

    // ---- state and shutdown ----
    private String deviceName() {
        String n = Settings.Global.getString(getContentResolver(), Settings.Global.DEVICE_NAME);
        return n == null || n.isEmpty() ? Build.MODEL : n;
    }
    private static void say(String m) { message = m; Listener l = listener; if (l != null) l.changed(); }
    private String lastWords = "";
    private void fail(String m) { lastWords = m; stopSelf(); }

    @Override public void onDestroy() {
        super.onDestroy();
        if (wake != null && wake.isHeld()) wake.release();
        if (wifi != null && wifi.isHeld()) wifi.release();
        if (work != null) work.post(() -> {
            closed = true;
            if (socket != null) socket.close();
            for (String v : new ArrayList<>(peers.keySet())) drop(v);
            if (capturer != null) { capturer.stopCapture(); capturer.dispose(); }
            if (playback != null) playback.close();
            if (videoTrack != null) videoTrack.dispose();
            if (audioTrack != null) audioTrack.dispose();
            if (videoSource != null) videoSource.dispose();
            if (texture != null) texture.dispose();
            if (factory != null) factory.dispose();
            if (adm != null) adm.release();
            if (egl != null) egl.release();
            thread.quitSafely();
        });
        running = false;
        say(lastWords);
    }

    private static class Sdp implements SdpObserver {
        @Override public void onCreateSuccess(SessionDescription d) {}
        @Override public void onSetSuccess() {}
        @Override public void onCreateFailure(String e) {}
        @Override public void onSetFailure(String e) {}
    }
    private abstract static class Events implements PeerConnection.Observer {
        @Override public void onSignalingChange(PeerConnection.SignalingState s) {}
        @Override public void onIceConnectionChange(PeerConnection.IceConnectionState s) {}
        @Override public void onIceConnectionReceivingChange(boolean b) {}
        @Override public void onIceGatheringChange(PeerConnection.IceGatheringState s) {}
        @Override public void onIceCandidatesRemoved(IceCandidate[] c) {}
        @Override public void onAddStream(MediaStream s) {}
        @Override public void onRemoveStream(MediaStream s) {}
        @Override public void onDataChannel(DataChannel d) {}
        @Override public void onRenegotiationNeeded() {}
    }
}
