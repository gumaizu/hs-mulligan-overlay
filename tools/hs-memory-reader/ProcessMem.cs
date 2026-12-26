using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace HsMemoryReader
{
    /// <summary>
    /// Strictly read-only Windows process memory reader (PROCESS_VM_READ | PROCESS_QUERY_INFORMATION).
    /// Never imports WriteProcessMemory or any input-simulation API.
    /// </summary>
    internal sealed class ProcessMem : IDisposable
    {
        private const uint PROCESS_VM_READ = 0x0010;
        private const uint PROCESS_QUERY_INFORMATION = 0x0400;

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool ReadProcessMemory(
            IntPtr hProcess,
            IntPtr lpBaseAddress,
            [Out] byte[] lpBuffer,
            int dwSize,
            out IntPtr lpNumberOfBytesRead
        );

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        public Process Process { get; private set; }
        public IntPtr Handle { get; private set; }

        private ProcessMem(Process proc, IntPtr handle)
        {
            Process = proc;
            Handle = handle;
        }

        public static ProcessMem AttachHearthstone(out string error)
        {
            error = null;
            Process[] procs = Process.GetProcessesByName("Hearthstone");
            if (procs == null || procs.Length == 0)
            {
                error = "hs_not_running";
                return null;
            }
            Process proc = procs[0];
            IntPtr h = OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_INFORMATION, false, proc.Id);
            if (h == IntPtr.Zero)
            {
                error = "open_process_denied";
                return null;
            }
            return new ProcessMem(proc, h);
        }

        public byte[] ReadBytes(long addr, int size)
        {
            if (addr <= 0 || size <= 0 || size > 4 * 1024 * 1024) return null;
            byte[] buf = new byte[size];
            IntPtr read;
            if (!ReadProcessMemory(Handle, new IntPtr(addr), buf, size, out read)) return null;
            return read.ToInt64() == size ? buf : null;
        }

        public long ReadPtr(long addr)
        {
            byte[] b = ReadBytes(addr, 8);
            return b == null ? 0 : BitConverter.ToInt64(b, 0);
        }

        public int ReadInt32(long addr)
        {
            byte[] b = ReadBytes(addr, 4);
            return b == null ? 0 : BitConverter.ToInt32(b, 0);
        }

        public uint ReadUInt32(long addr)
        {
            byte[] b = ReadBytes(addr, 4);
            return b == null ? 0 : BitConverter.ToUInt32(b, 0);
        }

        public ushort ReadUInt16(long addr)
        {
            byte[] b = ReadBytes(addr, 2);
            return b == null ? (ushort)0 : BitConverter.ToUInt16(b, 0);
        }

        public string ReadAsciiZ(long addr, int maxLen = 128)
        {
            if (addr <= 0) return null;
            byte[] b = ReadBytes(addr, maxLen);
            if (b == null) return null;
            int len = 0;
            while (len < b.Length && b[len] != 0) len++;
            return Encoding.UTF8.GetString(b, 0, len);
        }

        public ProcessModule FindModule(string moduleName)
        {
            try
            {
                foreach (ProcessModule m in Process.Modules)
                {
                    if (string.Equals(m.ModuleName, moduleName, StringComparison.OrdinalIgnoreCase))
                        return m;
                }
            }
            catch
            {
                // Ignore module enumeration access errors
            }
            return null;
        }

        /// <summary>
        /// Parses the 64-bit PE export directory of a loaded module in remote memory to find an export VA.
        /// </summary>
        public long FindExportAddress(long moduleBase, string exportName)
        {
            if (moduleBase <= 0) return 0;
            int peOffset = ReadInt32(moduleBase + 0x3C);
            if (peOffset <= 0 || peOffset > 0x1000) return 0;
            uint peSig = ReadUInt32(moduleBase + peOffset);
            if (peSig != 0x00004550) return 0; // "PE\0\0"
            ushort magic = ReadUInt16(moduleBase + peOffset + 0x18);
            int exportDirOffset = magic == 0x20B ? 0x88 : 0x78; // PE32+ vs PE32
            uint exportRva = ReadUInt32(moduleBase + peOffset + exportDirOffset);
            if (exportRva == 0) return 0;

            long expDir = moduleBase + exportRva;
            uint numNames = ReadUInt32(expDir + 0x18);
            uint funcsRva = ReadUInt32(expDir + 0x1C);
            uint namesRva = ReadUInt32(expDir + 0x20);
            uint ordsRva = ReadUInt32(expDir + 0x24);
            if (numNames == 0 || numNames > 20000) return 0;

            for (uint i = 0; i < numNames; i++)
            {
                uint nameRva = ReadUInt32(moduleBase + namesRva + i * 4);
                string name = ReadAsciiZ(moduleBase + nameRva, 64);
                if (name == exportName)
                {
                    ushort ord = ReadUInt16(moduleBase + ordsRva + i * 2);
                    uint funcRva = ReadUInt32(moduleBase + funcsRva + (uint)ord * 4);
                    return funcRva == 0 ? 0 : moduleBase + funcRva;
                }
            }
            return 0;
        }

        public void Dispose()
        {
            if (Handle != IntPtr.Zero)
            {
                CloseHandle(Handle);
                Handle = IntPtr.Zero;
            }
            if (Process != null)
            {
                Process.Dispose();
                Process = null;
            }
        }
    }
}
