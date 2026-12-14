using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace ChatCollector
{
    internal static class Paths
    {
        public static string ExeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        public static string Root = Path.GetFullPath(Path.Combine(ExeDir, "..", ".."));       // chat-memory
        public static string Workspace = Path.GetFullPath(Path.Combine(Root, ".."));
        public static string Archive = Path.Combine(Root, "archive");
        public static string Tokens = Path.Combine(Archive, "tokens.json");
        public static string KeysJson = Path.Combine(Archive, "keys.json");
        public static string AccountsJson = Path.Combine(Archive, "accounts.json");
        public static string QqAuto = Path.Combine(Root, "tools", "qqdirect", "auto.mjs");
        public static string BridgeJs = Path.Combine(Root, "tools", "bridge.mjs");
        public static string ConnectJs = Path.Combine(Root, "tools", "tray", "connect.mjs");
        public static string RegisterJs = Path.Combine(Root, "tools", "tray", "register.mjs");
        public static string HookPs1 = Path.Combine(Root, "tools", "hook", "wxhook.ps1");
        public static string VerifyJs = Path.Combine(Root, "tools", "hook", "test", "verify_key.mjs");
        public static string QqCapturePs1 = Path.Combine(Root, "tools", "qqkey", "capture-hook.ps1");
        public static string WeflowExe = Path.Combine(Root, "tools", "weflow-server", "weflow-server.exe");
        public static string QqflowExe = Path.Combine(Root, "tools", "qqflow", "qqflow-server.exe");
        public static int WeflowPort = 5036;
        public static int QqflowPort = 5037;
        public static string AppConfig = Path.Combine(Archive, "app.json");
    }

    internal class AppSettings
    {
        public int weflowPort = 5036;
        public int qqflowPort = 5037;
    }

    internal class Config
    {
        public string weflow = "";
        public string qqflow = "";
        public string wechatWxid = "";
        public string wechatDbRoot = "";
        public string qq = "";
        public string qqDb = "";
    }

    internal static class Svc
    {
        public static Config LoadConfig()
        {
            try
            {
                var json = File.ReadAllText(Paths.Tokens).TrimStart('\uFEFF');
                var ser = new JavaScriptSerializer();
                var d = ser.Deserialize<Dictionary<string, object>>(json);
                var c = new Config();
                if (d == null) return c;
                c.weflow = Get(d, "weflow");
                c.qqflow = Get(d, "qqflow");
                c.wechatWxid = Get(d, "wechatWxid");
                c.wechatDbRoot = Get(d, "wechatDbRoot");
                c.qq = Get(d, "qq");
                c.qqDb = Get(d, "qqDb");
                return c;
            }
            catch { return new Config(); }
        }

        private static string Get(Dictionary<string, object> d, string k)
        {
            object v;
            return d.TryGetValue(k, out v) && v != null ? v.ToString() : "";
        }

        public static AppSettings LoadApp()
        {
            var s = new AppSettings();
            try
            {
                if (File.Exists(Paths.AppConfig))
                {
                    var d = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(Paths.AppConfig).TrimStart('\uFEFF'));
                    if (d != null)
                    {
                        object v;
                        if (d.TryGetValue("weflowPort", out v)) s.weflowPort = Convert.ToInt32(v);
                        if (d.TryGetValue("qqflowPort", out v)) s.qqflowPort = Convert.ToInt32(v);
                    }
                }
            }
            catch { }
            if (s.weflowPort < 1 || s.weflowPort > 65535) s.weflowPort = 5036;
            if (s.qqflowPort < 1 || s.qqflowPort > 65535) s.qqflowPort = 5037;
            Paths.WeflowPort = s.weflowPort;
            Paths.QqflowPort = s.qqflowPort;
            return s;
        }

        public static void SaveApp(AppSettings s)
        {
            try
            {
                Paths.WeflowPort = s.weflowPort;
                Paths.QqflowPort = s.qqflowPort;
                var json = new JavaScriptSerializer().Serialize(new Dictionary<string, object>
                {
                    { "weflowPort", s.weflowPort },
                    { "qqflowPort", s.qqflowPort }
                });
                File.WriteAllText(Paths.AppConfig, json);
            }
            catch { }
        }

        public static bool PortOpen(int port)
        {
            try
            {
                using (var c = new TcpClient())
                {
                    var ar = c.BeginConnect("127.0.0.1", port, null, null);
                    if (!ar.AsyncWaitHandle.WaitOne(300)) return false;
                    c.EndConnect(ar);
                    return true;
                }
            }
            catch { return false; }
        }

        public static bool StartExe(string exe, int port)
        {
            if (PortOpen(port)) return true;
            if (!File.Exists(exe)) return false;
            var psi = new ProcessStartInfo(exe, "--port " + port + " --host 127.0.0.1 --log info");
            psi.WorkingDirectory = Path.GetDirectoryName(exe);
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            try { Process.Start(psi); } catch { return false; }
            for (int i = 0; i < 60; i++)
            {
                Thread.Sleep(250);
                if (PortOpen(port)) return true;
            }
            return false;
        }

        public static bool StopByPort(int port)
        {
            try
            {
                var lines = Run("netstat.exe", "-ano", 5000).Split('\n');
                var pids = new HashSet<int>();
                foreach (var l in lines)
                {
                    if (l.Contains(":" + port) && l.Contains("LISTENING"))
                    {
                        var parts = l.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                        int pid;
                        if (parts.Length >= 5 && int.TryParse(parts[parts.Length - 1], out pid)) pids.Add(pid);
                    }
                }
                foreach (var pid in pids)
                {
                    try { Process.GetProcessById(pid).Kill(); } catch { }
                }
                Thread.Sleep(400);
                return !PortOpen(port);
            }
            catch { return false; }
        }


        /// <summary>定时刷新：让采集器重新索引 + 拉新消息，并增量更新 QQ 直读索引。</summary>
        public static void Refresh()
        {
            var log = new StringBuilder();
            try
            {
                var t = LoadConfig();
                log.AppendLine(DateTime.Now.ToString("HH:mm:ss") + " refresh start");
                // 保证两个桥接在线（进程可能被系统/用户结束）
                try
                {
                    StartNode(Paths.BridgeJs, "--platform wechat --port 5034", 5034);
                    StartNode(Paths.BridgeJs, "--platform qq --port 5035", 5035);
                }
                catch { }
                var r1 = HttpJson("POST", "http://127.0.0.1:" + Paths.WeflowPort + "/api/v1/sync", t.weflow, "{}", 120000);
                log.AppendLine("weflow sync: " + r1);
                var r2 = HttpJson("POST", "http://127.0.0.1:" + Paths.QqflowPort + "/api/v1/sync", t.qqflow, "{}", 120000);
                log.AppendLine("qqflow sync: " + r2);
                if (File.Exists(Paths.QqAuto))
                {
                    var psi = new ProcessStartInfo("node.exe", "\"" + Paths.QqAuto + "\"");
                    psi.WorkingDirectory = Paths.Root;
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.RedirectStandardOutput = true;
                    psi.RedirectStandardError = true;
                    var p = Process.Start(psi);
                    if (p != null)
                    {
                        var outp = p.StandardOutput.ReadToEnd();
                        p.WaitForExit(600000);
                        log.AppendLine("qq auto: " + outp.Trim());
                    }
                }
            }
            catch (Exception ex) { log.AppendLine("EX " + ex.Message); }
            try
            {
                var d = Path.Combine(Paths.Root, ".tmp");
                Directory.CreateDirectory(d);
                File.AppendAllText(Path.Combine(d, "refresh.log"), log + "\r\n");
            }
            catch { }
        }

        public static string HttpJson(string method, string url, string token, string body, int timeoutMs)
        {
            try
            {
                var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(url);
                req.Method = method;
                req.Timeout = timeoutMs;
                req.ContentType = "application/json";
                if (!string.IsNullOrEmpty(token)) req.Headers["Authorization"] = "Bearer " + token;
                if (body != null)
                {
                    var bytes = Encoding.UTF8.GetBytes(body);
                    req.ContentLength = bytes.Length;
                    using (var s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
                }
                using (var resp = (System.Net.HttpWebResponse)req.GetResponse())
                using (var reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    return reader.ReadToEnd();
            }
            catch (System.Net.WebException we)
            {
                try
                {
                    using (var resp = we.Response)
                    using (var reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                        return reader.ReadToEnd();
                }
                catch { return "[error] " + we.Message; }
            }
            catch (Exception ex) { return "[error] " + ex.Message; }
        }


        /// <summary>后台启动 node 脚本（不等待退出）。</summary>
        public static bool StartNode(string script, string args, int checkPort = 0)
        {
            try
            {
                if (checkPort > 0 && PortOpen(checkPort)) return true;
                var psi = new ProcessStartInfo("node.exe", string.Format("\"{0}\" {1}", script, args));
                psi.WorkingDirectory = Paths.Root;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = false;
                psi.RedirectStandardError = false;
                Process.Start(psi);
                return true;
            }
            catch { return false; }
        }

        public static string RegisterQq(int port, string token, string qq, string key, string dbPath)
        {
            try { HttpJson("DELETE", string.Format("http://127.0.0.1:{0}/api/v1/accounts/{1}", port, qq), token, null, 15000); } catch { }
            var body = new JavaScriptSerializer().Serialize(new Dictionary<string, object>
            {
                { "qq", qq }, { "key", key }, { "db_path", dbPath }
            });
            return HttpJson("POST", string.Format("http://127.0.0.1:{0}/api/v1/accounts", port), token, body, 60000);
        }


        /// <summary>启动时自动把已保存的密钥注册到采集器，保证打开即可用（不依赖抓取）。</summary>
        public static void AutoRegisterKeys()
        {
            try
            {
                var log = new StringBuilder();
                var tok = LoadConfig();
                if (!string.IsNullOrEmpty(tok.wechatWxid) && Directory.Exists(Path.Combine(tok.wechatDbRoot)))
                {
                    var key = "";
                    try
                    {
                        var keys = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(Paths.KeysJson));
                        if (keys.ContainsKey("key")) key = Convert.ToString(keys["key"]);
                    }
                    catch { }
                    if (!string.IsNullOrEmpty(key))
                    {
                        var r = Node(string.Format("\"{0}\" wechat --key {1} --db-root \"{2}\" --wxid {3} --port {4}",
                            Paths.ConnectJs, key, tok.wechatDbRoot, tok.wechatWxid, Paths.WeflowPort), 120000);
                        log.AppendLine("wechat: " + r);
                    }
                }
                var qqKey = "";
                try { if (File.Exists(Path.Combine(Paths.Archive, "qq-key.txt"))) qqKey = File.ReadAllText(Path.Combine(Paths.Archive, "qq-key.txt")).Trim(); } catch { }
                if (!string.IsNullOrEmpty(qqKey) && File.Exists(tok.qqDb))
                {
                    var r2 = RegisterQq(Paths.QqflowPort, tok.qqflow, tok.qq, qqKey, tok.qqDb);
                    log.AppendLine("qq: " + r2);
                }
                File.WriteAllText(Path.Combine(Paths.Root, ".tmp", "autoreg.log"), log.ToString());
            }
            catch (Exception ex)
            {
                try { File.WriteAllText(Path.Combine(Paths.Root, ".tmp", "autoreg.log"), "EX " + ex); } catch { }
            }
        }

        public static string Run(string file, string args, int timeoutMs)
        {
            try
            {
                var psi = new ProcessStartInfo(file, args);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.StandardOutputEncoding = Encoding.Default;
                psi.StandardErrorEncoding = Encoding.Default;
                // 子进程临时目录指到工作区，避免 %TEMP% 权限/占用问题
                try
                {
                    var procTmp = Path.Combine(Paths.Root, ".tmp", "proc");
                    Directory.CreateDirectory(procTmp);
                    psi.EnvironmentVariables["TEMP"] = procTmp;
                    psi.EnvironmentVariables["TMP"] = procTmp;
                }
                catch { }
                using (var p = Process.Start(psi))
                {
                    var outText = p.StandardOutput.ReadToEndAsync();
                    var errText = p.StandardError.ReadToEndAsync();
                    if (!p.WaitForExit(timeoutMs))
                    {
                        try { p.Kill(); } catch { }
                        return "[timeout]";
                    }
                    return (outText.Result + errText.Result).Trim();
                }
            }
            catch (Exception ex) { return "[error] " + ex.Message; }
        }

        public static string Node(string args, int timeoutMs)
        {
            return Run("node.exe", args, timeoutMs);
        }

        public static string PowerShellFile(string script, string args, int timeoutMs)
        {
            return Run("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" " + args, timeoutMs);
        }

        public static string LastJsonLine(string text)
        {
            if (string.IsNullOrEmpty(text)) return "";
            var lines = text.Split('\n');
            for (int i = lines.Length - 1; i >= 0; i--)
            {
                var t = lines[i].Trim();
                if (t.StartsWith("{") && t.EndsWith("}") && t.Contains("\"ok\"")) return t;
            }
            return "";
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var argv = Environment.GetCommandLineArgs();
            if (argv.Any(a => a == "--test-gui-wx") || argv.Any(a => a == "--test-gui-qq"))
            {
                bool wx = argv.Any(a => a == "--test-gui-wx");
                var log = new StringBuilder();
                try
                {
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    var f = new MainForm();
                    f.Show();
                    Application.DoEvents();
                    log.AppendLine("form shown, controls=" + f.Controls.Count);
                    var flags = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic;
                    var method = f.GetType().GetMethod(wx ? "CaptureWeChat" : "CaptureQQ", flags);
                    log.AppendLine("method=" + (method == null ? "null" : method.Name));
                    if (method == null) { File.WriteAllText(Path.Combine(Paths.ExeDir, "gui-capture-test.log"), log.ToString()); return; }
                    method.Invoke(f, null);
                    var keyField = f.GetType().GetField(wx ? "_wxKey" : "_qqKey", flags);
                    log.AppendLine("keyField=" + (keyField == null ? "null" : keyField.Name));
                    string key = null;
                    var end = DateTime.UtcNow.AddSeconds(90);
                    while (DateTime.UtcNow < end)
                    {
                        Application.DoEvents();
                        if (keyField != null)
                        {
                            var box = keyField.GetValue(f);
                            if (box != null)
                            {
                                var fld = box.GetType().GetField("Box");
                                if (fld != null)
                                {
                                    var tb = fld.GetValue(box) as System.Windows.Forms.TextBox;
                                    if (tb != null && tb.Text.Length > 0) { key = tb.Text; break; }
                                }
                            }
                        }
                        System.Threading.Thread.Sleep(200);
                    }
                    var statusField = f.GetType().GetField(wx ? "_wxStatus" : "_qqStatus", flags);
                    var sl = statusField == null ? null : statusField.GetValue(f) as System.Windows.Forms.Label;
                    // 等注册流程真正结束（最多 40 秒）
                    var end2 = DateTime.UtcNow.AddSeconds(40);
                    while (DateTime.UtcNow < end2)
                    {
                        Application.DoEvents();
                        var t = sl == null ? "" : sl.Text;
                        if (t.Contains("注册成功") || t.Contains("注册失败") || t.Contains("连接成功") || t.Contains("连接失败")) break;
                        System.Threading.Thread.Sleep(300);
                    }
                    log.AppendLine("key=" + key);
                    log.AppendLine("status=" + (sl == null ? "(null)" : sl.Text));
                }
                catch (Exception ex) { log.AppendLine("EX " + ex); }
                File.WriteAllText(Path.Combine(Paths.ExeDir, "gui-capture-test.log"), log.ToString());
                return;
            }

            if (Environment.GetCommandLineArgs().Any(a => a == "--test-ui"))
            {
                try
                {
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    using (var f = new MainForm())
                    {
                        f.Show();
                        Application.DoEvents();
                        System.Threading.Thread.Sleep(1500);
                        Application.DoEvents();
                        File.WriteAllText(Path.Combine(Paths.ExeDir, "ui-test.log"), "UI OK " + f.ClientSize + " controls=" + f.Controls.Count);
                    }
                }
                catch (Exception ex)
                {
                    File.WriteAllText(Path.Combine(Paths.ExeDir, "ui-test.log"), "UI FAIL: " + ex);
                }
                return;
            }

            if (Environment.GetCommandLineArgs().Any(a => a == "--test-wx"))
            {
                var cfg0 = Svc.LoadConfig();
                var db = cfg0.wechatDbRoot;
                var log = new StringBuilder();
                log.AppendLine("db=" + db);
                var hex = WeChatHook.Capture(db, 20, m => log.AppendLine(m));
                log.AppendLine("hit=" + hex);
                File.WriteAllText(Path.Combine(Paths.ExeDir, "wx-test.log"), log.ToString());
                return;
            }

            if (Environment.GetCommandLineArgs().Any(a => a == "--test-hook"))
            {
                var cfg0 = Svc.LoadConfig();
                var log = new StringBuilder();
                var dbFile = cfg0.qqDb;
                var exe = QqKey.FindQqExe();
                log.AppendLine("exe=" + exe + " db=" + dbFile);
                var k = QqHook.CaptureHook(exe, dbFile, 180, m => { log.AppendLine(m); });
                log.AppendLine("key=" + k);
                bool ok = false;
                try { ok = k != null && QqKey.Validate(dbFile, k); } catch { }
                log.AppendLine("valid=" + ok);
                if (ok)
                {
                    var reg = Svc.RegisterQq(Paths.QqflowPort, cfg0.qqflow, cfg0.qq, k, dbFile);
                    log.AppendLine("reg=" + reg);
                }
                File.WriteAllText(Path.Combine(Paths.ExeDir, "hook-test.log"), log.ToString());
                return;
            }

            if (Environment.GetCommandLineArgs().Any(a => a == "--test-capture"))
            {
                var cfg = Svc.LoadConfig();
                var dbDir = Path.GetDirectoryName(cfg.qqDb);
                var args2 = string.Format("-Db \"{0}\" -Qq {1} -Port {2}", dbDir, cfg.qq, Paths.QqflowPort);
                var outp = Svc.PowerShellFile(Paths.QqCapturePs1, args2, 600000);
                var last = Svc.LastJsonLine(outp);
                File.WriteAllText(Path.Combine(Paths.ExeDir, "capture-test.log"),
                    "ARGS: " + args2 + "\r\n----OUT----\r\n" + outp + "\r\n----LAST----\r\n" + last + "\r\n");
                return;
            }

            Svc.LoadApp();
            bool silent = Environment.GetCommandLineArgs().Any(a => a == "--silent");
            bool show = !silent;
            Application.Run(new TrayContext(show));
        }
    }

    internal static class NativeMethods
    {
        public const int WM_APP_SHOW = 0x8001;
        public static readonly IntPtr HWND_BROADCAST = new IntPtr(0xffff);
        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        public static extern bool PostMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr FindWindow(string cls, string title);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int cmd);
    }
}
