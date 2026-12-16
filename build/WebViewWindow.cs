using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace FileScopeLauncher
{
    internal sealed class WebViewForm : Form
    {
        private static readonly Color Bg = Color.FromArgb(7, 11, 18);

        private readonly string userDataFolder;
        private readonly WebView2 webView;
        private bool initialized;
        private string pendingUrl;
        private bool miniMode;
        private Rectangle normalBounds;
        private FormWindowState normalState;
        private bool normalTopMost;
        private bool suspendedByMinimize;
        private bool suspendBusy;
        private const int WM_MOVING = 0x0216;

        [StructLayout(LayoutKind.Sequential)]
        private struct NativeRect
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        public bool IsInMiniMode
        {
            get { return miniMode; }
        }

        public WebViewForm(string userDataFolder, bool startInMiniMode = false, string miniPosition = "top-right")
        {
            this.userDataFolder = userDataFolder;
            Text = "FileScope · 磁盘文件实时监控";
            Width = 1500;
            Height = 950;
            MinimumSize = new Size(980, 640);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Bg;
            try
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch { }

            if (startInMiniMode)
            {
                try
                {
                    Rectangle work = Screen.PrimaryScreen.WorkingArea;
                    int normalWidth = Math.Min(1500, Math.Max(980, work.Width - 80));
                    int normalHeight = Math.Min(950, Math.Max(640, work.Height - 80));
                    normalBounds = new Rectangle(
                        work.Left + (work.Width - normalWidth) / 2,
                        work.Top + (work.Height - normalHeight) / 2,
                        normalWidth,
                        normalHeight
                    );
                    normalState = FormWindowState.Normal;
                    normalTopMost = false;
                    miniMode = true;
                    StartPosition = FormStartPosition.Manual;
                    TopMost = true;
                    MinimumSize = new Size(560, 340);
                    ClientSize = new Size(600, 380);
                    int left = string.Equals(miniPosition, "top-left", StringComparison.OrdinalIgnoreCase)
                        ? work.Left + 18
                        : work.Right - Width - 18;
                    Location = new Point(
                        Math.Max(work.Left + 12, left),
                        work.Top + 18
                    );
                    Text = "FileScope · 小窗";
                }
                catch { }
            }

            webView = new WebView2 { Dock = DockStyle.Fill };
            try
            {
                webView.DefaultBackgroundColor = Bg;
            }
            catch { }
            Controls.Add(webView);
            FormClosing += OnFormClosing;
            Resize += OnWindowResize;
        }

        private async void OnWindowResize(object sender, EventArgs e)
        {
            if (!initialized || webView.CoreWebView2 == null) return;
            if (WindowState == FormWindowState.Minimized)
            {
                if (suspendedByMinimize || suspendBusy) return;
                suspendBusy = true;
                try
                {
                    suspendedByMinimize = await webView.CoreWebView2.TrySuspendAsync();
                    if (suspendedByMinimize) Program.LogMessage("webview suspended while minimized");
                }
                catch { }
                finally { suspendBusy = false; }
            }
            else if (suspendedByMinimize)
            {
                suspendBusy = true;
                try
                {
                    webView.CoreWebView2.Resume();
                    Program.LogMessage("webview resumed");
                }
                catch { }
                finally
                {
                    suspendedByMinimize = false;
                    suspendBusy = false;
                }
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try
            {
                int dark = 1;
                DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
            }
            catch { }
        }

        protected override void WndProc(ref Message m)
        {
            if (miniMode && m.Msg == WM_MOVING && m.LParam != IntPtr.Zero)
            {
                NativeRect rect = (NativeRect)Marshal.PtrToStructure(m.LParam, typeof(NativeRect));
                Rectangle proposed = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
                Rectangle work = Screen.FromRectangle(proposed).WorkingArea;
                int width = proposed.Width;
                int height = proposed.Height;
                int left = Math.Max(work.Left, Math.Min(work.Right - width, proposed.Left));
                int top = Math.Max(work.Top, Math.Min(work.Bottom - height, proposed.Top));
                rect.Left = left;
                rect.Top = top;
                rect.Right = left + width;
                rect.Bottom = top + height;
                Marshal.StructureToPtr(rect, m.LParam, false);
                m.Result = (IntPtr)1;
                return;
            }
            base.WndProc(ref m);
        }

        protected override async void OnShown(EventArgs e)
        {
            base.OnShown(e);
            await InitializeAsync();
        }

        private async Task InitializeAsync()
        {
            if (initialized) return;
            initialized = true;
            try
            {
                var envOptions = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
                var env = await CoreWebView2Environment.CreateAsync(null, userDataFolder, envOptions);
                await webView.EnsureCoreWebView2Async(env);
                var settings = webView.CoreWebView2.Settings;
                settings.AreDevToolsEnabled = false;
                // 允许网页收到 contextmenu 事件；页面会 preventDefault，
                // 不会弹出 WebView2 自带菜单。
                settings.AreDefaultContextMenusEnabled = true;
                settings.IsStatusBarEnabled = false;
                settings.IsZoomControlEnabled = true;
                webView.CoreWebView2.WebMessageReceived += OnWebMessageReceived;
                webView.CoreWebView2.ContextMenuRequested += OnContextMenuRequested;
                webView.CoreWebView2.NavigationCompleted += delegate(object s, CoreWebView2NavigationCompletedEventArgs args)
                {
                    Program.LogMessage(
                        "webview navigation: success=" + args.IsSuccess +
                        " status=" + args.WebErrorStatus +
                        " url=" + webView.Source
                    );
                };
                Program.LogMessage("webview initialized");
                if (!string.IsNullOrEmpty(pendingUrl))
                {
                    Navigate(pendingUrl);
                }
                else
                {
                    ShowLoading();
                }
            }
            catch (Exception ex)
            {
                Program.LogMessage("webview init failed: " + ex);
                MessageBox.Show(
                    this,
                    "无法初始化内置界面组件（WebView2）。\r\n\r\n" + ex.Message +
                    "\r\n\r\n请安装 Microsoft Edge WebView2 运行时后重试。",
                    "FileScope",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                string msg = e.TryGetWebMessageAsString();
                if (string.Equals(msg, "mini", StringComparison.OrdinalIgnoreCase))
                {
                    EnterMiniMode();
                }
                else if (string.Equals(msg, "normal", StringComparison.OrdinalIgnoreCase))
                {
                    ExitMiniMode();
                }
                else if (string.Equals(msg, "restore", StringComparison.OrdinalIgnoreCase))
                {
                    RestoreFullApp();
                }
            }
            catch (Exception ex)
            {
                Program.LogMessage("web message failed: " + ex.Message);
            }
        }

        private void OnContextMenuRequested(object sender, CoreWebView2ContextMenuRequestedEventArgs e)
        {
            try
            {
                // 即使 JavaScript 的 contextmenu 被 WebView2 或页面设置影响，
                // 也由原生层把坐标交给页面，找出当前文件并请求定位。
                e.Handled = true;
                var p = e.Location;
                webView.CoreWebView2.ExecuteScriptAsync(
                    "window.__fileScopeRevealAt && window.__fileScopeRevealAt(" + p.X + "," + p.Y + ")"
                );
            }
            catch (Exception ex)
            {
                Program.LogMessage("context menu failed: " + ex.Message);
            }
        }

        public void EnsureNormalMode()
        {
            if (!miniMode) return;
            bool miniPage = false;
            try
            {
                if (webView != null && webView.Source != null)
                {
                    miniPage = webView.Source.AbsolutePath.EndsWith("/mini.html", StringComparison.OrdinalIgnoreCase);
                }
            }
            catch { }
            if (miniPage) RestoreFullApp();
            else ExitMiniMode();
        }

        private void EnterMiniMode()
        {
            if (miniMode) return;
            miniMode = true;
            normalBounds = Bounds;
            normalState = WindowState;
            normalTopMost = TopMost;
            MinimumSize = new Size(560, 340);
            if (WindowState == FormWindowState.Maximized)
            {
                WindowState = FormWindowState.Normal;
            }
            TopMost = true;
            ClientSize = new Size(600, 380);
            try
            {
                Rectangle wa = Screen.FromControl(this).WorkingArea;
                Location = new Point(
                    Math.Max(wa.Left + 12, wa.Right - Width - 18),
                    Math.Max(wa.Top + 12, wa.Bottom - Height - 18)
                );
            }
            catch { }
            Text = "FileScope · 小窗";
            Program.LogMessage("window: mini mode");
            try
            {
                Activate();
                webView.Focus();
            }
            catch { }
        }

        private void RestoreFullApp()
        {
            string baseUrl = null;
            try
            {
                if (webView != null && webView.Source != null)
                {
                    Uri source = webView.Source;
                    if (source.Scheme == Uri.UriSchemeHttp || source.Scheme == Uri.UriSchemeHttps)
                    {
                        baseUrl = source.GetLeftPart(UriPartial.Authority) + "/";
                    }
                }
            }
            catch { }
            ExitMiniMode();
            if (!string.IsNullOrEmpty(baseUrl)) Navigate(baseUrl);
        }

        private void ExitMiniMode()
        {
            if (!miniMode) return;
            miniMode = false;
            TopMost = normalTopMost;
            MinimumSize = new Size(980, 640);
            WindowState = FormWindowState.Normal;
            if (normalBounds.Width > 0 && normalBounds.Height > 0)
            {
                Bounds = normalBounds;
            }
            if (normalState == FormWindowState.Maximized)
            {
                WindowState = FormWindowState.Maximized;
            }
            Text = "FileScope · 磁盘文件实时监控";
            Program.LogMessage("window: normal mode");
            try
            {
                Activate();
                webView.Focus();
            }
            catch { }
        }

        public void Navigate(string url)
        {
            pendingUrl = url;
            if (!initialized || IsDisposed) return;
            try
            {
                if (webView.CoreWebView2 != null) webView.CoreWebView2.Navigate(url);
            }
            catch { }
        }

        public void ShowLoading()
        {
            if (!initialized || IsDisposed) return;
            if (webView.CoreWebView2 == null) return;
            const string html = @"<!doctype html><html lang='zh-CN'><meta charset='utf-8'><style>
html,body{height:100%;margin:0;background:#070b12;color:#eaf1ff;font-family:'Segoe UI','Microsoft YaHei',sans-serif;display:flex;align-items:center;justify-content:center}
.box{text-align:center}.logo{width:76px;height:76px;border-radius:20px;margin:0 auto 18px;background:linear-gradient(150deg,#4f8cff,#a06bff);opacity:.9}
h1{font-size:22px;margin:0 0 8px}p{color:#8b9ab6;font-size:13px;margin:0}
</style><body><div class='box'><div class='logo'></div><h1>FileScope</h1><p>正在启动后台索引服务…</p></div></body></html>";
            try
            {
                webView.CoreWebView2.NavigateToString(html);
            }
            catch { }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            Program.LogMessage(
                "form closing: reason=" + e.CloseReason +
                " shuttingDown=" + Program.IsShuttingDown +
                " cancel=" + e.Cancel
            );
            if (!Program.IsShuttingDown && e.CloseReason != CloseReason.WindowsShutDown)
            {
                // 用户点右上角叉号：立刻退出整个程序，不再隐藏到托盘，避免黑屏和二次点击。
                e.Cancel = true;
                Hide();
                ShowInTaskbar = false;
                Program.RequestExit();
            }
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
    }
}
