#!/usr/bin/env python3
"""Pretends to be an iPhone mirroring its screen, to test airplay-helper without one.

fake_iphone.py HOST PORT VIDEO.h264 AUDIO.eld PLAYFAIR.so [seconds]
It covers pair-setup, pair-verify, FairPlay setup, SETUP, encrypted H.264 and AAC-ELD, timing and
TEARDOWN as UxPlay understands them. It cannot show that a real iPhone behaves the same way.
"""
import ctypes, hashlib, os, plistlib, re, socket, struct, sys, threading, time
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

host, port, h264, eld, so = sys.argv[1], int(sys.argv[2]), *sys.argv[3:6]
seconds = float(sys.argv[6]) if len(sys.argv) > 6 else 5
FPS, EPOCH = 30, 2208988800
sha = lambda *b: hashlib.sha512(b''.join(b)).digest()
raw = lambda k: k.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
boot = time.monotonic() - 1000
now = lambda: time.monotonic() - boot
q32 = lambda t: int(t * 2**32)

s = socket.create_connection((host, port)); cseq = 0; buf = b''
def rtsp(method, url, body=b'', ctype='application/x-apple-binary-plist'):
    global cseq, buf
    cseq += 1
    s.sendall((f'{method} {url} RTSP/1.0\r\nCSeq: {cseq}\r\nUser-Agent: AirPlay/745.83\r\n' + (f'Content-Type: {ctype}\r\n' if body else '') + f'Content-Length: {len(body)}\r\n\r\n').encode() + body)
    while b'\r\n\r\n' not in buf:
        d = s.recv(65536)
        if not d: raise SystemExit(f'{method} {url}: connection closed')
        buf += d
    head, buf = buf.split(b'\r\n\r\n', 1)
    n = int((re.search(rb'content-length: *(\d+)', head, re.I) or [0, 0])[1])
    while len(buf) < n: buf += s.recv(65536)
    out, buf = buf[:n], buf[n:]
    status = head.split(b'\r\n')[0].decode()
    print(method, url, '->', status, len(out)); assert ' 200 ' in status, status
    return out

info = plistlib.loads(rtsp('GET', '/info'))
print('name:', info['name'], 'display:', info['displays'][0]['widthPixels'], info['displays'][0]['heightPixels'])
ed = Ed25519PrivateKey.generate(); xk = X25519PrivateKey.generate()
rtsp('POST', '/pair-setup', raw(ed.public_key()), 'application/octet-stream')
r = rtsp('POST', '/pair-verify', b'\1\0\0\0' + raw(xk.public_key()) + raw(ed.public_key()), 'application/octet-stream')
secret = xk.exchange(X25519PublicKey.from_public_bytes(r[:32]))
c = Cipher(algorithms.AES(sha(b'Pair-Verify-AES-Key', secret)[:16]), modes.CTR(sha(b'Pair-Verify-AES-IV', secret)[:16])).encryptor()
c.update(bytes(64))
rtsp('POST', '/pair-verify', b'\0\0\0\0' + c.update(ed.sign(raw(xk.public_key()) + r[:32])), 'application/octet-stream')
rtsp('POST', '/fp-setup', bytes.fromhex('46504c590301010000000004020003bb'), 'application/octet-stream')
m3 = bytes.fromhex('46504c5903010300000000980001') + os.urandom(150)
rtsp('POST', '/fp-setup', m3, 'application/octet-stream')

ekey, eiv, key = os.urandom(72), os.urandom(16), ctypes.create_string_buffer(16)
ctypes.CDLL(so).playfair_decrypt(ctypes.create_string_buffer(m3, 164), ctypes.create_string_buffer(ekey, 72), key)
aes = sha(key.raw, secret)[:16]

ts = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); ts.bind(('', 0))
def timing():
    while True:
        d, a = ts.recvfrom(128)
        t = struct.pack('>Q', q32(now() + EPOCH))
        ts.sendto(b'\x80\xd3\0\7\0\0\0\0' + d[24:32] + t + struct.pack('>Q', q32(now() + EPOCH)), a)
threading.Thread(target=timing, daemon=True).start()

