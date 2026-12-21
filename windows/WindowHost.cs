using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Web.Script.Serialization;

namespace OKHarness
{
    // This host accepts no PID, executable, URL, coordinates or keystrokes from
    // the caller. Only visible windows of the two verified desktop clients qualify.
    internal static class WindowHost
    {
        const string CodexFamily = "OpenAI.Codex_2p2nqsd0c76g0";
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        static extern int GetPackageFamilyName(IntPtr process, ref uint size, StringBuilder name);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        static extern int GetPackagesByPackageFamily(string family, ref uint count, IntPtr names, ref uint size, IntPtr buffer);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr hwnd, int index);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr param);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int process);
        delegate bool Callback(IntPtr hwnd, IntPtr param);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        class TrustFile
        {
            public uint size = (uint)Marshal.SizeOf(typeof(TrustFile));
            public string path;
            public IntPtr handle, subject;
        }
        [StructLayout(LayoutKind.Sequential)]
        class TrustData
        {
            public uint size = (uint)Marshal.SizeOf(typeof(TrustData));
            public IntPtr policy, client;
            public uint ui = 2, revocation, union = 1;
            public IntPtr file;
            public uint action;
            public IntPtr state, url;
            public uint flags = 0x1000; // WTD_CACHE_ONLY_URL_RETRIEVAL
            public uint context;
            public IntPtr signature;
        }
        [DllImport("wintrust.dll", ExactSpelling = true)]
        static extern int WinVerifyTrust(IntPtr window, [In] ref Guid policy, [In, Out] TrustData data);

        static bool Signed(string path, bool codex)
        {
            if (!File.Exists(path) || !path.EndsWith(codex ? @"\Codex.exe" : @"\Antigravity.exe",
                    StringComparison.OrdinalIgnoreCase)) return false;
            var file = new TrustFile { path = path };
            IntPtr ptr = Marshal.AllocHGlobal(Marshal.SizeOf(file));
            Marshal.StructureToPtr(file, ptr, false);
            try
            {
                Guid policy = new Guid("00AAC56B-CD44-11D0-8CC2-00C04FC295EE");
                if (WinVerifyTrust(new IntPtr(-1), ref policy, new TrustData { file = ptr }) != 0) return false;
                using (var cert = new X509Certificate2(X509Certificate.CreateFromSignedFile(path)))
                {
                    string name = cert.GetNameInfo(X509NameType.SimpleName, false);
                    return codex ? new[] { "OpenAI, L.L.C.", "OpenAI, LLC", "OpenAI OpCo, LLC", "OpenAI, Inc." }.Contains(name)
                                 : name == "Google LLC";
                }
            }
            finally
            {
                Marshal.DestroyStructure(ptr, typeof(TrustFile));
                Marshal.FreeHGlobal(ptr);
            }
        }

        static bool Verified(Process proc, bool codex)
        {
            string path = proc.MainModule.FileName;
            if (codex && path.EndsWith(@"\app\Codex.exe", StringComparison.OrdinalIgnoreCase))
            {
                uint size = 256;
                var family = new StringBuilder((int)size);
                if (GetPackageFamilyName(proc.Handle, ref size, family) == 0 && family.ToString() == CodexFamily)
                    return true;
            }
            return Signed(path, codex);
        }

        static bool Installed(bool codex)
        {
            uint count = 0, size = 0;
            if (codex && GetPackagesByPackageFamily(CodexFamily, ref count, IntPtr.Zero, ref size, IntPtr.Zero) == 122 && count > 0)
                return true;
            string name = codex ? "Codex" : "Antigravity";
            foreach (var root in new[] {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs"),
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles)
            })
                if (Path.IsPathRooted(root) && Signed(Path.Combine(root, name, name + ".exe"), codex)) return true;
            return false;
        }

        static List<IntPtr> Windows(bool codex, out bool rejected)
        {
            var result = new List<IntPtr>();
            var open = new Dictionary<int, List<IntPtr>>();
            EnumWindows((hwnd, arg) => {
                int id;
                if (IsWindowVisible(hwnd) && GetWindow(hwnd, 4) == IntPtr.Zero &&
                    (GetWindowLong(hwnd, -20) & 0x80) == 0 && GetWindowThreadProcessId(hwnd, out id) != 0)
                {
                    if (!open.ContainsKey(id)) open[id] = new List<IntPtr>();
                    open[id].Add(hwnd);
                }
                return true;
            }, IntPtr.Zero);
            rejected = false;
            foreach (var process in Process.GetProcessesByName(codex ? "Codex" : "Antigravity"))
            using (process)
            {
                if (!open.ContainsKey(process.Id)) continue;
                try
                {
                    if (!Verified(process, codex)) { rejected = true; continue; }
                    foreach (var handle in open[process.Id])
                    {
                        int stillOpen;
                        if (GetWindowThreadProcessId(handle, out stillOpen) != 0 && stillOpen == process.Id)
                            result.Add(handle);
                    }
                }
                catch { rejected = true; }
            }
            return result;
        }

        static string Dispatch(WindowRequest input)
        {
            bool rejected;
            if (input.command == "clients")
            {
                var ids = new List<string>();
                foreach (string agent in new[] { "codex", "antigravity" })
                {
                    bool isCodex = agent == "codex";
                    if (Windows(isCodex, out rejected).Count > 0 || Installed(isCodex)) ids.Add(agent);
                }
                return string.Join(",", ids);
            }
            if (input.agent != "codex" && input.agent != "antigravity") return "identity";
            var windows = Windows(input.agent == "codex", out rejected);
            if (windows.Count == 0) return rejected ? "identity" : "closed";
            if (windows.Count != 1) return "window";
            return WindowActions.Execute(windows[0], input);
        }

        internal static int Run()
        {
            if (!Console.IsInputRedirected || !Console.IsOutputRedirected) return 2;
            string result;
            try
            {
                using (var reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true)))
                {
                    var json = new JavaScriptSerializer { MaxJsonLength = 256 * 1024 };
                    result = Dispatch(json.Deserialize<WindowRequest>(reader.ReadToEnd()));
                }
            }
            catch { result = "uncertain"; }
            using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) output.Write(result);
            return 0;
        }
    }
}
