package org.madomirror.app;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Switch;
import android.widget.TextView;
import java.net.Inet4Address;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
    private static final String SERVICE = "_madomirror._tcp.";
    private static final int ASK_PERMISSION = 1, ASK_SCREEN = 2;

    private EditText host, pin;
    private Switch sound;
    private TextView status, searching;
    private Button go;
    private LinearLayout found;
    private View setup;
    private SharedPreferences prefs;
    private NsdManager nsd;
    private NsdManager.DiscoveryListener discovery;
    private WifiManager.MulticastLock multicast;
    private final ArrayDeque<NsdServiceInfo> toResolve = new ArrayDeque<>();
    private boolean resolving;
    private final MirrorService.Listener listener = () -> runOnUiThread(this::render);

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.main);
        host = findViewById(R.id.host);
        pin = findViewById(R.id.pin);
        sound = findViewById(R.id.sound);
        status = findViewById(R.id.status);
        searching = findViewById(R.id.searching);
        go = findViewById(R.id.go);
        found = findViewById(R.id.found);
        setup = findViewById(R.id.setup);
        prefs = getSharedPreferences("last", MODE_PRIVATE);
        host.setText(prefs.getString("host", ""));
        pin.setText(prefs.getString("pin", ""));
        sound.setChecked(prefs.getBoolean("sound", true));
        if (Build.VERSION.SDK_INT < 29) { // other apps' sound can be captured from Android 10 on
            sound.setChecked(false);
            sound.setEnabled(false);
            sound.setText("端末の音も送る（Android 10以降）");
        }
        go.setOnClickListener(v -> { if (MirrorService.running) stopSending(); else begin(); });
        nsd = (NsdManager) getSystemService(Context.NSD_SERVICE);
        fromLink(getIntent());
    }

    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); fromLink(i); }

    /** The page behind the QR code opens the app with the PC's address. Sending still takes a tap here. */
    private void fromLink(Intent i) {
        Uri u = i == null ? null : i.getData();
        if (u == null || !"madomirror".equals(u.getScheme()) || MirrorService.running) return;
        Address a = Address.parse(u.getQueryParameter("host") + ":" + u.getQueryParameter("port"));
        if (a == null) { MirrorService.message = "QRコードのアドレスを読み取れませんでした。"; return; }
        host.setText(a.toString());
        String p = u.getQueryParameter("pin");
        if (p != null && p.matches("\\d{6}")) pin.setText(p);
        MirrorService.message = "送り先を読み取りました。「画面を送る」を押してください。";
    }

    @Override protected void onStart() { super.onStart(); MirrorService.listener = listener; render(); startDiscovery(); }
    @Override protected void onStop() { super.onStop(); MirrorService.listener = null; stopDiscovery(); }

    private void render() {
        boolean on = MirrorService.running;
        setup.setVisibility(on ? View.GONE : View.VISIBLE);
        go.setText(on ? "送るのを止める" : "画面を送る");
        status.setText(MirrorService.message);
        status.setVisibility(MirrorService.message.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void say(String m) { MirrorService.message = m; render(); }

    private void begin() {
        Address a = Address.parse(host.getText().toString());
        if (a == null) { say("パソコンに出ているアドレスを、192.168.1.10:8765 の形で入れてください。"); return; }
        if (!pin.getText().toString().matches("\\d{6}")) { say("パソコンに出ている6桁の番号を入れてください。"); return; }
        prefs.edit().putString("host", a.toString()).putString("pin", pin.getText().toString()).putBoolean("sound", sound.isChecked()).apply();
        ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(pin.getWindowToken(), 0);
        List<String> need = new ArrayList<>();
        if (sound.isChecked() && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.POST_NOTIFICATIONS);
        if (need.isEmpty()) askScreen(); else requestPermissions(need.toArray(new String[0]), ASK_PERMISSION);
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        if (code == ASK_PERMISSION && results.length > 0) askScreen(); // without the permissions it still sends the picture
    }

    private void askScreen() {
        MediaProjectionManager m = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
        startActivityForResult(Build.VERSION.SDK_INT >= 34 ? m.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) : m.createScreenCaptureIntent(), ASK_SCREEN);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (code != ASK_SCREEN) return;
        if (result != RESULT_OK || data == null) { say("画面を送るには、確認画面で「開始」を選んでください。"); return; }
        Address a = Address.parse(prefs.getString("host", ""));
        boolean withSound = prefs.getBoolean("sound", false) && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        startForegroundService(new Intent(this, MirrorService.class).putExtra("host", a.host).putExtra("port", a.port)
                .putExtra("pin", prefs.getString("pin", "")).putExtra("sound", withSound).putExtra("screen", data));
    }

    private void stopSending() { stopService(new Intent(this, MirrorService.class)); }

    // ---- finding PCs on the network ----
    private void startDiscovery() {
        found.removeAllViews();
        searching.setVisibility(View.VISIBLE);
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
        if (wifi != null) { multicast = wifi.createMulticastLock("madomirror"); multicast.acquire(); }
        discovery = new NsdManager.DiscoveryListener() {
            @Override public void onServiceFound(NsdServiceInfo s) { runOnUiThread(() -> { toResolve.add(s); resolveNext(); }); }
            @Override public void onServiceLost(NsdServiceInfo s) {
                runOnUiThread(() -> { View v = found.findViewWithTag(s.getServiceName()); if (v != null) found.removeView(v); });
            }
            @Override public void onDiscoveryStarted(String t) {}
            @Override public void onDiscoveryStopped(String t) {}
            @Override public void onStartDiscoveryFailed(String t, int e) { discovery = null; }
            @Override public void onStopDiscoveryFailed(String t, int e) {}
        };
        nsd.discoverServices(SERVICE, NsdManager.PROTOCOL_DNS_SD, discovery);
    }

    private void stopDiscovery() {
        if (discovery != null) try { nsd.stopServiceDiscovery(discovery); } catch (IllegalArgumentException e) { /* it had not started */ }
        discovery = null;
        toResolve.clear();
        if (multicast != null && multicast.isHeld()) multicast.release();
    }

    /** NsdManager resolves only one service at a time. */
    private void resolveNext() {
        if (resolving || toResolve.isEmpty()) return;
        resolving = true;
        nsd.resolveService(toResolve.poll(), new NsdManager.ResolveListener() {
            @Override public void onResolveFailed(NsdServiceInfo s, int e) { done(null); }
            @Override public void onServiceResolved(NsdServiceInfo s) { done(s); }
            private void done(NsdServiceInfo s) { runOnUiThread(() -> { resolving = false; if (s != null && discovery != null) show(s); resolveNext(); }); }
        });
    }

    private void show(NsdServiceInfo s) {
        if (!(s.getHost() instanceof Inet4Address) || found.findViewWithTag(s.getServiceName()) != null) return;
        byte[] n = s.getAttributes().get("name");
        String address = s.getHost().getHostAddress() + ":" + s.getPort();
        Button b = new Button(this);
        b.setTag(s.getServiceName());
        b.setAllCaps(false);
        b.setBackgroundResource(R.drawable.box);
        b.setText(n == null ? s.getServiceName() : new String(n, StandardCharsets.UTF_8));
        b.setTextSize(17);
        b.setTextColor(getColor(R.color.text));
        b.setOnClickListener(v -> {
            host.setText(address);
            for (int i = 0; i < found.getChildCount(); i++) found.getChildAt(i).setSelected(found.getChildAt(i) == v);
            if (pin.length() < 6) pin.requestFocus();
        });
        float dp = getResources().getDisplayMetrics().density;
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (int) (52 * dp));
        p.topMargin = (int) (8 * dp);
        found.addView(b, p);
        searching.setVisibility(View.GONE);
        if (host.length() == 0 || host.getText().toString().equals(address)) b.performClick();
    }
}
