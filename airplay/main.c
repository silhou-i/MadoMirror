/* airplay-helper: a small AirPlay mirroring receiver built on the UxPlay library.
 * It has no user interface. Everything it receives goes to stdout as frames:
 *   u32le length of the rest | u8 type | u64le time in microseconds | payload
 *   type 'J' JSON event, 'V' H.264 Annex B access unit, 'A' PCM s16le 44100 Hz stereo
 * It stops when stdin is closed, so it never outlives the app that started it.
 * License: GPL-3.0 (UxPlay's playfair component is GPL-3.0). */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdatomic.h>
#include <pthread.h>
#include <unistd.h>
#ifdef _WIN32
#include <winsock2.h>
#include <windows.h>
#include <io.h>
#include <fcntl.h>
#endif
#include "raop.h"
#include "dnssd.h"
#include "logger.h"
#include <fdk-aac/aacdecoder_lib.h>

#define FEEDBACK_LIMIT_S 15

static pthread_mutex_t out_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t aac_lock = PTHREAD_MUTEX_INITIALIZER;
static atomic_int stop_requested, reset_requested, connections, missed_feedback;
static HANDLE_AACDECODER aac;
static int aac_ct;
static bool use_pin;

static void put_le(uint8_t *p, uint64_t v, int n) { for (int i = 0; i < n; i++) p[i] = (uint8_t)(v >> (8 * i)); }

static void emit(char type, uint64_t us, const void *data, uint32_t len) {
    uint8_t h[13];
    put_le(h, (uint64_t)len + 9, 4);
    h[4] = (uint8_t)type;
    put_le(h + 5, us, 8);
    pthread_mutex_lock(&out_lock);
    if (fwrite(h, 1, 13, stdout) != 13 || fwrite(data, 1, len, stdout) != len || fflush(stdout)) stop_requested = 1;
    pthread_mutex_unlock(&out_lock);
}

static void event(const char *json) { emit('J', 0, json, (uint32_t)strlen(json)); }

static void json_escape(char *dst, size_t cap, const char *src) {
    size_t n = 0;
    for (; src && *src && n + 7 < cap; src++) {
        unsigned char c = (unsigned char)*src;
        if (c == '"' || c == '\\') { dst[n++] = '\\'; dst[n++] = (char)c; }
        else if (c < 0x20) n += (size_t)snprintf(dst + n, cap - n, "\\u%04x", c);
        else dst[n++] = (char)c;
    }
    dst[n] = 0;
}

/* ---- audio ---- */
static void aac_close(void) { if (aac) aacDecoder_Close(aac); aac = NULL; aac_ct = 0; }

static bool aac_open(int ct) {
    static UCHAR eld[] = {0xF8, 0xE8, 0x50, 0x00}, lc[] = {0x12, 0x10};
    UCHAR *conf = ct == 8 ? eld : lc;
    UINT size = ct == 8 ? sizeof eld : sizeof lc;
    aac_close();
    aac = aacDecoder_Open(TT_MP4_RAW, 1);
    if (!aac) return false;
    if (aacDecoder_ConfigRaw(aac, &conf, &size) != AAC_DEC_OK) { aac_close(); return false; }
    aac_ct = ct;
    return true;
}

static void audio_process(void *cls, raop_ntp_t *ntp, audio_decode_struct *d) {
    if ((d->ct != 8 && d->ct != 4) || d->data_len <= 0) return;
    pthread_mutex_lock(&aac_lock);
    if (aac_ct == d->ct || aac_open(d->ct)) {
        UCHAR *in = d->data;
        UINT size = (UINT)d->data_len, valid = size;
        INT_PCM pcm[2048 * 2];
        if (aacDecoder_Fill(aac, &in, &size, &valid) == AAC_DEC_OK &&
            aacDecoder_DecodeFrame(aac, pcm, sizeof pcm / sizeof *pcm, 0) == AAC_DEC_OK) {
            CStreamInfo *si = aacDecoder_GetStreamInfo(aac);
            if (si && si->numChannels == 2)
                emit('A', d->ntp_time_remote / 1000, pcm, (uint32_t)si->frameSize * 4);
        }
    }
    pthread_mutex_unlock(&aac_lock);
}

