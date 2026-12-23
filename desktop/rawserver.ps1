# Morango: one PowerShell that stays open and prints raw ESC/POS jobs sent on stdin (one line per job: printer<TAB>file)
# The C# helper is compiled once at start, so each receipt goes out in a few milliseconds instead of 2-4 seconds.
$ErrorActionPreference = 'Stop'
$src = @"
using System; using System.Runtime.InteropServices;
public class MorangoRawS {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public class DOCINFO { [MarshalAs(UnmanagedType.LPWStr)] public string pDocName; [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile; [MarshalAs(UnmanagedType.LPWStr)] public string pDataType; }
  [DllImport("winspool.drv", EntryPoint="OpenPrinterW", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool OpenPrinter(string src, out IntPtr h, IntPtr pd);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", EntryPoint="StartDocPrinterW", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool StartDocPrinter(IntPtr h, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFO di);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool WritePrinter(IntPtr h, IntPtr p, int n, out int w);
  public static string Send(string printer, byte[] bytes) {
    IntPtr h; if (!OpenPrinter(printer, out h, IntPtr.Zero)) return "open " + Marshal.GetLastWin32Error();
    DOCINFO di = new DOCINFO(); di.pDocName = "Morango"; di.pDataType = "RAW";
    try {
      if (!StartDocPrinter(h, 1, di)) return "doc " + Marshal.GetLastWin32Error();
      StartPagePrinter(h);
      IntPtr p = Marshal.AllocCoTaskMem(bytes.Length); Marshal.Copy(bytes, 0, p, bytes.Length);
      int w; bool ok = WritePrinter(h, p, bytes.Length, out w); Marshal.FreeCoTaskMem(p);
      EndPagePrinter(h); EndDocPrinter(h);
      return ok ? "ok" : "write " + Marshal.GetLastWin32Error();
    } finally { ClosePrinter(h); }
  }
}
"@
Add-Type -TypeDefinition $src
[Console]::Out.WriteLine('@@ready'); [Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $parts = $line -split "`t", 2
  if ($parts.Length -lt 2) { [Console]::Out.WriteLine('@@bad input'); [Console]::Out.Flush(); continue }
  try { $r = [MorangoRawS]::Send($parts[0], [System.IO.File]::ReadAllBytes($parts[1])) } catch { $r = 'err ' + $_.Exception.Message }
  try { Remove-Item -LiteralPath $parts[1] -Force -ErrorAction SilentlyContinue } catch {}
  [Console]::Out.WriteLine('@@' + ($r -replace "[\r\n]", ' ')); [Console]::Out.Flush()
}
