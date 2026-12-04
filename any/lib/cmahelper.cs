// call-me-any fast helper (compiled once by lib/helper.mjs with the .NET Framework csc).
// PowerShell can need ~5 s to start on a busy PC, and Cursor and Codex wait for their hooks, so the
// hook's two native steps live here and take milliseconds.
//   cmahelper chain <pid>               -> {"ok":true,"chain":[{"pid":1,"ppid":2,"name":"x.exe"},...]}
//   cmahelper launch <cwd> <cmdline>    -> {"ok":true,"pid":123,"how":"plain|breakaway|wmi"}
//   cmahelper handoff <pid> <chainFile> <cwd> <cmdline>  -> chain written to the file, then launch
// launch starts a hidden process that outlives the hook: no inherited handles (the app would
// wait for the hook's pipes), no window, out of the hook's job object when it is in one.
using System;
using System.Collections.Generic;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;

static class CmaHelper {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PROCESSENTRY32 {
    public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID;
    public uint th32ModuleID; public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase;
    public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")] static extern bool First(IntPtr h, ref PROCESSENTRY32 e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")] static extern bool Next(IntPtr h, ref PROCESSENTRY32 e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll")] static extern bool IsProcessInJob(IntPtr proc, IntPtr job, out bool result);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();

  const uint CREATE_NEW_PROCESS_GROUP = 0x00000200, CREATE_BREAKAWAY_FROM_JOB = 0x01000000, CREATE_NO_WINDOW = 0x08000000;

  static string Esc(string s) {
    var b = new StringBuilder();
    foreach (char c in s ?? "") {
      if (c == '"' || c == '\\') { b.Append('\\').Append(c); }
      else if (c < 0x20) { b.AppendFormat("\\u{0:x4}", (int)c); }
      else b.Append(c);
    }
    return b.ToString();
  }

  static int Chain(uint start) {
    Console.WriteLine(ChainJson(start));
    return 0;
  }

  // One process start does both (each start costs seconds on a busy PC): write the chain above
  // <pid> to <chainFile> while the hook is still alive, then start the worker.
  static int Handoff(uint start, string chainFile, string cwd, string cmd) {
    System.IO.File.WriteAllText(chainFile, ChainJson(start), new UTF8Encoding(false));
    return Launch(cwd, cmd);
  }

  static string ChainJson(uint start) {
    var parent = new Dictionary<uint, uint>(); var name = new Dictionary<uint, string>();
    IntPtr snap = CreateToolhelp32Snapshot(0x2, 0);
    if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return "{\"ok\":false,\"error\":\"snapshot failed\"}";
    var e = new PROCESSENTRY32(); e.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
    if (First(snap, ref e)) { do { parent[e.th32ProcessID] = e.th32ParentProcessID; name[e.th32ProcessID] = e.szExeFile; } while (Next(snap, ref e)); }
    CloseHandle(snap);
    var sb = new StringBuilder("{\"ok\":true,\"chain\":[");
    uint cur = start; var seen = new HashSet<uint>(); bool firstItem = true;
    for (int i = 0; i < 20 && name.ContainsKey(cur) && seen.Add(cur); i++) {
      if (!firstItem) sb.Append(','); firstItem = false;
      sb.AppendFormat("{{\"pid\":{0},\"ppid\":{1},\"name\":\"{2}\"}}", cur, parent[cur], Esc(name[cur]));
      cur = parent[cur];
    }
    sb.Append("]}");
    return sb.ToString();
  }

  static bool Create(string cwd, string cmd, uint flags, out int pid, out int err) {
    var si = new STARTUPINFO(); si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    PROCESS_INFORMATION pi;
    bool ok = CreateProcessW(null, new StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, false, flags, IntPtr.Zero, string.IsNullOrEmpty(cwd) ? null : cwd, ref si, out pi);
    err = ok ? 0 : Marshal.GetLastWin32Error(); pid = ok ? pi.dwProcessId : 0;
    if (ok) { CloseHandle(pi.hThread); CloseHandle(pi.hProcess); }
    return ok;
  }

  static int Launch(string cwd, string cmd) {
    bool inJob; IsProcessInJob(GetCurrentProcess(), IntPtr.Zero, out inJob);
    int pid, err;
    uint baseFlags = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
    if (!inJob && Create(cwd, cmd, baseFlags, out pid, out err)) { Console.WriteLine("{\"ok\":true,\"pid\":" + pid + ",\"how\":\"plain\"}"); return 0; }
    if (inJob && Create(cwd, cmd, baseFlags | CREATE_BREAKAWAY_FROM_JOB, out pid, out err)) { Console.WriteLine("{\"ok\":true,\"pid\":" + pid + ",\"how\":\"breakaway\"}"); return 0; }
    // The job forbids breakaway: WMI starts it as a child of the WMI host, outside any job.
    try {
      var mc = new ManagementClass("Win32_Process");
      var inParams = mc.GetMethodParameters("Create");
      inParams["CommandLine"] = cmd;
      if (!string.IsNullOrEmpty(cwd)) inParams["CurrentDirectory"] = cwd;
      var startup = new ManagementClass("Win32_ProcessStartup").CreateInstance();
      startup["ShowWindow"] = (ushort)0;
      inParams["ProcessStartupInformation"] = startup;
      var outParams = mc.InvokeMethod("Create", inParams, null);
      uint rc = (uint)outParams["ReturnValue"];
      if (rc == 0) { Console.WriteLine("{\"ok\":true,\"pid\":" + outParams["ProcessId"] + ",\"how\":\"wmi\"}"); return 0; }
      Console.WriteLine("{\"ok\":false,\"error\":\"wmi rc " + rc + "\",\"inJob\":" + (inJob ? "true" : "false") + "}"); return 1;
    } catch (Exception ex) {
      Console.WriteLine("{\"ok\":false,\"error\":\"" + Esc(ex.Message) + "\"}"); return 1;
    }
  }

  static int Main(string[] a) {
    try {
      if (a.Length >= 2 && a[0] == "chain") return Chain(uint.Parse(a[1]));
      if (a.Length >= 3 && a[0] == "launch") return Launch(a[1], a[2]);
      if (a.Length >= 5 && a[0] == "handoff") return Handoff(uint.Parse(a[1]), a[2], a[3], a[4]);
      Console.WriteLine("{\"ok\":false,\"error\":\"usage: chain <pid> | launch <cwd> <cmdline> | handoff <pid> <chainFile> <cwd> <cmdline>\"}");
      return 2;
    } catch (Exception ex) {
      Console.WriteLine("{\"ok\":false,\"error\":\"" + Esc(ex.Message) + "\"}");
      return 1;
    }
  }
}
