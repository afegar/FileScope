using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("FileScope")]
[assembly: AssemblyDescription("磁盘文件实时监控")]
[assembly: AssemblyProduct("FileScope")]
[assembly: AssemblyCompany("FileScope")]
[assembly: AssemblyVersion("1.8.0.0")]
[assembly: AssemblyFileVersion("1.8.0.0")]

namespace FileScopeLauncher
{
    internal static class Program
    {
        private const string VersionText = "1.8.0";
        private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunName = "FileScope";

        private static string baseDir;
        private static string appDir;
        private static string stateDir;
        private static string dataDir;
        private static string logDir;

        private static Mutex appMutex;
        private static Process server;
        private static NotifyIcon tray;
        private static ContextMenuStrip trayMenu;
        private static ToolStripMenuItem autoItem;
        private static bool shuttingDown;
        private static bool isAutoStart;
        private static string appUrl;
        private static Form mainForm;
        private static EventWaitHandle showEvent;
        private static System.Windows.Forms.Timer showTimer;
        private static System.Windows.Forms.Timer openTimer;
        private static string webViewDataDir;
        private static string webViewNativeDir;
        private static bool navigationWaitStarted;
        private static readonly object logLock = new object();

        internal static bool IsShuttingDown
        {
            get { return shuttingDown; }
        }

        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            baseDir = ChooseBaseDir();
            appDir = Path.Combine(baseDir, "app-" + VersionText);
            stateDir = Path.Combine(baseDir, "state");
            dataDir = Path.Combine(baseDir, "data");
            logDir = Path.Combine(baseDir, "logs");
            webViewDataDir = Path.Combine(baseDir, "webview2-data");
            webViewNativeDir = Path.Combine(baseDir, "webview2");

            RegisterWebView2Resolver();
            try
            {
                PrepareWebView2Native();
            }
            catch (Exception ex)
            {
                LogLine("webview2 native preparation failed: " + ex.Message);
            }

            try
            {
                Directory.CreateDirectory(logDir);
            }
            catch { }
            LogLine("launcher start: " + string.Join(" ", args) + " | home=" + baseDir);

            foreach (string a in args)
            {
                if (string.Equals(a, "--autostart", StringComparison.OrdinalIgnoreCase)) isAutoStart = true;
            }

            bool createdNew;
            appMutex = new Mutex(true, "FileScope_SingleInstance_v1", out createdNew);
            if (!createdNew)
            {
                LogLine("launcher: another instance is running");
                if (!isAutoStart)
                {
                    if (!SignalExistingInstance()) OpenExistingInstance();
                }
                return;
            }

            try
            {
                Directory.CreateDirectory(baseDir);
                Directory.CreateDirectory(stateDir);
                Directory.CreateDirectory(dataDir);
                Directory.CreateDirectory(logDir);
                Directory.CreateDirectory(webViewDataDir);

                EnsureExtracted();
                BuildTray();
                StartShowTimer();
                StartOpenTimer();
                StartServer();

                string miniPosition = ReadStartupMiniPosition();
                mainForm = new WebViewForm(webViewDataDir, isAutoStart, miniPosition);
                BeginNavigateWhenReady();

                Application.Run(mainForm);
            }
            catch (Exception ex)
            {
                LogLine("launcher fatal: " + ex);
                MessageBox.Show(
                    "FileScope 启动失败：\r\n\r\n" + ex.Message + "\r\n\r\n日志：" + Path.Combine(logDir, "server.log"),
                    "FileScope",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
            finally
            {
                Shutdown();
                try
                {
                    if (appMutex != null) appMutex.ReleaseMutex();
                }
                catch { }
            }
        }

        private static string ChooseBaseDir()
        {
            string overrideDir = Environment.GetEnvironmentVariable("FILE_SCOPE_HOME");
            if (!string.IsNullOrWhiteSpace(overrideDir))
            {
                Directory.CreateDirectory(overrideDir);
                return overrideDir;
            }

            string local = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "FileScope"
            );
            try
            {
                Directory.CreateDirectory(Path.Combine(local, "state"));
                return local;
            }
            catch
            {
                string portable = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "FileScopeData");
                Directory.CreateDirectory(portable);
                return portable;
            }
        }

