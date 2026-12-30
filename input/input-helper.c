/* Moves the Windows pointer and types keys for MadoMirror. Reads one command per line from stdin and
 * lets go of everything when stdin closes, so nothing stays pressed if the app goes away.
 *   m X Y      move to a screen pixel          d l|r / u l|r   button down / up
 *   w N        wheel, 120 is one notch         k CTRL VK       press a key, with Ctrl if CTRL is 1
 *   t HEX      type UTF-16 text, 4 hex digits per unit
 * Answers on stdout when it changes: ok, admin (the window in front runs as administrator, which Windows
 * protects from other programs) or stuck (the pointer did not go where it was sent).               */
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int held[2];

static int elevated(HANDLE process) {
    HANDLE token;
    TOKEN_ELEVATION e = { 0 };
    DWORD n;
    if (!OpenProcessToken(process, TOKEN_QUERY, &token)) return GetLastError() == ERROR_ACCESS_DENIED;
    GetTokenInformation(token, TokenElevation, &e, sizeof e, &n);
    CloseHandle(token);
    return e.TokenIsElevated != 0;
}
static void report(int x, int y) {
    static const char *last = "";
    const char *now = "ok";
    POINT p;
    DWORD pid = 0;
    HANDLE h;
    GetWindowThreadProcessId(GetForegroundWindow(), &pid);
    if (pid && !elevated(GetCurrentProcess()) && (h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid))) {
        if (elevated(h)) now = "admin";
        CloseHandle(h);
    }
    if (now[0] == 'o' && (!GetCursorPos(&p) || abs(p.x - x) > 3 || abs(p.y - y) > 3)) now = "stuck";
    if (strcmp(now, last)) { puts(now); fflush(stdout); last = now; }
}

static void mouse(DWORD flags, LONG dx, LONG dy, DWORD data) {
    INPUT i = { .type = INPUT_MOUSE, .mi = { dx, dy, data, flags, 0, 0 } };
    SendInput(1, &i, sizeof i);
}
static void move(int x, int y) {
    int vx = GetSystemMetrics(SM_XVIRTUALSCREEN), vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
    int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN), vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
    if (vw < 2 || vh < 2) return;
    /* aim at the middle of the pixel, so rounding never lands on its neighbour */
    mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
          (LONG)(((x - vx) * 65536LL + 32768) / vw), (LONG)(((y - vy) * 65536LL + 32768) / vh), 0);
}
static void button(int right, int down) {
    int physical = GetSystemMetrics(SM_SWAPBUTTON) ? !right : right;
    held[right] = down;
    mouse(physical ? (down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP) : (down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP), 0, 0, 0);
}
static void key(WORD vk, WORD ch, int up) {
    DWORD f = up ? KEYEVENTF_KEYUP : 0;
    if (!vk) f |= KEYEVENTF_UNICODE;
    if ((vk >= VK_PRIOR && vk <= VK_DOWN) || vk == VK_DELETE || vk == VK_LWIN) f |= KEYEVENTF_EXTENDEDKEY;
    INPUT i = { .type = INPUT_KEYBOARD, .ki = { vk, vk ? (WORD)MapVirtualKeyW(vk, MAPVK_VK_TO_VSC) : ch, f, 0, 0 } };
    SendInput(1, &i, sizeof i);
}
static void text(const char *hex) {
    char unit[5] = { 0 };
    for (; strlen(hex) >= 4; hex += 4) {
        memcpy(unit, hex, 4);
        WORD c = (WORD)strtoul(unit, NULL, 16);
        if (c == '\r') continue;
        WORD vk = c == '\n' ? VK_RETURN : 0;
        key(vk, c, 0);
        key(vk, c, 1);
    }
}

int main(void) {
    static char line[16384];
    int a, b;
    char side;
    /* real pixels on every monitor, whatever its scaling */
    BOOL (WINAPI *aware)(HANDLE) = (void *)GetProcAddress(GetModuleHandleW(L"user32"), "SetProcessDpiAwarenessContext");
    if (!aware || !aware((HANDLE)-4)) SetProcessDPIAware();
    while (fgets(line, sizeof line, stdin)) {
        line[strcspn(line, "\r\n")] = 0;
        if (sscanf(line, "m %d %d", &a, &b) == 2) { move(a, b); Sleep(1); report(a, b); }
        else if (sscanf(line, "d %c", &side) == 1) button(side == 'r', 1);
        else if (sscanf(line, "u %c", &side) == 1) button(side == 'r', 0);
        else if (sscanf(line, "w %d", &a) == 1) mouse(MOUSEEVENTF_WHEEL, 0, 0, (DWORD)a);
        else if (sscanf(line, "k %d %d", &a, &b) == 2 && b > 0 && b < 255) {
            if (a) key(VK_CONTROL, 0, 0);
            key((WORD)b, 0, 0);
            key((WORD)b, 0, 1);
            if (a) key(VK_CONTROL, 0, 1);
        } else if (line[0] == 't' && line[1] == ' ') text(line + 2);
    }
    if (held[0]) button(0, 0);
    if (held[1]) button(1, 0);
    return 0;
}
