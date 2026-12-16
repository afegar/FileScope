using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace FileScopeLauncher
{
    internal static class ProcessSampler
    {
        private const uint TH32CS_SNAPPROCESS = 0x00000002;
        private static readonly IntPtr INVALID_HANDLE_VALUE = new IntPtr(-1);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct PROCESSENTRY32
        {
            public uint dwSize;
            public uint cntUsage;
            public uint th32ProcessID;
            public IntPtr th32DefaultHeapID;
            public uint th32ModuleID;
            public uint cntThreads;
            public uint th32ParentProcessID;
            public int pcPriClassBase;
            public uint dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szExeFile;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        private sealed class DiskCounter
        {
            public string Name;
            public PerformanceCounter Read;
            public PerformanceCounter Write;
        }

        private static Dictionary<int, int> ReadParents()
        {
            var map = new Dictionary<int, int>();
            IntPtr snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if (snap == INVALID_HANDLE_VALUE) return map;
            try
            {
                var entry = new PROCESSENTRY32();
                entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
                if (Process32FirstW(snap, ref entry))
                {
                    do
                    {
                        map[(int)entry.th32ProcessID] = (int)entry.th32ParentProcessID;
                    } while (Process32NextW(snap, ref entry));
                }
            }
            finally
            {
                CloseHandle(snap);
            }
            return map;
        }

        private static Dictionary<int, int> ReadConnections()
        {
            var map = new Dictionary<int, int>();
            try
            {
                var info = new ProcessStartInfo
                {
                    FileName = "netstat.exe",
                    Arguments = "-ano",
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    CreateNoWindow = true,
                };
                using (var proc = Process.Start(info))
                {
                    if (proc == null) return map;
                    string line;
                    while ((line = proc.StandardOutput.ReadLine()) != null)
                    {
                        string text = line.Trim();
                        if (!text.StartsWith("TCP", StringComparison.OrdinalIgnoreCase)) continue;
                        string[] parts = text.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                        if (parts.Length < 5) continue;
                        int pid;
                        if (!int.TryParse(parts[parts.Length - 1], NumberStyles.Integer, CultureInfo.InvariantCulture, out pid)) continue;
                        if (pid <= 0) continue;
                        int count;
                        map.TryGetValue(pid, out count);
                        map[pid] = count + 1;
                    }
                    proc.WaitForExit(1500);
                }
            }
            catch { }
            return map;
        }

        private static List<DiskCounter> CreateDiskCounters()
        {
            var list = new List<DiskCounter>();
            try
            {
                foreach (DriveInfo drive in DriveInfo.GetDrives())
                {
                    if (!drive.IsReady) continue;
                    if (drive.DriveType != DriveType.Fixed && drive.DriveType != DriveType.Removable) continue;
                    string name = drive.Name.TrimEnd('\\');
                    if (name.Length != 2 || name[1] != ':') continue;
                    try
                    {
                        var read = new PerformanceCounter("LogicalDisk", "Disk Read Bytes/sec", name, true);
                        var write = new PerformanceCounter("LogicalDisk", "Disk Write Bytes/sec", name, true);
                        read.NextValue();
                        write.NextValue();
                        list.Add(new DiskCounter { Name = name, Read = read, Write = write });
                    }
                    catch { }
                }
            }
            catch { }
            return list;
        }

        private static double SafeDouble(double value)
        {
            return double.IsNaN(value) || double.IsInfinity(value) ? 0 : value;
        }

        private static string Serialize(JavaScriptSerializer serializer, object value)
        {
            return serializer.Serialize(value);
        }

        private static ArrayList ReadDriveRows()
        {
            var usbLetters = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                var diskSearcher = new ManagementObjectSearcher("SELECT * FROM Win32_DiskDrive WHERE InterfaceType='USB' OR MediaType LIKE '%Removable%'");
                using (ManagementObjectCollection disks = diskSearcher.Get())
                {
                    foreach (ManagementObject disk in disks)
                    {
                        using (disk)
                        {
                            foreach (ManagementObject part in disk.GetRelated("Win32_DiskDriveToDiskPartition"))
                            {
                                using (part)
                                {
                                    foreach (ManagementObject logical in part.GetRelated("Win32_LogicalDiskToPartition"))
                                    {
                                        using (logical)
                                        {
                                            object id = logical["DeviceID"];
                                            if (id != null) usbLetters.Add(id.ToString().ToUpperInvariant());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            catch { }

            var rows = new ArrayList();
            try
            {
                var logicalSearcher = new ManagementObjectSearcher("SELECT DeviceID,DriveType,VolumeName,Size,FreeSpace FROM Win32_LogicalDisk");
                using (ManagementObjectCollection logicalDisks = logicalSearcher.Get())
                {
                    foreach (ManagementObject logical in logicalDisks)
                    {
                        using (logical)
                        {
                            int driveType = logical["DriveType"] == null ? 0 : Convert.ToInt32(logical["DriveType"]);
                            if (driveType != 2 && driveType != 3) continue;
                            string letter = Convert.ToString(logical["DeviceID"]);
                            rows.Add(new Dictionary<string, object>
                            {
                                { "letter", letter },
                                { "driveType", driveType },
                                { "bus", usbLetters.Contains(letter) ? "USB" : "" },
                                { "volume", Convert.ToString(logical["VolumeName"] ?? "") },
                                { "size", logical["Size"] == null ? 0L : Convert.ToInt64(logical["Size"]) },
                                { "free", logical["FreeSpace"] == null ? 0L : Convert.ToInt64(logical["FreeSpace"]) },
                            });
                        }
                    }
                }
            }
            catch { }
            return rows;
        }

        private static void Main(string[] args)
        {
            int nodePid = 0;
            if (args.Length > 0) int.TryParse(args[0], NumberStyles.Integer, CultureInfo.InvariantCulture, out nodePid);
            try { Console.OutputEncoding = Encoding.UTF8; } catch { }

            if (args.Length > 0 && string.Equals(args[0], "--drives", StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    var driveSerializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                    Console.Out.WriteLine(Serialize(driveSerializer, ReadDriveRows()));
                    Console.Out.Flush();
                }
                catch { }
                return;
            }

            int selfPid = Process.GetCurrentProcess().Id;
            var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            var disks = CreateDiskCounters();
            var connectionCache = new Dictionary<int, int>();
            long connectionAt = 0;

            while (true)
            {
                if (nodePid > 0)
                {
                    try
                    {
                        Process parentProcess = Process.GetProcessById(nodePid);
                        parentProcess.Dispose();
                    }
                    catch { break; }
                }

                long now = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
                if (now - connectionAt > 3000)
                {
                    connectionCache = ReadConnections();
                    connectionAt = now;
                }

                Dictionary<int, int> parents = ReadParents();
                Process[] processes = Process.GetProcesses();
                var list = new ArrayList();
                foreach (Process p in processes)
                {
                    try
                    {
                        int pid = p.Id;
                        if (pid <= 4 || pid == selfPid) continue;
                        int ppid;
                        parents.TryGetValue(pid, out ppid);
                        int connections;
                        connectionCache.TryGetValue(pid, out connections);
                        double cpu = 0;
                        try { cpu = p.TotalProcessorTime.TotalSeconds; } catch { }
                        list.Add(new Dictionary<string, object>
                        {
                            { "pid", pid },
                            { "ppid", ppid },
                            { "name", p.ProcessName },
                            { "ws", p.WorkingSet64 },
                            { "priv", p.PrivateMemorySize64 },
                            { "cpu", SafeDouble(cpu) },
                            { "conn", connections },
                        });
                    }
                    catch { }
                    finally
                    {
                        try { p.Dispose(); } catch { }
                    }
                }

                var diskRows = new ArrayList();
                foreach (DiskCounter disk in disks)
                {
                    try
                    {
                        diskRows.Add(new Dictionary<string, object>
                        {
                            { "name", disk.Name },
                            { "read", SafeDouble(disk.Read.NextValue()) },
                            { "write", SafeDouble(disk.Write.NextValue()) },
                        });
                    }
                    catch { }
                }

                var payload = new Dictionary<string, object>
                {
                    { "t", now },
                    { "self", selfPid },
                    { "node", nodePid },
                    { "procs", list },
                    { "disks", diskRows },
                };

                try
                {
                    Console.Out.WriteLine(Serialize(serializer, payload));
                    Console.Out.Flush();
                }
                catch { }

                Thread.Sleep(1800);
            }
        }
    }
}
