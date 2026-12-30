/* Writes n AAC-ELD frames (480 samples, 44.1 kHz stereo, a 440 Hz tone) as u16le length + data. */
#include <fdk-aac/aacenc_lib.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
int main(int c, char **v) {
    HANDLE_AACENCODER e;
    aacEncOpen(&e, 0, 2);
    aacEncoder_SetParam(e, AACENC_AOT, 39);
    aacEncoder_SetParam(e, AACENC_GRANULE_LENGTH, 480);
    aacEncoder_SetParam(e, AACENC_SAMPLERATE, 44100);
    aacEncoder_SetParam(e, AACENC_CHANNELMODE, MODE_2);
    aacEncoder_SetParam(e, AACENC_BITRATE, 128000);
    aacEncoder_SetParam(e, AACENC_TRANSMUX, TT_MP4_RAW);
    if (aacEncEncode(e, 0, 0, 0, 0)) return 1;
    long t = 0;
    for (int i = 0; i < atoi(v[1]); i++) {
        INT_PCM pcm[960]; unsigned char out[4096];
        for (int s = 0; s < 480; s++, t++) pcm[2*s] = pcm[2*s+1] = (short)(9000 * sin(2 * 3.14159265358979 * 440 * t / 44100));
        void *ip = pcm, *op = out; INT is = sizeof pcm, ie = 2, os = sizeof out, oe = 1, ii = IN_AUDIO_DATA, oi = OUT_BITSTREAM_DATA;
        AACENC_BufDesc in = {1, &ip, &ii, &is, &ie}, ob = {1, &op, &oi, &os, &oe};
        AACENC_InArgs ia = {960, 0}; AACENC_OutArgs oa;
        if (aacEncEncode(e, &in, &ob, &ia, &oa)) return 1;
        if (oa.numOutBytes) { putchar(oa.numOutBytes & 255); putchar(oa.numOutBytes >> 8); fwrite(out, 1, oa.numOutBytes, stdout); }
    }
    return 0;
}
