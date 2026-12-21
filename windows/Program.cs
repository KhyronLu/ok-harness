using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace OKHarness
{
    internal static class Program
    {
        internal static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
        internal static readonly string Home = Environment.GetEnvironmentVariable("OKH_HOME") ??
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "OK Harness");
        internal static int Port;

        [STAThread]
        private static int Main(string[] args)
        {
            if (args.Length == 1 && args[0] == "--window-control")
                return Task.Run(() => WindowHost.Run()).GetAwaiter().GetResult();
            bool check = args.Length == 1 && args[0] == "--check";
            try
            {
                if (!int.TryParse(Environment.GetEnvironmentVariable("OKH_PORT") ?? "43127",
                    NumberStyles.None, CultureInfo.InvariantCulture, out Port) || Port < 1 || Port > 65535)
                    throw new InvalidOperationException();
                if (!File.Exists(Path.Combine(Root, "dist", "index.html")) ||
                    !File.Exists(Path.Combine(Root, "server", "main.mjs")))
                    throw new FileNotFoundException();
                if (check || (args.Length == 1 && args[0] == "--stop"))
                {
                    RunNode(check ? "--check server/main.mjs" : "server/main.mjs --stop");
                    return 0;
                }
                if (args.Length > 0) return 2;
                bool first;
                using (var show = new EventWaitHandle(false, EventResetMode.AutoReset,
                    @"Local\OKHarness.Show." + Port, out first))
                {
                    if (!first) { show.Set(); return 0; }
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    using (var window = new Desktop(show)) Application.Run(window);
                }
                return 0;
            }
            catch
            {
                if (args.Length == 0)
                    MessageBox.Show("请完整解压 OK Harness 并检查本机端口设置。", "OK Harness",
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }

        // No shell invocation. A pairing ticket only crosses the redirected pipe
        // from the signed-in user's bundled service to this window.
        internal static string RunNode(string arguments)
        {
            var info = new ProcessStartInfo(Path.Combine(Root, "runtime", "node.exe"), arguments) {
                WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true
            };
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_PATH");
            info.EnvironmentVariables["OKH_HOME"] = Path.GetFullPath(Home);
            info.EnvironmentVariables["OKH_PORT"] = Port.ToString(CultureInfo.InvariantCulture);
            info.EnvironmentVariables["PATH"] = Path.Combine(Root, "runtime") + ";" + info.EnvironmentVariables["PATH"];
            using (var proc = Process.Start(info))
            {
                var output = proc.StandardOutput.ReadToEndAsync();
                var errors = proc.StandardError.ReadToEndAsync();
                if (!proc.WaitForExit(30000))
                {
                    proc.Kill();
                    throw new TimeoutException();
                }
                if (proc.ExitCode != 0 || !Task.WaitAll(new Task[] {output, errors}, 3000))
                    throw new InvalidOperationException();
                return output.Result.Trim();
            }
        }
    }

    internal sealed class Desktop : Form
    {
        private readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
        private readonly NotifyIcon tray = new NotifyIcon();
        private readonly string origin = "http://127.0.0.1:" + Program.Port + "/";
        private bool working, exit, notified;

        internal Desktop(EventWaitHandle show)
        {
            Text = "OK Harness";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            BackColor = Color.FromArgb(26, 26, 26);
            StartPosition = FormStartPosition.CenterScreen;
            MinimumSize = new Size(760, 500);
            Size = new Size(1360, 900);
            Controls.Add(view);
            tray.Icon = Icon;
            tray.Text = Text;
            tray.DoubleClick += (s, e) => Restore();
            var menu = new ContextMenuStrip();
            menu.Items.Add("打开 OK Harness", null, (s, e) => Restore());
            menu.Items.Add("重新连接", null, async (s, e) => { Restore(); await Connect(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出并停止本机服务", null, async (s, e) => await Stop());
            tray.ContextMenuStrip = menu;
            tray.Visible = true;
            FormClosing += (s, e) => {
                if (exit || e.CloseReason != CloseReason.UserClosing) return;
                e.Cancel = true;
                Hide();
                if (!notified)
                {
                    tray.ShowBalloonTip(4000, Text, "任务仍在运行时不会中断。双击托盘图标可重新打开，右键可退出。", ToolTipIcon.Info);
                    notified = true;
                }
            };
            Shown += async (s, e) => {
                var listener = ThreadPool.RegisterWaitForSingleObject(show, (state, timedOut) => {
                    try { BeginInvoke((Action)Restore); } catch (InvalidOperationException) {}
                }, null, Timeout.Infinite, false);
                FormClosed += (o, evt) => { listener.Unregister(null); tray.Dispose(); menu.Dispose(); };
                await Connect();
            };
        }

        private void Restore()
        {
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
        }

        private async Task Initialize()
        {
            var path = Path.Combine(Path.GetFullPath(Program.Home), "WebView2");
            var env = await CoreWebView2Environment.CreateAsync(null, path);
            await view.EnsureCoreWebView2Async(env);
            var core = view.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.NavigationStarting += (s, e) => {
                if (e.Uri != origin && !e.Uri.StartsWith(origin + "#", StringComparison.Ordinal))
                    e.Cancel = true;
            };
            core.NewWindowRequested += (s, e) => {
                e.Handled = true;
                Uri address;
                if (!e.IsUserInitiated || !Uri.TryCreate(e.Uri, UriKind.Absolute, out address) ||
                    !(address.Scheme == "https" || address.Scheme == "http") ||
                    address.UserInfo.Length != 0 || address.AbsoluteUri.StartsWith(origin, StringComparison.Ordinal)) return;
                try { Process.Start(new ProcessStartInfo(address.AbsoluteUri) { UseShellExecute = true }); }
                catch { MessageBox.Show(this, "无法打开默认浏览器，请复制网址。", Text); }
            };
        }

        private async Task Connect()
        {
            if (working) return;
            working = true;
            Text = "正在连接本机服务 · OK Harness";
            try
            {
                if (view.CoreWebView2 == null) await Initialize();
                var ticket = await Task.Run(() => Program.RunNode("server/main.mjs --desktop"));
                if (!Regex.IsMatch(ticket, @"^[A-Za-z0-9_-]{43}$")) throw new InvalidDataException();
                view.CoreWebView2.Navigate(origin + "#" + ticket);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                if (MessageBox.Show(this, "需要 Microsoft Edge WebView2 Runtime。打开微软官方下载页吗？",
                    "OK Harness", MessageBoxButtons.YesNo) == DialogResult.Yes)
                {
                    try { Process.Start("https://developer.microsoft.com/microsoft-edge/webview2/"); }
                    catch { MessageBox.Show(this, "请从微软官网安装 WebView2 Runtime。", "OK Harness"); }
                }
                exit = true;
                Close();
            }
            catch
            {
                MessageBox.Show(this, "无法连接本机服务。请检查端口 " + Program.Port +
                    "、安装目录和 WebView2，然后从托盘菜单选择「重新连接」。", "OK Harness");
            }
            finally
            {
                if (!IsDisposed) Text = "OK Harness";
                working = false;
            }
        }

        private async Task Stop()
        {
            if (working) return;
            working = true;
            try
            {
                await Task.Run(() => Program.RunNode("server/main.mjs --stop"));
                exit = true;
                Close();
            }
            catch
            {
                Restore();
                MessageBox.Show(this, "暂时无法停止本机服务，请检查是否仍有任务运行后再试。", "OK Harness");
            }
            finally { working = false; }
        }
    }
}
