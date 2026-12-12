# 前に出ているウィンドウが「全画面」かどうかを調べて、変わったときに 1 行出力する
#   presentation … プレゼンテーション中（PowerPoint のスライドショー、LibreOffice Impress の全画面、
#                  Windows の「プレゼンテーション モード」）。どのモニターでも出す
#   full         … キャラと同じモニターで、そのほかの全画面（動画・ゲーム・ブラウザーの全画面など）
#   0            … どちらでもない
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

  // 戻り値："presentation" / "full" / "0"
  public static string Kind(long mascotHwnd, int mascotPid) {
    int state;
    bool quns = SHQueryUserNotificationState(out state) == 0;
    // Windows の「プレゼンテーション モード」がオン（どのウィンドウが前でも）
    if (quns && state == 4) return "presentation";

    IntPtr fg = GetForegroundWindow();
    if (fg == IntPtr.Zero || !IsWindowVisible(fg)) return "0";

    // デスクトップやタスクバー、マスコット自身の画面は全画面あつかいしない
    uint pid; GetWindowThreadProcessId(fg, out pid);
    if (mascotPid != 0 && pid == (uint)mascotPid) return "0";
    StringBuilder cls = new StringBuilder(256);
    GetClassName(fg, cls, 256);
    string c = cls.ToString();
    if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") return "0";

    // タイトルバーがなく、モニター全体を覆っているか（最大化しただけのウィンドウはタイトルバーがあるので入らない）
    IntPtr mon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
    bool covers = false;
    if ((GetWindowLong(fg, GWL_STYLE) & WS_CAPTION) != WS_CAPTION) {
      RECT r; MONITORINFO mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
      if (GetWindowRect(fg, out r) && GetMonitorInfo(mon, ref mi))
        covers = r.Left <= mi.rcMonitor.Left && r.Top <= mi.rcMonitor.Top && r.Right >= mi.rcMonitor.Right && r.Bottom >= mi.rcMonitor.Bottom;
    }

    // プレゼンテーション：PowerPoint のスライドショー（screenClass）、LibreOffice Impress の全画面
    // 画面共有などで映らないように、キャラが別のモニターにいても知らせる
    if (c == "screenClass") return "presentation";
    if (covers) {
      string proc = "";
      try { proc = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); } catch { }
      if (proc == "powerpnt" || proc == "soffice" || proc == "soffice.bin" || proc == "simpress") return "presentation";
    }

    // そのほかの全画面は、キャラと同じモニターのときだけ
    if (mascotHwnd != 0 && MonitorFromWindow(new IntPtr(mascotHwnd), MONITOR_DEFAULTTONEAREST) != mon) return "0";
    // Windows が「全画面のゲーム（Direct3D）」と判断しているとき
    if (quns && state == 3) return "full";
    return covers ? "full" : "0";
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
    $now = [FsCheck]::Kind($MascotHwnd, $MascotPid)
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