url = f'rtsp://{host}/1234'
rtsp('SETUP', url, plistlib.dumps({'deviceID': 'AA:BB:CC:DD:EE:FF', 'model': 'iPhone15,2', 'name': os.environ.get('PHONE_NAME', 'テストの iPhone'), 'ekey': ekey, 'eiv': eiv,
    'timingProtocol': 'NTP', 'timingPort': ts.getsockname()[1]}, fmt=plistlib.FMT_BINARY))
sid = 1234567890123
v = plistlib.loads(rtsp('SETUP', url, plistlib.dumps({'streams': [{'type': 110, 'streamConnectionID': sid}]}, fmt=plistlib.FMT_BINARY)))
ctl = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); ctl.bind(('', 0))
a = plistlib.loads(rtsp('SETUP', url, plistlib.dumps({'streams': [{'type': 96, 'ct': 8, 'spf': 480, 'audioFormat': 0x1000000, 'usingScreen': True,
    'controlPort': ctl.getsockname()[1]}]}, fmt=plistlib.FMT_BINARY)))
rtsp('RECORD', url)
rtsp('SET_PARAMETER', url, b'volume: -10.0\r\n', 'text/parameters')

nals = [n for n in re.split(rb'\x00\x00\x00?\x01', open(h264, 'rb').read()) if n]
sps = next(n for n in nals if n[0] & 31 == 7); pps = next(n for n in nals if n[0] & 31 == 8)
frames = [n for n in nals if n[0] & 31 in (1, 5)]
data = open(eld, 'rb').read(); aus = []; i = 0
while i < len(data): n = data[i] | data[i+1] << 8; aus.append(data[i+2:i+2+n]); i += 2 + n
ctr = Cipher(algorithms.AES(sha(f'AirPlayStreamKey{sid}'.encode(), aes)[:16]), modes.CTR(sha(f'AirPlayStreamIV{sid}'.encode(), aes)[:16])).encryptor()
vs = socket.create_connection((host, v['streams'][0]['dataPort'])); vs.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
W, H = 720, 1280
def packet(kind, opt, t, payload):
    h = bytearray(128); struct.pack_into('<I', h, 0, len(payload)); h[4:8] = bytes(kind + opt); struct.pack_into('<Q', h, 8, q32(t))
    for off, val in ((16, W), (20, H), (40, W), (44, H), (56, W), (60, H)): struct.pack_into('<f', h, off, val)
    vs.sendall(bytes(h) + payload)
def audio(t0):
    u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    for k, au in enumerate(aus):
        t = t0 + k * 480 / 44100
        if t > t0 + seconds: break
        time.sleep(max(0, t - now()))
        n = len(au) // 16 * 16
        e = Cipher(algorithms.AES(aes), modes.CBC(eiv)).encryptor().update(au[:n]) + au[n:]
        if k % 90 == 0: ctl.sendto(struct.pack('>BBHIQI', 0x90 if not k else 0x80, 0xd4, 4, k * 480, q32(t + EPOCH), k * 480 + 7497), (host, a['streams'][0]['controlPort']))
        u.sendto(struct.pack('>BBHII', 0x80, 0x60, k & 0xffff, k * 480, 0) + e, (host, a['streams'][0]['dataPort']))
t0 = now(); th = threading.Thread(target=audio, args=(t0,)); th.start()
k = 0
while now() < t0 + seconds:
    f = frames[k % len(frames)]; t = t0 + k / FPS
    time.sleep(max(0, t - now()))
    if f[0] & 31 == 5:
        packet([1, 0], [0x16, 1], t, bytes([1, sps[1], sps[2], sps[3], 0xff, 0xe1]) + struct.pack('>H', len(sps)) + sps + b'\1' + struct.pack('>H', len(pps)) + pps)
    packet([0, 0x10 if f[0] & 31 == 5 else 0], [0, 0], t, ctr.update(struct.pack('>I', len(f)) + f))
    if k % (2 * FPS) == 0: rtsp('POST', '/feedback')
    k += 1
th.join()
rtsp('TEARDOWN', url, plistlib.dumps({}, fmt=plistlib.FMT_BINARY))
print('sent', k, 'frames')
