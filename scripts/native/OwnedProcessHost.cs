using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Windows 10+ owned process tree. No shell or operational content on diagnostics.
// JOB_LIST assigns the child at creation, closing the suspended-orphan gap.
class OwnedProcessHost {
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
    public long ProcessTime, JobTime; public uint Flags;
    public UIntPtr MinWorkingSet, MaxWorkingSet; public uint ActiveProcesses;
    public UIntPtr Affinity; public uint Priority, Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes; }
  [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
    public BasicLimits Basic; public IoCounters Io;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct StartupInfo {
    public uint Size; public string Reserved, Desktop, Title;
    public uint X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
    public ushort ShowWindow, ReservedSize; public IntPtr ReservedBytes, Input, Output, Error;
  }
  [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo Basic; public IntPtr Attributes; }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr Process, Thread; public uint Pid, Tid; }
  [StructLayout(LayoutKind.Sequential)] struct ProcessBasicInfo { public IntPtr ExitStatus, Peb, Affinity, Priority, Pid, ParentPid; }
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits data, uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string application, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string cwd, ref StartupInfoEx startup, out ProcessInfo process);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess, out IntPtr target, uint access, bool inherit, uint flags);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, ref ProcessBasicInfo info, int size, out int returned);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static IntPtr Standard(int kind) {
    IntPtr copy;
    if (!DuplicateHandle(GetCurrentProcess(), GetStdHandle(kind), GetCurrentProcess(), out copy, 0, true, 2)) throw new Exception();
    return copy;
  }
  static string Quote(string value) {
    var result = new StringBuilder("\""); int slashes = 0;
    foreach (char c in value) {
      if (c == '\\') { slashes++; continue; }
      result.Append('\\', c == '"' ? 2 * slashes + 1 : slashes); result.Append(c); slashes = 0;
    }
    result.Append('\\', 2 * slashes); result.Append('"'); return result.ToString();
  }
  static IntPtr Parent(uint expected) {
    var basic = new ProcessBasicInfo(); int returned;
    if (NtQueryInformationProcess(GetCurrentProcess(), 0, ref basic, Marshal.SizeOf(basic), out returned) != 0 || basic.ParentPid.ToInt64() != expected) throw new Exception();
    IntPtr parent = OpenProcess(0x00101000, false, expected);
    if (parent == IntPtr.Zero) throw new Exception();
    long parentCreated, ownCreated, a, b, c;
    if (!GetProcessTimes(parent, out parentCreated, out a, out b, out c) || !GetProcessTimes(GetCurrentProcess(), out ownCreated, out a, out b, out c) || parentCreated > ownCreated || WaitForSingleObject(parent, 0) != 258) { CloseHandle(parent); throw new Exception(); }
    return parent;
  }
  static int Main(string[] args) {
    IntPtr job = IntPtr.Zero, parent = IntPtr.Zero, attributes = IntPtr.Zero, jobs = IntPtr.Zero, handles = IntPtr.Zero;
    IntPtr input = IntPtr.Zero, output = IntPtr.Zero, error = IntPtr.Zero;
    ProcessInfo child = new ProcessInfo(); bool initialized = false;
    try {
      uint expected;
      if (args.Length < 2 || !uint.TryParse(args[0], out expected) || !Path.IsPathRooted(args[1]) || !args[1].EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) throw new Exception();
      parent = Parent(expected);
      IntPtr parentHandle = parent;
      var monitor = new Thread(delegate() { if (WaitForSingleObject(parentHandle, 0xffffffff) != 258) Environment.Exit(122); });
      monitor.IsBackground = true; monitor.Start();
      using (var executable = new FileStream(args[1], FileMode.Open, FileAccess.Read, FileShare.Read)) {
        if (executable.ReadByte() != 77 || executable.ReadByte() != 90) throw new Exception();
        job = CreateJobObject(IntPtr.Zero, null); if (job == IntPtr.Zero) throw new Exception();
        var limits = new ExtendedLimits(); limits.Basic.Flags = 0x2000;
        if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits))) throw new Exception();
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
        if (size == IntPtr.Zero) throw new Exception();
        attributes = Marshal.AllocHGlobal(size);
        if (!InitializeProcThreadAttributeList(attributes, 2, 0, ref size)) throw new Exception(); initialized = true;
        jobs = Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(jobs, job);
        if (!UpdateProcThreadAttribute(attributes, 0, new IntPtr(0x2000d), jobs, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero)) throw new Exception();
        input = Standard(-10); output = Standard(-11); error = Standard(-12);
        handles = Marshal.AllocHGlobal(3 * IntPtr.Size);
        Marshal.WriteIntPtr(handles, input); Marshal.WriteIntPtr(handles, IntPtr.Size, output); Marshal.WriteIntPtr(handles, 2 * IntPtr.Size, error);
        if (!UpdateProcThreadAttribute(attributes, 0, new IntPtr(0x20002), handles, new IntPtr(3 * IntPtr.Size), IntPtr.Zero, IntPtr.Zero)) throw new Exception();
        var startup = new StartupInfoEx(); startup.Basic.Size = (uint)Marshal.SizeOf(startup); startup.Basic.Flags = 0x100;
        startup.Basic.Input = input; startup.Basic.Output = output; startup.Basic.Error = error; startup.Attributes = attributes;
        var command = new StringBuilder();
        for (int n = 1; n < args.Length; n++) { if (args[n].IndexOf('\0') >= 0) throw new Exception(); if (n > 1) command.Append(' '); command.Append(Quote(args[n])); }
        if (command.Length > 32760) throw new Exception();
        // Atomic membership; any unavailable/incompatible job feature fails closed.
        if (!CreateProcess(args[1], command, IntPtr.Zero, IntPtr.Zero, true, 0x08080000, IntPtr.Zero, null, ref startup, out child)) throw new Exception();
      }
      if (WaitForSingleObject(child.Process, 0xffffffff) != 0) throw new Exception();
      uint code; if (!GetExitCodeProcess(child.Process, out code)) throw new Exception();
      return unchecked((int)code);
    } catch { Console.Error.WriteLine("owned_process_host_failed"); return 121; }
    finally {
      if (job != IntPtr.Zero) CloseHandle(job);
      if (child.Thread != IntPtr.Zero) CloseHandle(child.Thread); if (child.Process != IntPtr.Zero) CloseHandle(child.Process);
      foreach (var handle in new [] { input, output, error }) if (handle != IntPtr.Zero) CloseHandle(handle);
      if (initialized) DeleteProcThreadAttributeList(attributes);
      foreach (var memory in new [] { attributes, jobs, handles }) if (memory != IntPtr.Zero) Marshal.FreeHGlobal(memory);
      // Keep the pinned parent handle alive until process teardown; the monitor owns it.
    }
  }
}