/* ---- video ---- */
static void video_process(void *cls, raop_ntp_t *ntp, video_decode_struct *d) {
    /* the library marks an access unit it could not decrypt with a leading 1 */
    if (d->is_h265 || d->data_len < 5 || d->data[0]) return;
    emit('V', d->ntp_time_remote / 1000, d->data, (uint32_t)d->data_len);
}

static int video_set_codec_and_size(void *cls, video_codec_t codec, unsigned short ws, unsigned short hs,
                                    unsigned short x, unsigned short y, unsigned short w, unsigned short h) {
    if (codec != VIDEO_CODEC_H264) return -1;
    event("{\"event\":\"video\"}");
    return 0;
}

/* ---- connection state ---- */
static void nop(void *cls) {}
static void conn_init(void *cls) { connections++; }
static void conn_destroy(void *cls) { if (--connections == 0) event("{\"event\":\"end\"}"); }
static void conn_feedback(void *cls) { missed_feedback = 0; }
static void conn_reset(void *cls, int reason) { reset_requested = 1; }
static void video_reset(void *cls, reset_type_t t) { event("{\"event\":\"end\"}"); }
static double get_volume(void *cls) { return 0.0; }

static void set_volume(void *cls, float v) {
    char b[64];
    double g = v <= -30.0f ? 0.0 : v >= 0.0f ? 1.0 : (30.0 + v) / 30.0;
    snprintf(b, sizeof b, "{\"event\":\"volume\",\"value\":%.3f}", g);
    event(b);
}

static void report_client(void *cls, char *id, char *model, char *name, bool *admit) {
    char n[256], m[128], b[512];
    json_escape(n, sizeof n, name);
    json_escape(m, sizeof m, model);
    snprintf(b, sizeof b, "{\"event\":\"client\",\"name\":\"%s\",\"model\":\"%s\"}", n, m);
    event(b);
    missed_feedback = 0;
    *admit = true;
}

static void display_pin(void *cls, char *pin) {
    char p[32], b[64];
    json_escape(p, sizeof p, pin);
    snprintf(b, sizeof b, "{\"event\":\"pin\",\"pin\":\"%s\"}", p);
    event(b);
}

static const char *passwd(void *cls, int *len) { *len = use_pin ? -2 : 0; return NULL; }
static void register_client(void *cls, const char *id, const char *pk, const char *name) { event("{\"event\":\"pin\",\"pin\":\"\"}"); }
static bool check_register(void *cls, const char *pk) { return false; }

/* HLS ("AirPlay video") is not advertised; these only keep a stray request from calling NULL. */
static void on_play(void *cls, const char *loc, const float pos) {}
static void on_float(void *cls, const float v) {}
static void on_info(void *cls, playback_info_t *i) { memset(i, 0, sizeof *i); }
static float on_remove(void *cls) { return 0; }

static void log_cb(void *cls, int level, const char *msg) { fprintf(stderr, "%s\n", msg); }

static void *stdin_watch(void *arg) {
    char b[64];
    while (read(0, b, sizeof b) > 0) {}
    stop_requested = 1;
    return NULL;
}

