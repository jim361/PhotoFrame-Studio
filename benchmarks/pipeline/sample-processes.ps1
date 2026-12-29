param([int]$RootProcessId, [int]$IntervalMs, [string]$OutputPath)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class Spec3Processes {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Entry {
        public uint size, usage, process;
        public IntPtr heap;
        public uint module, threads, parent;
        public int priority;
        public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name;
    }
    [DllImport("kernel32", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint process);
    [DllImport("kernel32", CharSet = CharSet.Unicode)]
    static extern bool Process32First(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32", CharSet = CharSet.Unicode)]
    static extern bool Process32Next(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32")]
    static extern bool CloseHandle(IntPtr handle);

    public static int[] Tree(int root) {
        var snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) throw new InvalidOperationException("Process snapshot failed");
        var parents = new Dictionary<int, int>();
        try {
            var entry = new Entry { size = (uint)Marshal.SizeOf(typeof(Entry)) };
            if (Process32First(snapshot, ref entry)) {
                do { parents[(int)entry.process] = (int)entry.parent; }
                while (Process32Next(snapshot, ref entry));
            }
        } finally { CloseHandle(snapshot); }
        var ids = new List<int> { root };
        var seen = new HashSet<int> { root };
        for (int i = 0; i < ids.Count; i++)
            foreach (var item in parents)
                if (item.Value == ids[i] && seen.Add(item.Key)) ids.Add(item.Key);
        return ids.ToArray();
    }
}
'@
$rootProcess = Get-Process -Id $RootProcessId
$writer = [IO.StreamWriter]::new($OutputPath, $false, [Text.UTF8Encoding]::new($false))
try {
    $writer.AutoFlush = $true
    while (!$rootProcess.HasExited) {
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $rows = @(foreach ($idInTree in [Spec3Processes]::Tree($RootProcessId)) {
            $process = Get-Process -Id $idInTree -ErrorAction SilentlyContinue
            if ($process) {
                try {
                    [ordered]@{ pid = $idInTree; name = $process.ProcessName
                        privateBytes = $process.PrivateMemorySize64; workingSet = $process.WorkingSet64 }
                } catch [InvalidOperationException] {} finally { $process.Dispose() }
            }
        })
        $writer.WriteLine((ConvertTo-Json -Compress -Depth 4 -InputObject @{
            at = $at; sampleMs = $clock.ElapsedMilliseconds; processes = $rows
        }))
        Start-Sleep -Milliseconds ([Math]::Max(1, $IntervalMs - $clock.ElapsedMilliseconds))
    }
} finally { $writer.Dispose(); $rootProcess.Dispose() }
