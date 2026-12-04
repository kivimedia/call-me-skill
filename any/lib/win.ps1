# Win32 helper for call-me-any. Reads one JSON command per stdin line, writes one JSON line back.
# Ops: ancestry, chain, launch, idle, state, meeting, open, force, quit. Kept alive for one call so PowerShell starts once.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
[Console]::InputEncoding = $utf8

$src = @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
[ComImport, Guid("a5cd92ff-29be-454c-8d04-d82879fb3f1b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICmaVDM {
  [PreserveSig] int IsWindowOnCurrentVirtualDesktop(IntPtr h, out bool b);
  [PreserveSig] int GetWindowDesktopId(IntPtr h, out Guid g);
}
public static class CmaWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
  [DllImport("kernel32.dll")] public static extern uint GetTickCount();

  public static long IdleMs() { var li = new LASTINPUTINFO(); li.cbSize = (uint)Marshal.SizeOf(li); GetLastInputInfo(ref li); return (long)(uint)(GetTickCount() - li.dwTime); }
  public static string Title(IntPtr h) { var sb = new StringBuilder(1024); GetWindowText(h, sb, 1024); return sb.ToString(); }
  public static uint Owner(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static List<long> WindowsOf(uint pid) {
    var r = new List<long>();
    EnumWindows((h, l) => { if (IsWindowVisible(h) && Owner(h) == pid && Title(h).Length > 0) r.Add(h.ToInt64()); return true; }, IntPtr.Zero);
    return r;
  }
  static ICmaVDM vdm;
  static ICmaVDM V() { if (vdm == null) vdm = (ICmaVDM)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("aa509086-5ca9-4c25-8f95-589d3c07b48a"))); return vdm; }
  public static string DesktopId(long h) { Guid g; int hr = V().GetWindowDesktopId(new IntPtr(h), out g); return hr == 0 ? g.ToString().ToLower() : ""; }
  public static int OnCurrent(long h) { bool b; int hr = V().IsWindowOnCurrentVirtualDesktop(new IntPtr(h), out b); return hr != 0 ? -1 : (b ? 1 : 0); }
  // Foreground a window without synthetic keys: borrow the foreground thread's input state.
  public static bool Force(long hv) {
    IntPtr h = new IntPtr(hv);
    if (IsIconic(h)) ShowWindow(h, 9);
    IntPtr fg = GetForegroundWindow();
    uint ignored; uint fgThread = GetWindowThreadProcessId(fg, out ignored);
    uint me = GetCurrentThreadId();
    bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
    BringWindowToTop(h); SetForegroundWindow(h);
    if (attached) AttachThreadInput(me, fgThread, false);
    return GetForegroundWindow() == h;
  }
}
'@

# Compile once per source version, then load the cached DLL (Add-Type compiles take seconds here).
$sha = [BitConverter]::ToString((New-Object Security.Cryptography.SHA1Managed).ComputeHash($utf8.GetBytes($src))).Replace('-', '').Substring(0, 12)
$dllDir = Join-Path $env:LOCALAPPDATA 'call-me-any'
$dll = Join-Path $dllDir "cmawin-$sha.dll"
if (-not (Test-Path $dll)) {
  New-Item -ItemType Directory -Force $dllDir | Out-Null
  Add-Type -TypeDefinition $src -OutputAssembly $dll -OutputType Library
}
Add-Type -Path $dll

function Get-DesktopIndex([string]$guid) {
  if (-not $guid) { return 0 }
  $all = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\VirtualDesktops' -ErrorAction SilentlyContinue).VirtualDesktopIDs
  if (-not $all) { return 0 }
  $n = $all.Length / 16
  for ($i = 0; $i -lt $n; $i++) {
    $g = ([Guid]::new([byte[]]$all[($i * 16)..($i * 16 + 15)])).ToString().ToLower()
    if ($g -eq $guid) { return $i + 1 }
  }
  return 0
}

function Get-WindowInfo([long]$hwnd) {
  $guid = [CmaWin]::DesktopId($hwnd)
  return [ordered]@{
    hwnd = $hwnd
    title = [CmaWin]::Title([IntPtr]$hwnd)
    pid = [CmaWin]::Owner([IntPtr]$hwnd)
    desktop = (Get-DesktopIndex $guid)
    onCurrent = [CmaWin]::OnCurrent($hwnd)
  }
}