int main(int argc, char **argv) {
    const char *name = "Mirror", *keyfile = "", *mac = "02:00:00:00:00:01";
    int width = 1920, height = 1080, fps = 60, verbose = 0;
#ifdef _WIN32
    /* take the arguments as UTF-8: a Japanese computer name does not survive the ANSI argv */
    int wc = 0;
    LPWSTR *wv = CommandLineToArgvW(GetCommandLineW(), &wc);
    char **uv = calloc((size_t)wc + 1, sizeof *uv);
    for (int i = 0; i < wc; i++) {
        int n = WideCharToMultiByte(CP_UTF8, 0, wv[i], -1, NULL, 0, NULL, NULL);
        uv[i] = malloc((size_t)n);
        WideCharToMultiByte(CP_UTF8, 0, wv[i], -1, uv[i], n, NULL, NULL);
    }
    argc = wc; argv = uv;
    _setmode(_fileno(stdout), _O_BINARY);
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa)) return 1;
#endif
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--pin")) use_pin = true;
        else if (!strcmp(argv[i], "--verbose")) verbose = 1;
        else if (i + 1 >= argc) break;
        else if (!strcmp(argv[i], "--name")) name = argv[++i];
        else if (!strcmp(argv[i], "--mac")) mac = argv[++i];
        else if (!strcmp(argv[i], "--key")) keyfile = argv[++i];
        else if (!strcmp(argv[i], "--size")) sscanf(argv[++i], "%dx%d@%d", &width, &height, &fps);
    }
    unsigned hw[6];
    char hwaddr[6];
    if (sscanf(mac, "%x:%x:%x:%x:%x:%x", hw, hw + 1, hw + 2, hw + 3, hw + 4, hw + 5) != 6) return 2;
    for (int i = 0; i < 6; i++) hwaddr[i] = (char)hw[i];

    int err = 0;
    dnssd_t *dnssd = dnssd_init(name, (int)strlen(name), hwaddr, 6, use_pin ? 1 : 0, &err);
    if (!dnssd || err) { fprintf(stderr, "dnssd_init %d\n", err); return 3; }
    static const int on[] = {1, 2, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 25, 27, 28, 30};
    for (int bit = 0; bit < 62; bit++) dnssd_set_airplay_features(dnssd, bit, 0);
    for (size_t i = 0; i < sizeof on / sizeof *on; i++) dnssd_set_airplay_features(dnssd, on[i], 1);

    raop_callbacks_t cb;
    memset(&cb, 0, sizeof cb);
    cb.audio_process = audio_process;   cb.video_process = video_process;
    cb.video_pause = nop;               cb.video_resume = nop;
    cb.video_flush = nop;               cb.audio_flush = nop;
    cb.conn_init = conn_init;           cb.conn_destroy = conn_destroy;
    cb.conn_feedback = conn_feedback;   cb.conn_reset = conn_reset;
    cb.video_reset = video_reset;       cb.video_set_codec_and_size = video_set_codec_and_size;
    cb.audio_set_client_volume = get_volume; cb.audio_set_volume = set_volume;
    cb.report_client_request = report_client; cb.display_pin = display_pin;
    cb.passwd = passwd;                 cb.register_client = register_client;
    cb.check_register = check_register;
    cb.on_video_play = on_play;         cb.on_video_scrub = on_float;
    cb.on_video_rate = on_float;        cb.on_video_stop = nop;
    cb.on_video_acquire_playback_info = on_info; cb.on_video_playlist_remove = on_remove;

    raop_t *raop = raop_init(&cb);
    if (!raop) return 4;
    raop_set_log_callback(raop, log_cb, NULL);
    raop_set_log_level(raop, verbose ? LOGGER_DEBUG : LOGGER_WARNING);
    if (raop_init2(raop, 1, mac, keyfile)) return 4;   /* 1: a new device takes over */
    raop_set_plist(raop, "width", width);
    raop_set_plist(raop, "height", height);
    raop_set_plist(raop, "refreshRate", fps);
    raop_set_plist(raop, "maxFPS", fps);
    if (use_pin) raop_set_plist(raop, "pin", 0);
    unsigned short tcp[2] = {0, 0}, udp[3] = {0, 0, 0}, port = 0;
    raop_set_tcp_ports(raop, tcp);
    raop_set_udp_ports(raop, udp);
    raop_set_dnssd(raop, dnssd);
    if (raop_start_httpd(raop, &port) < 0) return 5;
    raop_set_port(raop, port);
    if ((err = dnssd_register_raop(dnssd, port)) || (err = dnssd_register_airplay(dnssd, port))) {
        fprintf(stderr, "dnssd_register %d\n", err);
        return 6;
    }
    char ready[64];
    snprintf(ready, sizeof ready, "{\"event\":\"ready\",\"port\":%u}", port);
    event(ready);

    pthread_t t;
    pthread_create(&t, NULL, stdin_watch, NULL);
    for (int tick = 0; !stop_requested; tick++) {
        usleep(100000);
        if (tick % 10 == 0 && connections > 0 && ++missed_feedback > FEEDBACK_LIMIT_S) reset_requested = 1;
        if (reset_requested) {
            reset_requested = 0;
            missed_feedback = 0;
            raop_stop_httpd(raop);
            raop_remove_known_connections(raop);
            port = raop_get_port(raop);
            raop_start_httpd(raop, &port);
            raop_set_port(raop, port);
            event("{\"event\":\"end\"}");
        }
    }
    dnssd_unregister_raop(dnssd);
    dnssd_unregister_airplay(dnssd);
    fflush(NULL);
    _exit(0);
}
