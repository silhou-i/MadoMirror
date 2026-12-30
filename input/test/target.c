/* A full-screen window that prints what the input helper does to it. Used by run.sh. */
#include <windows.h>
#include <windowsx.h>
#include <stdio.h>
static LRESULT CALLBACK proc(HWND w, UINT m, WPARAM p, LPARAM l) {
    int x = GET_X_LPARAM(l), y = GET_Y_LPARAM(l);
    switch (m) {
    case WM_LBUTTONDOWN: printf("ldown %d %d\n", x, y); break;
    case WM_LBUTTONDBLCLK: printf("ldouble %d %d\n", x, y); break;
    case WM_LBUTTONUP: printf("lup %d %d\n", x, y); break;
    case WM_RBUTTONDOWN: printf("rdown %d %d\n", x, y); break;
    case WM_RBUTTONUP: printf("rup %d %d\n", x, y); break;
    case WM_MOUSEMOVE: if (p & MK_LBUTTON) printf("drag %d %d\n", x, y); break;
    case WM_MOUSEWHEEL: printf("wheel %d\n", GET_WHEEL_DELTA_WPARAM(p)); break;
    case WM_CHAR: printf("char %04x\n", (unsigned)p); break;
    case WM_TIMER: PostQuitMessage(0); break;
    }
    fflush(stdout);
    return DefWindowProcW(w, m, p, l);
}
int main(void) {
    WNDCLASSW c = { .style = CS_DBLCLKS, .lpfnWndProc = proc, .hInstance = GetModuleHandleW(NULL), .lpszClassName = L"target" };
    RegisterClassW(&c);
    HWND w = CreateWindowExW(WS_EX_TOPMOST, L"target", L"target", WS_POPUP | WS_VISIBLE, 0, 0, GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN), NULL, NULL, c.hInstance, NULL);
    SetForegroundWindow(w); SetFocus(w);
    SetTimer(w, 1, 9000, NULL);
    printf("ready\n"); fflush(stdout);
    MSG m;
    while (GetMessageW(&m, NULL, 0, 0) > 0) { TranslateMessage(&m); DispatchMessageW(&m); }
    return 0;
}