function Invoke-Op($c) {
  switch ($c.op) {
    'ancestry' {
      $procs = @{}
      Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CreationDate | ForEach-Object { $procs[[int]$_.ProcessId] = $_ }
      $chain = @(); $cur = [int]$c.pid; $claude = $null
      for ($i = 0; $i -lt 12 -and $procs.ContainsKey($cur); $i++) {
        $p = $procs[$cur]
        $chain += [ordered]@{ pid = [int]$p.ProcessId; name = [string]$p.Name }
        if ($p.Name -ieq 'claude.exe') { $claude = $p; break }
        $cur = [int]$p.ParentProcessId
      }
      $res = [ordered]@{ ok = $true; chain = $chain; claudePid = 0; extPid = 0; isExtHost = $false; mainPid = 0; mainStart = '' }
      if ($claude) {
        $res.claudePid = [int]$claude.ProcessId
        $ext = $procs[[int]$claude.ParentProcessId]
        if ($ext -and $ext.Name -ieq 'Code.exe') {
          $cl = (Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$ext.ProcessId)").CommandLine
          $res.extPid = [int]$ext.ProcessId
          $res.isExtHost = [bool]($cl -match 'node\.mojom\.NodeService')
          $main = $procs[[int]$ext.ParentProcessId]
          if ($main) { $res.mainPid = [int]$main.ProcessId; $res.mainStart = $main.CreationDate.ToString('o') }
        }
      }
      return $res
    }
    'idle' {
      $min = [long]$c.minIdleMs; $max = [long]$c.maxWaitMs; $sw = [Diagnostics.Stopwatch]::StartNew()
      while ($true) {
        $idle = [CmaWin]::IdleMs()
        if ($idle -ge $min) { return [ordered]@{ ok = $true; idleMs = $idle; waitedMs = $sw.ElapsedMilliseconds } }
        if ($sw.ElapsedMilliseconds -ge $max) { return [ordered]@{ ok = $false; idleMs = $idle; waitedMs = $sw.ElapsedMilliseconds } }
        Start-Sleep -Milliseconds 250
      }
    }
    'state' {
      $fg = [CmaWin]::GetForegroundWindow().ToInt64()
      $wins = @()
      if ($c.mainPid) { foreach ($h in [CmaWin]::WindowsOf([uint32]$c.mainPid)) { $wins += (Get-WindowInfo $h) } }
      return [ordered]@{ ok = $true; idleMs = [CmaWin]::IdleMs(); fg = $(if ($fg) { Get-WindowInfo $fg } else { $null }); windows = $wins }
    }
    'meeting' {
      # A Zoom meeting (or its share toolbar) is open: a call would play into it and a focus jump
      # could land on a shared screen.
      $titles = @()
      foreach ($p in @(Get-Process -Name Zoom -ErrorAction SilentlyContinue)) {
        foreach ($h in [CmaWin]::WindowsOf([uint32]$p.Id)) { $titles += [CmaWin]::Title([IntPtr]$h) }
      }
      $hit = @($titles | Where-Object { $_ -match '^Zoom Meeting|Zoom Webinar|^Annotation - Zoom|is sharing|Screen share' })
      if ($hit.Count -gt 0) { return [ordered]@{ ok = $true; inMeeting = $true; app = 'Zoom'; titles = $hit } }
      # Google Meet in a browser window or the Meet app: the active tab's title is "Meet - abc-defg-hij"
      # (the meeting code) only while in the call or its lobby.
      $btitles = @()
      foreach ($p in @(Get-Process -Name chrome, msedge, brave, firefox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })) {
        foreach ($h in [CmaWin]::WindowsOf([uint32]$p.Id)) { $btitles += [CmaWin]::Title([IntPtr]$h) }
      }
      $meet = @($btitles | Where-Object { $_ -cmatch '(^|\s)Meet\s*[-–—:]\s*[a-z]{3}-[a-z]{4}-[a-z]{3}\b' })
      if ($meet.Count -gt 0) { return [ordered]@{ ok = $true; inMeeting = $true; app = 'Google Meet'; titles = $meet } }
      return [ordered]@{ ok = $true; inMeeting = $false; titles = @() }
    }
    'chain' {
      # The process tree above a pid, nearest first: who started this hook (Cursor, the ChatGPT
      # app, a terminal)? Up to 20 levels.
      $procs = @{}
      Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name | ForEach-Object { $procs[[int]$_.ProcessId] = $_ }
      $chain = @(); $cur = [int]$c.pid; $seen = @{}
      for ($i = 0; $i -lt 20 -and $procs.ContainsKey($cur) -and -not $seen.ContainsKey($cur); $i++) {
        $seen[$cur] = 1
        $p = $procs[$cur]
        $chain += [ordered]@{ pid = [int]$p.ProcessId; ppid = [int]$p.ParentProcessId; name = [string]$p.Name }
        $cur = [int]$p.ParentProcessId
      }
      return [ordered]@{ ok = $true; chain = $chain }
    }
    'launch' {
      # Start a process through WMI: it runs outside the caller's job object (Codex and Cursor
      # may kill a hook's children when the hook returns) and with no console window.
      $si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
      $cimArgs = @{ CommandLine = [string]$c.cmd; ProcessStartupInformation = $si }
      if ($c.cwd) { $cimArgs.CurrentDirectory = [string]$c.cwd }
      $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments $cimArgs
      return [ordered]@{ ok = ($r.ReturnValue -eq 0); rc = [int]$r.ReturnValue; pid = [int]$r.ProcessId }
    }
    'open' {
      Start-Process -FilePath ([string]$c.url)
      return [ordered]@{ ok = $true }
    }
    'force' {
      $ok = [CmaWin]::Force([long]$c.hwnd)
      return [ordered]@{ ok = $ok; fg = [CmaWin]::GetForegroundWindow().ToInt64() }
    }
    default { return [ordered]@{ ok = $false; error = "unknown op $($c.op)" } }
  }
}

[Console]::Out.WriteLine('{"ok":true,"ready":true}')
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if (-not $line.Trim()) { continue }
  try {
    $c = $line | ConvertFrom-Json
    if ($c.op -eq 'quit') { break }
    $r = Invoke-Op $c
  } catch {
    $r = [ordered]@{ ok = $false; error = $_.Exception.Message }
  }
  [Console]::Out.WriteLine(($r | ConvertTo-Json -Compress -Depth 6))
  [Console]::Out.Flush()
}
