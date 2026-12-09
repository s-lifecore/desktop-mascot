# 前に出ているウィンドウが「全画面」かどうかを調べて、変わったときに 1 行出力する
#   1 … キャラと同じモニターで、全画面のもの（ゲーム・動画・プレゼンなど）が前に出ている
#   0 … そうではない
# main.js から、マスコットのウィンドウ番号（HWND）とプロセス番号を渡して起動される。
# 単体で試すとき（マスコットなしで、前のウィンドウだけを見る）:
#   powershell -ExecutionPolicy Bypass -File fullscreen.ps1 0 0
param([Int64]$MascotHwnd = 0, [int]$MascotPid = 0)
$ErrorActionPreference = 'Stop'

Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class FsCheck {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  const uint MONITOR_DEFAULTTONEAREST = 2;
  const int GWL_STYLE = -16;
  const int WS_CAPTION = 0x00C00000;

  public static void Init() { SetProcessDPIAware(); }

  public static bool IsFullscreen(long mascotHwnd, int mascotPid) {
    IntPtr fg = GetForegroundWindow();
    if (fg == IntPtr.Zero || !IsWindowVisible(fg)) return false;

    // デスクトップやタスクバー、マスコット自身の画面は全画面あつかいしない
    uint pid; GetWindowThreadProcessId(fg, out pid);
    if (mascotPid != 0 && pid == (uint)mascotPid) return false;
    StringBuilder cls = new StringBuilder(256);
    GetClassName(fg, cls, 256);
    string c = cls.ToString();
    if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") return false;

    // キャラと別のモニターなら気にしない
    IntPtr mon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
    if (mascotHwnd != 0 && MonitorFromWindow(new IntPtr(mascotHwnd), MONITOR_DEFAULTTONEAREST) != mon) return false;

    // Windows が「全画面のゲーム」「プレゼン中」と判断しているとき
    int state;
    if (SHQueryUserNotificationState(out state) == 0 && (state == 3 || state == 4)) return true;

    // タイトルバーがなく、モニター全体を覆っているウィンドウ（ブラウザの動画の全画面、ボーダーレスのゲームなど）
    // 最大化しただけのウィンドウはタイトルバーがあるので、ここには入らない
    if ((GetWindowLong(fg, GWL_STYLE) & WS_CAPTION) == WS_CAPTION) return false;
    RECT r; if (!GetWindowRect(fg, out r)) return false;
    MONITORINFO mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(mon, ref mi)) return false;
    return r.Left <= mi.rcMonitor.Left && r.Top <= mi.rcMonitor.Top && r.Right >= mi.rcMonitor.Right && r.Bottom >= mi.rcMonitor.Bottom;
  }
}
'@

[FsCheck]::Init()
$last = ''
while ($true) {
  # マスコットが終わっていたら（落ちたときも）、自分も終わる（PowerShell が残り続けないように）
  if ($MascotPid -ne 0) {
    try { [System.Diagnostics.Process]::GetProcessById($MascotPid) | Out-Null } catch { exit 0 }
  }
  try {
    $now = if ([FsCheck]::IsFullscreen($MascotHwnd, $MascotPid)) { '1' } else { '0' }
    if ($now -ne $last) {
      [Console]::Out.WriteLine($now)
      [Console]::Out.Flush()
      $last = $now
    }
  } catch {
    # 調べられないときは何もしない（次の周回で再挑戦）
  }
  Start-Sleep -Milliseconds 1000
}