        private static void EnsureExtracted()
        {
            string marker = Path.Combine(appDir, "ready.flag");
            if (File.Exists(marker) && File.ReadAllText(marker).Trim() == VersionText)
            {
                return;
            }

            if (Directory.Exists(appDir))
            {
                Directory.Delete(appDir, true);
            }
            Directory.CreateDirectory(appDir);

            ExtractResource("app.zip", appDir);
            ExtractResource("node.zip", appDir);
            File.WriteAllText(marker, VersionText);
        }

        private static void ExtractResource(string resourceName, string destDir)
        {
            using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName))
            {
                if (stream == null)
                {
                    throw new InvalidOperationException("安装包缺少资源：" + resourceName);
                }
                using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    string root = Path.GetFullPath(destDir);
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        string relative = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                        string dest = Path.GetFullPath(Path.Combine(root, relative));
                        if (!dest.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                        {
                            continue;
                        }
                        if (entry.FullName.EndsWith("/"))
                        {
                            Directory.CreateDirectory(dest);
                            continue;
                        }
                        Directory.CreateDirectory(Path.GetDirectoryName(dest));
                        entry.ExtractToFile(dest, true);
                    }
                }
            }
        }

        private static void StartServer()
        {
            if (server != null && !server.HasExited) return;

            string nodeExe = Path.Combine(appDir, "node.exe");
            string serverJs = Path.Combine(appDir, "server.js");
            if (!File.Exists(nodeExe) || !File.Exists(serverJs))
            {
                throw new FileNotFoundException("运行时文件不完整，请重新下载 FileScope.exe。");
            }

            try
            {
                File.Delete(Path.Combine(stateDir, "port.txt"));
            }
            catch { }

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = "--max-old-space-size=256 --max-semi-space-size=8 \"" + serverJs + "\"",
                WorkingDirectory = appDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            psi.EnvironmentVariables["FILE_SCOPE_STATE_DIR"] = stateDir;
            psi.EnvironmentVariables["FILE_SCOPE_DATA_DIR"] = dataDir;
            psi.EnvironmentVariables["FILE_SCOPE_EXE"] = Application.ExecutablePath;
            psi.EnvironmentVariables["FILE_SCOPE_NO_OPEN"] = "1";
            psi.EnvironmentVariables["UV_THREADPOOL_SIZE"] = "8";

            var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { LogLine(e.Data); };
            proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { LogLine(e.Data); };
            proc.Exited += delegate
            {
                LogLine("server exited with code " + proc.ExitCode);
                if (!shuttingDown && tray != null)
                {
                    try
                    {
                        tray.ShowBalloonTip(
                            4000,
                            "FileScope",
                            "后台服务已停止，可在托盘菜单中重新启动。",
                            ToolTipIcon.Warning
                        );
                    }
                    catch { }
                }
            };
            proc.Start();
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();
            server = proc;
            LogLine("server started, pid=" + proc.Id);
        }

        private static string ReadPortUrl()
        {
            try
            {
                string portFile = Path.Combine(stateDir, "port.txt");
                if (File.Exists(portFile))
                {
                    string text = File.ReadAllText(portFile).Trim();
                    int port;
                    if (int.TryParse(text, out port) && port > 0 && port < 65536)
                    {
                        return "http://127.0.0.1:" + port;
                    }
                }
            }
            catch { }
            return null;
        }

        private static string ProbeRunningUrl()
        {
            for (int port = 4780; port <= 4799; port++)
            {
                try
                {
                    var request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/status");
                    request.Timeout = 350;
                    request.ReadWriteTimeout = 350;
                    request.Proxy = null;
                    using (var response = (HttpWebResponse)request.GetResponse())
                    using (var reader = new StreamReader(response.GetResponseStream()))
                    {
                        string body = reader.ReadToEnd();
                        if (body.Contains("\"version\"") && body.Contains("\"totals\""))
                        {
                            return "http://127.0.0.1:" + port;
                        }
                    }
                }
                catch { }
            }
            return null;
        }

        private static string ResolveRunningUrl()
        {
            return ReadPortUrl() ?? ProbeRunningUrl();
        }

        private static string WaitForUrl(int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                string url = ReadPortUrl();
                if (url != null) return url;
                if (server != null && server.HasExited) return null;
                Thread.Sleep(250);
            }
            return null;
        }

        private static bool TryOpenUrl(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                LogLine("browser open requested: " + url);
                return true;
            }
            catch (Exception ex)
            {
                LogLine("browser open failed: " + ex.Message);
                return false;
            }
        }

        private static void RegisterWebView2Resolver()
        {
            AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs args)
            {
                string simpleName = new AssemblyName(args.Name).Name;
                string resource = null;
                if (simpleName == "Microsoft.Web.WebView2.Core") resource = "Microsoft.Web.WebView2.Core.dll";
                else if (simpleName == "Microsoft.Web.WebView2.WinForms") resource = "Microsoft.Web.WebView2.WinForms.dll";
                if (resource == null) return null;
                try
                {
                    using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource))
                    {
                        if (stream == null) return null;
                        var buffer = new byte[stream.Length];
                        stream.Read(buffer, 0, buffer.Length);
                        return Assembly.Load(buffer);
                    }
                }
                catch
                {
                    return null;
                }
            };
        }

        private static void PrepareWebView2Native()
        {
            Directory.CreateDirectory(webViewNativeDir);
            string loader = Path.Combine(webViewNativeDir, "WebView2Loader.dll");
            using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("WebView2Loader.dll"))
            {
                if (stream != null)
                {
                    using (FileStream file = File.Create(loader))
                    {
                        stream.CopyTo(file);
                    }
                }
            }
            if (File.Exists(loader))
            {
                SetDllDirectory(webViewNativeDir);
                string path = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
                Environment.SetEnvironmentVariable("PATH", webViewNativeDir + ";" + path);
            }
        }

        private static void StartShowTimer()
        {
            try
            {
                showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, "FileScope_ShowUI_v1");
                showTimer = new System.Windows.Forms.Timer { Interval = 300 };
                showTimer.Tick += delegate
                {
                    bool signaled = false;
                    try
                    {
                        signaled = showEvent.WaitOne(0);
                    }
                    catch { }
                    if (signaled) ShowMainWindow();
                };
                showTimer.Start();
            }
            catch (Exception ex)
            {
                LogLine("show event setup failed: " + ex.Message);
            }
        }

        private static void StartOpenTimer()
        {
            openTimer = new System.Windows.Forms.Timer { Interval = 300 };
            openTimer.Tick += delegate { CheckOpenRequest(); CheckRevealRequest(); };
            openTimer.Start();
        }

        private static void CheckRevealRequest()
        {
            try
            {
                string requestFile = Path.Combine(stateDir, "reveal-request.txt");
                if (!File.Exists(requestFile)) return;
                string target = File.ReadAllText(requestFile).Trim();
                try
                {
                    File.Delete(requestFile);
                }
                catch { }
                if (string.IsNullOrEmpty(target)) return;
                if (!File.Exists(target) && !Directory.Exists(target)) return;

                LogLine("reveal in explorer: " + target);
                RevealInExplorer(target);
            }
            catch (Exception ex)
            {
                LogLine("reveal failed: " + ex.Message);
            }
        }

        private static void RevealInExplorer(string target)
        {
            string full = Path.GetFullPath(target);
            string parent = Path.GetDirectoryName(full.TrimEnd(
                Path.DirectorySeparatorChar,
                Path.AltDirectorySeparatorChar
            ));
            string root = Path.GetPathRoot(full);

            // 盘符根目录 / 文件系统根目录：直接打开该目录
            if (string.IsNullOrEmpty(parent) ||
                string.Equals(full.TrimEnd(Path.DirectorySeparatorChar), root.TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase))
            {
                Process.Start(new ProcessStartInfo(full) { UseShellExecute = true });
                return;
            }

            IntPtr folderPidl = IntPtr.Zero;
            IntPtr itemPidl = IntPtr.Zero;
            uint attrs;
            int hrFolder = SHParseDisplayName(parent, IntPtr.Zero, out folderPidl, 0, out attrs);
            int hrItem = SHParseDisplayName(full, IntPtr.Zero, out itemPidl, 0, out attrs);
            try
            {
                if (hrFolder == 0 && hrItem == 0)
                {
                    int hr = SHOpenFolderAndSelectItems(folderPidl, 1, new[] { itemPidl }, 0);
                    if (hr == 0) return;
                }
            }
            finally
            {
                if (hrFolder == 0 && folderPidl != IntPtr.Zero) ILFree(folderPidl);
                if (hrItem == 0 && itemPidl != IntPtr.Zero) ILFree(itemPidl);
            }

            // 某些 shell 环境不支持选中时，退回到打开父目录
            Process.Start(new ProcessStartInfo(parent) { UseShellExecute = true });
        }

        private static void CheckOpenRequest()
        {
            try
            {
                string requestFile = Path.Combine(stateDir, "open-request.txt");
                if (!File.Exists(requestFile)) return;
                string target = File.ReadAllText(requestFile).Trim();
                try
                {
                    File.Delete(requestFile);
                }
                catch { }
                if (string.IsNullOrEmpty(target)) return;
                if (!File.Exists(target) && !Directory.Exists(target)) return;
                LogLine("open file: " + target);
                Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
            }
            catch (Exception ex)
            {
                LogLine("open file failed: " + ex.Message);
            }
        }

        private static bool SignalExistingInstance()
        {
            try
            {
                using (EventWaitHandle ev = EventWaitHandle.OpenExisting("FileScope_ShowUI_v1"))
                {
                    ev.Set();
                    LogLine("signaled existing instance to show window");
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void BeginNavigateWhenReady()
        {
            if (navigationWaitStarted) return;
            navigationWaitStarted = true;
            var thread = new Thread(delegate()
            {
                try
                {
                    string url = WaitForUrl(30000);
                    if (url == null)
                    {
                        LogLine("server ready wait timeout");
                        MessageBox.Show(
                            "FileScope 后台服务启动超时。\r\n\r\n请查看日志：\r\n" + Path.Combine(logDir, "server.log"),
                            "FileScope",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Warning
                        );
                        return;
                    }
                    appUrl = url;
                    for (int i = 0; i < 80; i++)
                    {
                        Form form = mainForm;
                        if (form != null && form.IsHandleCreated) break;
                        Thread.Sleep(100);
                    }
                    Form target = mainForm;
                    if (target != null && target.IsHandleCreated)
                    {
                        WebViewForm webForm = target as WebViewForm;
                        string navigationUrl = url;
                        if (webForm != null && webForm.IsInMiniMode)
                        {
                            navigationUrl = navigationUrl.TrimEnd('/') + "/mini.html";
                        }
                        try
                        {
                            target.BeginInvoke(new Action(delegate
                            {
                                if (!target.IsDisposed) ((WebViewForm)target).Navigate(navigationUrl);
                            }));
                        }
                        catch { }
                    }
                }
                finally
                {
                    navigationWaitStarted = false;
                }
            });
            thread.IsBackground = true;
            thread.Start();
        }

        private static void ShowMainWindow()
        {
            Form form = mainForm;
            if (form == null || form.IsDisposed)
            {
                form = new WebViewForm(webViewDataDir);
                mainForm = form;
                form.ShowInTaskbar = true;
                form.Show();
                form.Activate();
            }
            else
            {
                WebViewForm webForm = form as WebViewForm;
                if (webForm != null) webForm.EnsureNormalMode();
                form.ShowInTaskbar = true;
                form.Show();
                if (form.WindowState == FormWindowState.Minimized)
                {
                    form.WindowState = FormWindowState.Normal;
                }
                form.Activate();
            }

            if (server == null || server.HasExited)
            {
                try
                {
                    StartServer();
                }
                catch (Exception ex)
                {
                    MessageBox.Show("重启后台服务失败：" + ex.Message, "FileScope", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                BeginNavigateWhenReady();
                string pending = ResolveRunningUrl();
                if (pending != null) ((WebViewForm)form).Navigate(pending);
                else ((WebViewForm)form).ShowLoading();
                return;
            }

            string url = ResolveRunningUrl();
            if (url != null)
            {
                appUrl = url;
                ((WebViewForm)form).Navigate(url);
            }
            else
            {
                ((WebViewForm)form).ShowLoading();
                BeginNavigateWhenReady();
            }
        }

        internal static void NotifyHiddenToTray()
        {
            if (tray == null) return;
            try
            {
                tray.ShowBalloonTip(
                    1800,
                    "FileScope",
                    "已最小化到系统托盘，双击彩色图标可重新打开。",
                    ToolTipIcon.Info
                );
            }
            catch { }
        }

        internal static void RequestExit()
        {
            if (shuttingDown) return;
            shuttingDown = true;
            LogLine("exit requested");
            try
            {
                if (mainForm != null && !mainForm.IsDisposed)
                {
                    mainForm.Hide();
                    mainForm.ShowInTaskbar = false;
                }
            }
            catch { }
            try
            {
                if (showTimer != null) showTimer.Stop();
                if (openTimer != null) openTimer.Stop();
            }
            catch { }
            try
            {
                if (tray != null) tray.Visible = false;
            }
            catch { }
            StopServerFast();
            Application.Exit();
            var watchdog = new Thread(delegate()
            {
                Thread.Sleep(1200);
                Environment.Exit(0);
            });
            watchdog.IsBackground = true;
            watchdog.Start();
        }

        private static void ExitApplication()
        {
            RequestExit();
        }

        private static void OpenExistingInstance()
        {
            string url = ResolveRunningUrl();
            if (url == null)
            {
                MessageBox.Show(
                    "FileScope 已经在后台运行，但界面还没有准备好。\r\n\r\n请稍等几秒，或右键系统托盘里的 FileScope 图标 →「打开界面」。",
                    "FileScope",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information
                );
                return;
            }
            appUrl = url;
            MessageBox.Show(
                "FileScope 已经在后台运行。\r\n\r\n点击确定后打开界面；如果没有反应，请访问：\r\n" + url,
                "FileScope",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information
            );
            TryOpenUrl(url);
        }

        internal static void LogMessage(string message)
        {
            LogLine(message);
        }

        private static void LogLine(string line)
        {
            if (line == null) return;
            try
            {
                string file = Path.Combine(logDir, "server.log");
                var info = new FileInfo(file);
                if (info.Exists && info.Length > 2 * 1024 * 1024)
                {
                    File.Delete(file);
                }
                lock (logLock)
                {
                    File.AppendAllText(
                        file,
                        DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + line + Environment.NewLine
                    );
                }
            }
            catch { }
        }

        private static void BuildTray()
        {
            tray = new NotifyIcon();
            try
            {
                tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch
            {
                tray.Icon = SystemIcons.Application;
            }
            tray.Text = "FileScope · 磁盘文件实时监控";
            tray.Visible = true;

            trayMenu = new ContextMenuStrip();
            var openItem = new ToolStripMenuItem("打开界面");
            openItem.Click += delegate { OpenUi(true); };

            autoItem = new ToolStripMenuItem("开机自启");
            autoItem.Click += delegate { ToggleAutostartFromTray(); };

            var restartItem = new ToolStripMenuItem("重启后台服务");
            restartItem.Click += delegate
            {
                try
                {
                    StopServer();
                    StartServer();
                    ShowMainWindow();
                    BeginNavigateWhenReady();
                }
                catch (Exception ex)
                {
                    MessageBox.Show("重启失败：" + ex.Message, "FileScope", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            };

            var browserItem = new ToolStripMenuItem("在浏览器中打开");
            browserItem.Click += delegate
            {
                string url = ResolveRunningUrl();
                if (url != null) TryOpenUrl(url);
            };

            var logItem = new ToolStripMenuItem("打开日志目录");
            logItem.Click += delegate
            {
                try { Process.Start("explorer.exe", logDir); }
                catch { }
            };

            var exitItem = new ToolStripMenuItem("退出 FileScope");
            exitItem.Click += delegate { ExitApplication(); };

            trayMenu.Items.Add(openItem);
            trayMenu.Items.Add(autoItem);
            trayMenu.Items.Add(restartItem);
            trayMenu.Items.Add(browserItem);
            trayMenu.Items.Add(logItem);
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add(exitItem);

            trayMenu.Opening += delegate
            {
                if (autoItem != null) autoItem.Checked = IsAutostartEnabled();
            };

            tray.ContextMenuStrip = trayMenu;
            tray.DoubleClick += delegate { OpenUi(true); };
            tray.ShowBalloonTip(
                3000,
                "FileScope",
                isAutoStart ? "已在小窗启动，正在建立文件索引。" : "正在启动，界面窗口马上出现。",
                ToolTipIcon.Info
            );
        }

        private static void OpenUi(bool allowStart)
        {
            try
            {
                if (allowStart && (server == null || server.HasExited))
                {
                    StartServer();
                    ShowMainWindow();
                    BeginNavigateWhenReady();
                    return;
                }
                ShowMainWindow();
            }
            catch (Exception ex)
            {
                MessageBox.Show("无法打开界面：" + ex.Message, "FileScope", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        private static bool IsAutostartEnabled()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKey, false))
                {
                    return key != null && key.GetValue(RunName) != null;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void SetAutostart(bool enabled)
        {
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKey, true))
            {
                if (key == null) throw new InvalidOperationException("无法打开启动项注册表");
                if (enabled)
                {
                    key.SetValue(RunName, "\"" + Application.ExecutablePath + "\" --autostart");
                }
                else
                {
                    key.DeleteValue(RunName, false);
                }
            }
        }

        internal static string ReadStartupMiniPosition()
        {
            try
            {
                string file = Path.Combine(dataDir, "autostart-position.txt");
                if (File.Exists(file))
                {
                    string value = File.ReadAllText(file).Trim().ToLowerInvariant();
                    if (value == "top-left" || value == "top-right") return value;
                }
            }
            catch { }
            return "top-right";
        }

        private static void ToggleAutostartFromTray()
        {
            try
            {
                bool next = !IsAutostartEnabled();
                SetAutostart(next);
                if (autoItem != null) autoItem.Checked = next;
                tray.ShowBalloonTip(
                    2500,
                    "FileScope",
                    next ? "已开启开机自启（登录后以小窗启动）" : "已关闭开机自启",
                    ToolTipIcon.Info
                );
            }
            catch (Exception ex)
            {
                MessageBox.Show("设置开机自启失败：" + ex.Message, "FileScope", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        private static void StopServer()
        {
            StopServerFast();
        }

        private static void StopServerFast()
        {
            Process proc = server;
            server = null;
            if (proc == null) return;
            try
            {
                if (!proc.HasExited)
                {
                    proc.Kill();
                    proc.WaitForExit(500);
                }
            }
            catch { }
            try
            {
                proc.Dispose();
            }
            catch { }
        }

        private static void Shutdown()
        {
            shuttingDown = true;
            try
            {
                if (showTimer != null)
                {
                    showTimer.Stop();
                    showTimer.Dispose();
                    showTimer = null;
                }
                if (openTimer != null)
                {
                    openTimer.Stop();
                    openTimer.Dispose();
                    openTimer = null;
                }
            }
            catch { }
            try
            {
                if (showEvent != null)
                {
                    showEvent.Close();
                    showEvent = null;
                }
            }
            catch { }
            StopServer();
            if (tray != null)
            {
                tray.Visible = false;
                tray.Dispose();
                tray = null;
            }
            try
            {
                if (mainForm != null && !mainForm.IsDisposed)
                {
                    mainForm.Dispose();
                    mainForm = null;
                }
            }
            catch { }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool SetDllDirectory(string lpPathName);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern int SHParseDisplayName(string pszName, IntPtr pbc, out IntPtr ppidl, uint sfgaoIn, out uint psfgaoOut);

        [DllImport("shell32.dll")]
        private static extern int SHOpenFolderAndSelectItems(IntPtr pidlFolder, uint cidl, IntPtr[] apidl, uint dwFlags);

        [DllImport("shell32.dll")]
        private static extern void ILFree(IntPtr pidl);
    }

    internal sealed class TrayContext : ApplicationContext
    {
        protected override void ExitThreadCore()
        {
            base.ExitThreadCore();
        }
    }
}
