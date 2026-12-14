using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace ChatCollector
{
    internal class TrayContext : ApplicationContext
    {
        private readonly NotifyIcon _tray;
        private MainForm _form;

        public TrayContext(bool showWindow)
        {
            var menu = new ContextMenuStrip();
            menu.BackColor = Palette.Card;
            menu.ForeColor = Palette.Text;
            menu.Items.Add("打开窗口", null, (s, e) => ShowForm());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("启动采集器", null, (s, e) => Run("正在启动采集器…", () => StartAll()));
            menu.Items.Add("停止采集器", null, (s, e) => Run("正在停止…", () => StopAll()));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出", null, (s, e) => ExitApp());

            var diag = new System.Text.StringBuilder();
            Action<string> T = (m) => { diag.AppendLine(DateTime.Now.ToString("HH:mm:ss.fff") + " " + m); };
            T("ctor start");
            try
            {
                _tray = new NotifyIcon();
                T("NotifyIcon created");
                var ic = LoadIcon();
                T("icon=" + (ic == null ? "null" : ic.Width + "x" + ic.Height));
                _tray.Icon = ic;
                T("icon assigned");
                _tray.Text = "Chat 采集器";
                _tray.Visible = true;
                T("visible=" + _tray.Visible);
                _tray.ContextMenuStrip = menu;
                _tray.DoubleClick += (s, e) => ShowForm();
                T("tray ready");
            }
            catch (Exception ex)
            {
                T("TRAY FAIL " + ex.GetType().Name + " " + ex.Message);
            }
            try
            {
                var logDir = Path.Combine(Paths.Root, ".tmp");
                Directory.CreateDirectory(logDir);
                File.WriteAllText(Path.Combine(logDir, "tray-diag.log"), diag.ToString());
            }
            catch { }

            // 定时刷新：采集器重新索引 + QQ 直读增量
            try
            {
                var refreshTimer = new System.Threading.Timer(_ =>
                {
                    try { Svc.Refresh(); } catch { }
                }, null, TimeSpan.FromSeconds(60), TimeSpan.FromMinutes(5));
            }
            catch { }

            // 静默启动：只拉起采集器，不弹窗口；--show 时才打开窗口
            Task.Run(() => StartAll());
            if (showWindow) ShowForm();

            var showHook = new Thread(() =>
            {
                try
                {
                    var m = new Form();
                }
                catch { }
            });
            // 监听其它实例的唤醒消息
            var timer = new System.Windows.Forms.Timer();
            timer.Interval = 500;
            timer.Tick += (s, e) => { };
            timer.Start();
        }

        private static Icon LoadIcon()
        {
            try
            {
                var path = Path.Combine(Paths.ExeDir, "app.ico");
                if (File.Exists(path)) return new Icon(path, 32, 32);
            }
            catch { }
            try
            {
                var exe = Application.ExecutablePath;
                var ico = Icon.ExtractAssociatedIcon(exe);
                if (ico != null) return ico;
            }
            catch { }
            return SystemIcons.Application;
        }

        private void Run(string status, Action work)
        {
            _tray.ShowBalloonTip(800, "Chat 采集器", status, ToolTipIcon.Info);
            Task.Run(work);
        }

        private static void StartAll()
        {
            bool a = Svc.StartExe(Paths.WeflowExe, Paths.WeflowPort);
            bool b = Svc.StartExe(Paths.QqflowExe, Paths.QqflowPort);
            if (a) Register("wechat");
            if (b) Register("qq");
            try
            {
                Svc.StartNode(Paths.BridgeJs, "--platform wechat --port 5034", 5034);
                Svc.StartNode(Paths.BridgeJs, "--platform qq --port 5035", 5035);
            }
            catch { }
            System.Threading.Tasks.Task.Run(() =>
            {
                System.Threading.Thread.Sleep(4000);
                Svc.AutoRegisterKeys();
            });
        }

        private static void StopAll()
        {
            Svc.StopByPort(Paths.WeflowPort);
            Svc.StopByPort(Paths.QqflowPort);
        }

        private static void Register(string platform)
        {
            try { Svc.Node(string.Format("\"{0}\" {1} --weflow-port {2} --qqflow-port {3}", Paths.RegisterJs, platform, Paths.WeflowPort, Paths.QqflowPort), 120000); } catch { }
        }

        private void ShowForm()
        {
            if (_form == null || _form.IsDisposed)
            {
                _form = new MainForm();
            }
            _form.Show();
            _form.WindowState = FormWindowState.Normal;
            _form.Activate();
        }

        private void ExitApp()
        {
            _tray.Visible = false;
            if (_form != null) _form.Dispose();
            ExitThread();
        }
    }

    internal class MainForm : Form
    {
        private readonly Config _cfg = Svc.LoadConfig();
        private string _selectedWxid = "";
        private string _selectedQq = "";

        private Panel _pageWx, _pageQq;
        private RoundedPanel _cardWx;
        private Badge _wxReady, _wxCountBadge, _wxFmt;
        private RoundInput _wxPath, _wxKey;
        private FlowLayoutPanel _wxAccounts;
        private TextBox _wxNumHidden; // 记录选中的 wxid

        private RoundedPanel _cardQq;
        private Badge _qqReady, _qqCountBadge, _qqFmt;
        private RoundInput _qqPath, _qqKey, _qqNum;
        private FlowLayoutPanel _qqAccounts;

        private Label _status;
        private Label _wxStatus, _qqStatus;

        private RoundInput _wfPortInput, _qqPortInput;

        private Badge _portBadge;
        private Button _tabWx, _tabQq;

        public MainForm()
        {
            Text = "Chat 采集器";
            ClientSize = new Size(1060, 800);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            BackColor = Palette.Bg;
            ForeColor = Palette.Text;
            Font = Palette.FontBase;
            try { Icon = new Icon(Path.Combine(Paths.ExeDir, "app.ico")); } catch { }

            Svc.LoadApp();

            Build();
            LoadFromConfig();
            ScanWeChat();
            ScanQQ();
            UpdateBadges();
            UpdatePortBadge();
        }

        private void Build()
        {
            var title = new Label();
            title.Text = "微信";
            title.Font = Palette.FontTitle;
            title.ForeColor = Palette.Text;
            title.Location = new Point(34, 20);
            title.AutoSize = true;
            Controls.Add(title);

            var sub = new Label();
            sub.Text = "目录、账号与解密密钥";
            sub.Font = Palette.FontSub;
            sub.ForeColor = Palette.Dim;
            sub.Location = new Point(36, 60);
            sub.AutoSize = true;
            Controls.Add(sub);

            _tabWx = RoundedButton.Outline("微信", 74, 32);
            _tabWx.Location = new Point(860, 28);
            _tabWx.BackColor = Palette.Card;
            _tabWx.Click += (s, e) => { _pageWx.Visible = true; _pageQq.Visible = false; _tabWx.BackColor = Palette.Card; _tabQq.BackColor = Palette.Bg; };
            Controls.Add(_tabWx);

            _tabQq = RoundedButton.Outline("QQ", 74, 32);
            _tabQq.Location = new Point(944, 28);
            _tabQq.BackColor = Palette.Bg;
            _tabQq.Click += (s, e) => { _pageWx.Visible = false; _pageQq.Visible = true; _tabQq.BackColor = Palette.Card; _tabWx.BackColor = Palette.Bg; };
            Controls.Add(_tabQq);

            _pageWx = new Panel();
            _pageWx.Location = new Point(28, 100);
            _pageWx.Size = new Size(1004, 560);
            _pageWx.BackColor = Palette.Bg;
            Controls.Add(_pageWx);

            _pageQq = new Panel();
            _pageQq.Location = new Point(28, 100);
            _pageQq.Size = new Size(1004, 560);
            _pageQq.BackColor = Palette.Bg;
            _pageQq.Visible = false;
            Controls.Add(_pageQq);

            BuildWeChat();
            BuildQQ();

            var portLabel = new Label();
            portLabel.Text = "采集器端口";
            portLabel.ForeColor = Palette.Dim;
            portLabel.Font = Palette.FontSmall;
            portLabel.Location = new Point(36, 648);
            portLabel.AutoSize = true;
            Controls.Add(portLabel);

            _wfPortInput = new RoundInput();
            _wfPortInput.Location = new Point(110, 642);
            _wfPortInput.Size = new Size(86, 32);
            Controls.Add(_wfPortInput);

            var wfTag = new Label();
            wfTag.Text = "weflow";
            wfTag.ForeColor = Palette.Dim;
            wfTag.Font = Palette.FontSmall;
            wfTag.Location = new Point(202, 648);
            wfTag.AutoSize = true;
            Controls.Add(wfTag);

            _qqPortInput = new RoundInput();
            _qqPortInput.Location = new Point(268, 642);
            _qqPortInput.Size = new Size(86, 32);
            Controls.Add(_qqPortInput);

            var qqTag = new Label();
            qqTag.Text = "qqflow";
            qqTag.ForeColor = Palette.Dim;
            qqTag.Font = Palette.FontSmall;
            qqTag.Location = new Point(360, 648);
            qqTag.AutoSize = true;
            Controls.Add(qqTag);

            var apply = RoundedButton.Outline("应用端口", 96, 32);
            apply.Location = new Point(420, 642);
            apply.Click += (s, e) => ApplyPorts();
            Controls.Add(apply);

            _portBadge = new Badge("未运行");
            _portBadge.Location = new Point(526, 645);
            _portBadge.Size = new Size(120, 24);
            Controls.Add(_portBadge);
            foreach (Control c in new Control[] { portLabel, _wfPortInput, wfTag, _qqPortInput, qqTag, apply, _portBadge }) c.BringToFront();

            // ChatLab 接入端口（桥接，只读展示）
            var clLabel = new Label();
            clLabel.Text = "ChatLab 接入";
            clLabel.ForeColor = Palette.Dim;
            clLabel.Font = Palette.FontSmall;
            clLabel.Location = new Point(36, 696);
            clLabel.AutoSize = true;
            Controls.Add(clLabel);

            var clWx = new Label();
            clWx.Text = "微信 5034";
            clWx.ForeColor = Palette.Green;
            clWx.Font = Palette.FontSmall;
            clWx.Location = new Point(150, 696);
            clWx.AutoSize = true;
            Controls.Add(clWx);

            var clQq = new Label();
            clQq.Text = "QQ 5035";
            clQq.ForeColor = Palette.Green;
            clQq.Font = Palette.FontSmall;
            clQq.Location = new Point(255, 696);
            clQq.AutoSize = true;
            Controls.Add(clQq);

            var clHint = new Label();
            clHint.Text = "（ChatLab 数据源填这两个端口，令牌随意）";
            clHint.ForeColor = Palette.Dim;
            clHint.Font = Palette.FontSmall;
            clHint.Location = new Point(360, 696);
            clHint.AutoSize = true;
            Controls.Add(clHint);
            foreach (Control c in new Control[] { clLabel, clWx, clQq, clHint }) c.BringToFront();

            _status = new Label();
            _status.Text = "就绪";
            _status.ForeColor = Palette.Dim;
            _status.Font = Palette.FontSmall;
            _status.Location = new Point(36, 742);
            _status.Size = new Size(1000, 22);
            Controls.Add(_status);
            _status.BringToFront();
        }

        private RoundedPanel Section(Panel parent, int x, int y, int w, int h, string number, string heading, out Badge badge, string badgeText)
        {
            var card = new RoundedPanel();
            card.Location = new Point(x, y);
            card.Size = new Size(w, h);
            card.Radius = 12;
            card.FillColor = Palette.Card2;
            card.BorderColor = Palette.Border;
            parent.Controls.Add(card);

            var num = new Label();
            num.Text = number;
            num.TextAlign = ContentAlignment.MiddleCenter;
            num.Font = Palette.FontSmall;
            num.ForeColor = Palette.Dim;
            num.BackColor = Palette.Card;
            num.Location = new Point(14, 13);
            num.Size = new Size(22, 22);
            card.Controls.Add(num);

            var t = new Label();
            t.Text = heading;
            t.Font = Palette.FontBold;
            t.ForeColor = Palette.Text;
            t.Location = new Point(46, 13);
            t.AutoSize = true;
            card.Controls.Add(t);

            badge = new Badge(badgeText);
            badge.Location = new Point(w - 108, 11);
            card.Controls.Add(badge);
            return card;
        }

        private static Label Caption(string text)
        {
            var l = new Label();
            l.Text = text;
            l.ForeColor = Palette.Dim;
            l.Font = Palette.FontSmall;
            l.AutoSize = true;
            return l;
        }

        // ---------------- 微信页 ----------------
        private void BuildWeChat()
        {
            var outer = new RoundedPanel();
            outer.Location = new Point(0, 0);
            outer.Size = new Size(1004, 560);
            outer.Radius = 16;
            _pageWx.Controls.Add(outer);

            Badge ready, count, fmt;
            var s1 = Section(outer, 18, 18, 600, 186, "1", "微信聊天记录数据位置", out ready, "未就绪");
            _wxReady = ready;

            var cap = Caption("微信数据文件夹");
            cap.Location = new Point(22, 48);
            s1.Controls.Add(cap);

            _wxPath = new RoundInput();
            _wxPath.Location = new Point(22, 72);
            _wxPath.Size = new Size(420, 36);
            s1.Controls.Add(_wxPath);

            var browse = RoundedButton.Outline("浏 览", 96, 36);
            browse.Location = new Point(454, 72);
            browse.Click += (s, e) => BrowseDir(_wxPath);
            s1.Controls.Add(browse);

            var scan = RoundedButton.Outline("自动扫描", 100, 32);
            scan.Location = new Point(22, 126);
            scan.Click += (s, e) => ScanWeChat();
            s1.Controls.Add(scan);

            var refresh = RoundedButton.Outline("刷新账号", 100, 32);
            refresh.Location = new Point(132, 126);
            refresh.Click += (s, e) => ScanWeChat();
            s1.Controls.Add(refresh);

            var s2 = Section(outer, 630, 18, 356, 186, "2", "选择微信账号", out count, "0 个");
            _wxCountBadge = count;

            _wxAccounts = new FlowLayoutPanel();
            _wxAccounts.Location = new Point(16, 46);
            _wxAccounts.Size = new Size(324, 128);
            _wxAccounts.BackColor = Palette.Card2;
            _wxAccounts.AutoScroll = true;
            s2.Controls.Add(_wxAccounts);

            var s3 = Section(outer, 18, 216, 968, 160, "3", "解密密钥", out fmt, "未填写");
            _wxFmt = fmt;

            var kcap = Caption("数据库密钥（64 位十六进制）");
            kcap.Location = new Point(22, 48);
            s3.Controls.Add(kcap);

            _wxKey = new RoundInput(true);
            _wxKey.Location = new Point(22, 72);
            _wxKey.Size = new Size(760, 36);
            s3.Controls.Add(_wxKey);

            var eye = RoundedButton.Outline("显示", 74, 36);
            eye.Location = new Point(794, 72);
            eye.Click += (s, e) => { _wxKey.Box.UseSystemPasswordChar = !_wxKey.Box.UseSystemPasswordChar; };
            s3.Controls.Add(eye);

            var verify = RoundedButton.Outline("验证密钥", 100, 34);
            verify.Location = new Point(22, 118);
            verify.Click += (s, e) => VerifyWeChat();
            s3.Controls.Add(verify);

            var extract = RoundedButton.Outline("提取密钥", 100, 34);
            extract.Location = new Point(132, 118);
            extract.Click += (s, e) => CaptureWeChat();
            s3.Controls.Add(extract);

            var connect = RoundedButton.Primary("确认密钥并连接", 160, 34);
            connect.Location = new Point(242, 118);
            connect.Click += (s, e) => ConnectWeChat();
            s3.Controls.Add(connect);

            _wxStatus = new Label();
            _wxStatus.Text = "";
            _wxStatus.ForeColor = Palette.Dim;
            _wxStatus.Font = Palette.FontSmall;
            _wxStatus.Location = new Point(36, 520);
            _wxStatus.Size = new Size(920, 22);
            outer.Controls.Add(_wxStatus);

            var help = new Label();
            help.Text = "▼ 如何获取密钥？";
            help.ForeColor = Palette.Dim;
            help.Font = Palette.FontSmall;
            help.Location = new Point(36, 396);
            help.AutoSize = true;
            help.Cursor = Cursors.Hand;
            outer.Controls.Add(help);

            var helpBody = new Label();
            helpBody.Text = "1  微信「设置 → 通用」关闭自动登录，退出当前登录\r\n2  点「提取密钥」，状态变成「已就绪」后等待登录\r\n3  手机扫码登录，登录瞬间自动捕获并填入\r\n4  也可以直接粘贴已有的 64 位十六进制密钥";
            helpBody.ForeColor = Palette.Dim;
            helpBody.Font = Palette.FontSmall;
            helpBody.Location = new Point(36, 420);
            helpBody.Size = new Size(940, 120);
            helpBody.Visible = false;
            outer.Controls.Add(helpBody);
            help.Click += (s, e) => { helpBody.Visible = !helpBody.Visible; help.Text = helpBody.Visible ? "▲ 如何获取密钥？" : "▼ 如何获取密钥？"; };

            _wxKey.Box.TextChanged += (s, e) => UpdateBadges();
        }

        // ---------------- QQ 页 ----------------
        private void BuildQQ()
        {
            var outer = new RoundedPanel();
            outer.Location = new Point(0, 0);
            outer.Size = new Size(1004, 560);
            outer.Radius = 16;
            _pageQq.Controls.Add(outer);

            Badge ready, count, fmt;
            var s1 = Section(outer, 18, 18, 600, 186, "1", "QQ 数据目录", out ready, "未就绪");
            _qqReady = ready;

            var cap = Caption("nt_db 目录（含 nt_msg.db）");
            cap.Location = new Point(22, 48);
            s1.Controls.Add(cap);

            _qqPath = new RoundInput();
            _qqPath.Location = new Point(22, 72);
            _qqPath.Size = new Size(420, 36);
            s1.Controls.Add(_qqPath);

            var browse = RoundedButton.Outline("浏 览", 96, 36);
            browse.Location = new Point(454, 72);
            browse.Click += (s, e) => BrowseDir(_qqPath);
            s1.Controls.Add(browse);

            var scan = RoundedButton.Outline("自动扫描", 100, 32);
            scan.Location = new Point(22, 126);
            scan.Click += (s, e) => ScanQQ();
            s1.Controls.Add(scan);

            var refresh = RoundedButton.Outline("刷新账号", 100, 32);
            refresh.Location = new Point(132, 126);
            refresh.Click += (s, e) => ScanQQ();
            s1.Controls.Add(refresh);

            var s2 = Section(outer, 630, 18, 356, 186, "2", "选择 QQ 账号", out count, "0 个");
            _qqCountBadge = count;

            _qqAccounts = new FlowLayoutPanel();
            _qqAccounts.Location = new Point(16, 46);
            _qqAccounts.Size = new Size(324, 128);
            _qqAccounts.BackColor = Palette.Card2;
            _qqAccounts.AutoScroll = true;
            s2.Controls.Add(_qqAccounts);

            _qqNum = new RoundInput();
            _qqNum.Visible = false;
            outer.Controls.Add(_qqNum);

            var s3 = Section(outer, 18, 216, 968, 160, "3", "解密密钥", out fmt, "未填写");
            _qqFmt = fmt;

            var kcap = Caption("数据库密钥（16 字节）");
            kcap.Location = new Point(22, 48);
            s3.Controls.Add(kcap);

            _qqKey = new RoundInput(true);
            _qqKey.Location = new Point(22, 72);
            _qqKey.Size = new Size(760, 36);
            s3.Controls.Add(_qqKey);

            var eye = RoundedButton.Outline("显示", 74, 36);
            eye.Location = new Point(794, 72);
            eye.Click += (s, e) => { _qqKey.Box.UseSystemPasswordChar = !_qqKey.Box.UseSystemPasswordChar; };
            s3.Controls.Add(eye);

            var grab = RoundedButton.Outline("提取密钥（需退出 QQ）", 190, 34);
            grab.Location = new Point(22, 118);
            grab.Click += (s, e) => CaptureQQ();
            s3.Controls.Add(grab);

            var connect = RoundedButton.Primary("确认密钥并连接", 160, 34);
            connect.Location = new Point(222, 118);
            connect.Click += (s, e) => ConnectQQ();
            s3.Controls.Add(connect);

            _qqStatus = new Label();
            _qqStatus.Text = "";
            _qqStatus.ForeColor = Palette.Dim;
            _qqStatus.Font = Palette.FontSmall;
            _qqStatus.Location = new Point(36, 520);
            _qqStatus.Size = new Size(920, 22);
            outer.Controls.Add(_qqStatus);

            var help = new Label();
            help.Text = "▼ 如何获取密钥？";
            help.ForeColor = Palette.Dim;
            help.Font = Palette.FontSmall;
            help.Location = new Point(36, 396);
            help.AutoSize = true;
            help.Cursor = Cursors.Hand;
            outer.Controls.Add(help);

            var helpBody = new Label();
            helpBody.Text = "1  完全退出 QQ（托盘 → 退出）\r\n2  点「提取密钥」：脚本静态分析 wrapper.node 并拉起调试器 QQ\r\n3  在弹出的 QQ 里登录，断点截获 16 字节密钥\r\n4  也可以直接粘贴已有的 16 字节密钥";
            helpBody.ForeColor = Palette.Dim;
            helpBody.Font = Palette.FontSmall;
            helpBody.Location = new Point(36, 420);
            helpBody.Size = new Size(940, 120);
            helpBody.Visible = false;
            outer.Controls.Add(helpBody);
            help.Click += (s, e) => { helpBody.Visible = !helpBody.Visible; help.Text = helpBody.Visible ? "▲ 如何获取密钥？" : "▼ 如何获取密钥？"; };

            _qqKey.Box.TextChanged += (s, e) => UpdateBadges();
        }

        // ---------------- 辅助 ----------------
        private void SetStatus(string s)
        {
            if (InvokeRequired) { BeginInvoke(new Action(() => SetStatus(s))); return; }
            _status.Text = s;
        }

        private void SetWxStatus(string s)
        {
            if (InvokeRequired) { BeginInvoke(new Action(() => SetWxStatus(s))); return; }
            if (_wxStatus != null) _wxStatus.Text = "[微信] " + s;
        }

        private void SetQqStatus(string s)
        {
            if (InvokeRequired) { BeginInvoke(new Action(() => SetQqStatus(s))); return; }
            if (_qqStatus != null) _qqStatus.Text = "[QQ] " + s;
        }

        private static void BrowseDir(RoundInput input)
        {
            using (var dlg = new FolderBrowserDialog())
            {
                if (Directory.Exists(input.Box.Text)) dlg.SelectedPath = input.Box.Text;
                if (dlg.ShowDialog() == DialogResult.OK) input.Box.Text = dlg.SelectedPath;
            }
        }

        private void LoadFromConfig()
        {
            try
            {
                if (!string.IsNullOrEmpty(_cfg.wechatDbRoot))
                {
                    var parent = Path.GetDirectoryName(Path.GetDirectoryName(_cfg.wechatDbRoot));
                    if (!string.IsNullOrEmpty(parent)) _wxPath.Box.Text = parent;
                    _selectedWxid = _cfg.wechatWxid ?? "";
                }
            }
            catch { }
            try { if (!string.IsNullOrEmpty(_cfg.qq)) _qqNum.Box.Text = _cfg.qq; } catch { }
            try { var stored = ReadStoredKey(); if (stored.Length == 64) _wxKey.Box.Text = stored; } catch { }
            try { if (!string.IsNullOrEmpty(_cfg.qqDb) && Directory.Exists(Path.GetDirectoryName(_cfg.qqDb))) _qqPath.Box.Text = Path.GetDirectoryName(_cfg.qqDb); } catch { }

            _wfPortInput.Box.Text = Paths.WeflowPort.ToString();

            _qqPortInput.Box.Text = Paths.QqflowPort.ToString();

            UpdatePortBadge();
        }

        private void UpdateBadges()
        {
            var wk = _wxKey.Box.Text.Trim();
            if (wk.Length == 0) _wxFmt.SetState("未填写", false);
            else if (System.Text.RegularExpressions.Regex.IsMatch(wk, "^[0-9a-fA-F]{64}$")) _wxFmt.SetState("格式正确", true);
            else _wxFmt.SetWarn("格式不正确");

            var qk = _qqKey.Box.Text.Trim();
            if (qk.Length == 0) _qqFmt.SetState("未填写", false);
            else if (qk.Length >= 8 && qk.Length <= 32) _qqFmt.SetState("格式正确", true);
            else _qqFmt.SetWarn("格式不正确");

            bool wpath = !string.IsNullOrWhiteSpace(_wxPath.Box.Text) && Directory.Exists(_wxPath.Box.Text);
            _wxReady.SetState(wpath ? "已就绪" : "未就绪", wpath);
            bool qpath = !string.IsNullOrWhiteSpace(_qqPath.Box.Text) && Directory.Exists(_qqPath.Box.Text);
            _qqReady.SetState(qpath ? "已就绪" : "未就绪", qpath);
        }

        private void ScanWeChat()
        {
            _wxAccounts.Controls.Clear();
            var list = new List<string>();
            var root = _wxPath.Box.Text.Trim();
            if (root.Length > 0 && Directory.Exists(root))
            {
                try
                {
                    foreach (var d in Directory.GetDirectories(root))
                    {
                        var name = Path.GetFileName(d);
                        if (name.StartsWith("wxid_", StringComparison.OrdinalIgnoreCase)) list.Add(name);
                    }
                }
                catch { }
            }
            _wxCountBadge.SetState(string.Format("{0} 个", list.Count), list.Count > 0);
            if (list.Count == 0)
            {
                var empty = new Label();
                empty.Text = "未发现账号，检查数据文件夹";
                empty.ForeColor = Palette.Dim;
                empty.Font = Palette.FontSmall;
                empty.Size = new Size(300, 24);
                _wxAccounts.Controls.Add(empty);
                return;
            }
            foreach (var wxid in list)
            {
                var card = AccountCard(wxid, "db_storage 就绪", wxid == _selectedWxid, () =>
                {
                    _selectedWxid = wxid;
                    ScanWeChat();
                    SetStatus("已选择 " + wxid);
                });
                _wxAccounts.Controls.Add(card);
            }
            if (string.IsNullOrEmpty(_selectedWxid) || !list.Contains(_selectedWxid))
            {
                _selectedWxid = list[0];
                ScanWeChat();
            }
            UpdateBadges();
        }

        private void ScanQQ()
        {
            _qqAccounts.Controls.Clear();
            var found = new List<KeyValuePair<string, string>>();
            var roots = new[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "Tencent Files"),
                @"C:\ProgramData\QQ Files\Tencent Files",
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Documents", "Tencent Files")
            };
            foreach (var root in roots)
            {
                if (!Directory.Exists(root)) continue;
                try
                {
                    foreach (var d in Directory.GetDirectories(root))
                    {
                        var cands = new List<string> { d };
                        if (Path.GetFileName(d).Equals("Tencent Files", StringComparison.OrdinalIgnoreCase))
                        {
                            cands.AddRange(Directory.GetDirectories(d));
                        }
                        foreach (var c in cands)
                        {
                            var db = Path.Combine(c, "nt_qq", "nt_db", "nt_msg.db");
                            if (!File.Exists(db)) continue;
                            var qq = Path.GetFileName(c);
                            if (!System.Text.RegularExpressions.Regex.IsMatch(qq, "^\\d{5,12}$")) continue;
                            found.Add(new KeyValuePair<string, string>(qq, Path.GetDirectoryName(db)));
                        }
                    }
                }
                catch { }
            }
            var best = new Dictionary<string, string>();
            foreach (var kv in found)
            {
                if (!best.ContainsKey(kv.Key)) best[kv.Key] = kv.Value;
                else if (best[kv.Key].StartsWith("C:\\Users", StringComparison.OrdinalIgnoreCase)
                         && !kv.Value.StartsWith("C:\\Users", StringComparison.OrdinalIgnoreCase)) best[kv.Key] = kv.Value;
            }
            _qqCountBadge.SetState(string.Format("{0} 个", best.Count), best.Count > 0);
            if (best.Count == 0)
            {
                var empty = new Label();
                empty.Text = "未发现 QQ 数据目录，可手动选择";
                empty.ForeColor = Palette.Dim;
                empty.Font = Palette.FontSmall;
                empty.Size = new Size(300, 24);
                _qqAccounts.Controls.Add(empty);
                return;
            }
            foreach (var kv in best)
            {
                var qq = kv.Key;
                var dir = kv.Value;
                var card = AccountCard(qq, "nt_msg.db 就绪", qq == _selectedQq, () =>
                {
                    _selectedQq = qq;
                    _qqNum.Box.Text = qq;
                    _qqPath.Box.Text = dir;
                    ScanQQ();
                    UpdateBadges();
                    SetStatus("已选择 QQ " + qq);
                });
                _qqAccounts.Controls.Add(card);
            }
            if (string.IsNullOrEmpty(_selectedQq) || !best.ContainsKey(_selectedQq))
            {
                var first = best.First();
                _selectedQq = first.Key;
                _qqNum.Box.Text = first.Key;
                _qqPath.Box.Text = first.Value;
                ScanQQ();
            }
            UpdateBadges();
        }

        private static RoundedPanel AccountCard(string name, string desc, bool selected, Action onClick)
        {
            var card = new RoundedPanel();
            card.Radius = 10;
            card.Size = new Size(304, 60);
            card.FillColor = Palette.Card;
            card.BorderColor = selected ? Palette.Accent : Palette.Border;
            card.Cursor = Cursors.Hand;

            var n = new Label();
            n.Text = name;
            n.ForeColor = Palette.Text;
            n.Font = Palette.FontBold;
            n.Location = new Point(14, 10);
            n.AutoSize = true;
            card.Controls.Add(n);

            var d = new Label();
            d.Text = desc;
            d.ForeColor = Palette.Dim;
            d.Font = Palette.FontSmall;
            d.Location = new Point(14, 32);
            d.AutoSize = true;
            card.Controls.Add(d);

            card.Click += (s, e) => onClick();
            n.Click += (s, e) => onClick();
            d.Click += (s, e) => onClick();
            return card;
        }

        // ---------------- 操作 ----------------
        private void VerifyWeChat()
        {
            var key = _wxKey.Box.Text.Trim();
            if (!System.Text.RegularExpressions.Regex.IsMatch(key, "^[0-9a-fA-F]{64}$")) { SetStatus("密钥格式不正确"); return; }
            var db = Path.Combine(_wxPath.Box.Text.Trim(), _selectedWxid, "db_storage", "session", "session.db");
            if (!File.Exists(db)) { SetStatus("找不到 session.db：" + db); return; }
            SetStatus("正在验证密钥…");
            Task.Run(() =>
            {
                var outp = Svc.Node(string.Format("\"{0}\" \"{1}\" {2}", Paths.VerifyJs, db, key), 60000);
                SetStatus(outp.Length > 200 ? outp.Substring(0, 200) : outp);
            });
        }

        private void CaptureWeChat()
        {
            var sessionDb = Path.Combine(_wxPath.Box.Text.Trim(), _selectedWxid, "db_storage", "session", "session.db");
            if (!File.Exists(sessionDb)) { SetWxStatus("找不到 session.db：" + sessionDb); return; }
            SetWxStatus("正在注入微信 hook…");
            Task.Run(() =>
            {
                var hex = WeChatHook.Capture(sessionDb, 300, m => SetWxStatus(m));
                if (hex == null) { SetWxStatus("没有截获到口令（是否退出登录再登录了？）"); return; }
                BeginInvoke(new Action(() => { _wxKey.Box.Text = hex; UpdateBadges(); }));
                SetWxStatus("已截获口令，正在校验并连接…");
                var dbRoot = Path.Combine(_wxPath.Box.Text.Trim(), _selectedWxid, "db_storage");
                var r = Svc.Node(string.Format("\"{0}\" wechat --key {1} --db-root \"{2}\" --wxid {3} --port {4}",
                    Paths.ConnectJs, hex, dbRoot, _selectedWxid, Paths.WeflowPort), 120000);
                if (r.Contains("\"ok\":true")) { SetWxStatus("微信密钥已抓到、校验通过并连接成功"); return; }
                SetWxStatus("这枚密钥连接失败，重新进入 hook 流程等待新口令…");
                var fresh = WeChatHook.Capture(sessionDb, 300, m => SetWxStatus(m), false);
                if (fresh == null) { SetWxStatus("没有等到新口令：" + r); return; }
                BeginInvoke(new Action(() => { _wxKey.Box.Text = fresh; UpdateBadges(); }));
                var r2 = Svc.Node(string.Format("\"{0}\" wechat --key {1} --db-root \"{2}\" --wxid {3} --port {4}",
                    Paths.ConnectJs, fresh, dbRoot, _selectedWxid, Paths.WeflowPort), 120000);
                SetWxStatus(r2.Contains("\"ok\":true") ? "新口令校验通过并连接成功" : "新口令仍失败：" + r2);
            });
        }

        private void ConnectWeChat()
        {
            var key = _wxKey.Box.Text.Trim();
            if (!System.Text.RegularExpressions.Regex.IsMatch(key, "^[0-9a-fA-F]{64}$")) { SetStatus("密钥格式不正确：需要 64 位十六进制"); return; }
            if (string.IsNullOrEmpty(_selectedWxid)) { SetStatus("先选择账号"); return; }
            SetStatus("正在校验并连接 weflow…");
            Task.Run(() =>
            {
                var r = Svc.Node(string.Format("\"{0}\" wechat --key {1} --db-root \"{2}\" --wxid {3}",
                    Paths.ConnectJs, key,
                    Path.Combine(_wxPath.Box.Text.Trim(), _selectedWxid, "db_storage"),
                    _selectedWxid), 90000);
                SetStatus(r.Contains("\"ok\":true") ? "密钥校验通过，weflow 已连接" : "连接失败：" + r);
            });
        }

        private void CaptureQQ()
        {
            var dbDir = _qqPath.Box.Text.Trim();
            var db = Path.Combine(dbDir, "nt_msg.db");
            if (!File.Exists(db)) { SetQqStatus("找不到 nt_msg.db：" + db); return; }
            var exe = QqKey.FindQqExe();
            if (exe == null) { SetQqStatus("找不到 QQ.exe"); return; }
            var qq = _qqNum.Box.Text.Trim();
            var diag = new System.Text.StringBuilder();
            Action<string> log = m => { diag.AppendLine(DateTime.Now.ToString("HH:mm:ss") + " " + m); SetQqStatus(m); };
            try
            {
                var d0 = Path.Combine(Paths.Root, ".tmp");
                Directory.CreateDirectory(d0);
                File.AppendAllText(Path.Combine(d0, "capture-diag.log"),
                    "\r\n==== " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " QQ START db=" + db + " ====\r\n");
            }
            catch { }

            Task.Run(() =>
            {
                string key = null;
                try { key = QqHook.CaptureHook(exe, db, 180, log, true); }
                catch (Exception ex) { log("抓取异常：" + ex.Message); }
                if (key == null) { log("没有截获到密钥"); WriteDiag(diag); return; }

                bool ok = QqKey.Validate(db, key);
                log(ok ? "已命中并校验通过，正在注册…" : "命中但本地校验未过，仍尝试注册…");
                BeginInvoke(new Action(() => { _qqKey.Box.Text = key; UpdateBadges(); }));
                var token = Svc.LoadConfig().qqflow;
                var reg = Svc.RegisterQq(Paths.QqflowPort, token, qq, key, db);
                diag.AppendLine("REG=" + reg);
                if (reg.Contains("\"success\":true") || reg.Contains("\"ok\":true"))
                {
                    log("QQ 密钥已抓到、校验通过并注册成功");
                    WriteDiag(diag);
                    return;
                }
                log("注册失败，重新进入 hook 流程等待新密钥…");
                var fresh = QqHook.CaptureHook(exe, db, 180, log, false);
                if (fresh == null) { log("没有等到新密钥"); WriteDiag(diag); return; }
                BeginInvoke(new Action(() => { _qqKey.Box.Text = fresh; UpdateBadges(); }));
                var reg2 = Svc.RegisterQq(Paths.QqflowPort, token, qq, fresh, db);
                diag.AppendLine("REG2=" + reg2);
                log((reg2.Contains("\"success\":true") || reg2.Contains("\"ok\":true")) ? "新密钥注册成功" : "新密钥注册仍失败：" + reg2);
                WriteDiag(diag);
            });
        }

        private static void WriteDiag(System.Text.StringBuilder diag)
        {
            try
            {
                var dir = Path.Combine(Paths.Root, ".tmp");
                Directory.CreateDirectory(dir);
                File.AppendAllText(Path.Combine(dir, "capture-diag.log"), diag.ToString());
            }
            catch { }
        }

        private void ConnectQQ()
        {
            var key = _qqKey.Box.Text.Trim();
            if (key.Length == 0) { SetStatus("先填写 QQ 密钥"); return; }
            var db = Path.Combine(_qqPath.Box.Text.Trim(), "nt_msg.db");
            if (!File.Exists(db)) { SetStatus("找不到 nt_msg.db：" + db); return; }
            SetStatus("正在校验并连接 qqflow…");
            Task.Run(() =>
            {
                var r = Svc.Node(string.Format("\"{0}\" qq --key \"{1}\" --qq {2} --db \"{3}\"",
                    Paths.ConnectJs, key, _qqNum.Box.Text.Trim(), db), 90000);
                SetStatus(r.Contains("\"ok\":true") ? "QQ 密钥校验通过，qqflow 已连接" : "连接失败：" + r);
            });
        }

        private static string ReadStoredKey()
        {
            try
            {
                var json = File.ReadAllText(Paths.KeysJson).TrimStart('\uFEFF');
                var m = System.Text.RegularExpressions.Regex.Match(json, "\"key\"\\s*:\\s*\"([0-9a-fA-F]{64})\"");
                return m.Success ? m.Groups[1].Value : "";
            }
            catch { return ""; }
        }

        private void UpdatePortBadge()
        {
            if (_portBadge == null) return;
            bool w = Svc.PortOpen(Paths.WeflowPort);
            bool q = Svc.PortOpen(Paths.QqflowPort);
            if (w && q) _portBadge.SetState(string.Format("{0}/{1} 在线", Paths.WeflowPort, Paths.QqflowPort), true);
            else _portBadge.SetState(string.Format("{0}/{1} 未全开", Paths.WeflowPort, Paths.QqflowPort), false);
        }

        private void ApplyPorts()
        {
            int wp, qp;
            if (!int.TryParse(_wfPortInput.Box.Text.Trim(), out wp) || wp < 1 || wp > 65535) { SetStatus("weflow 端口不合法"); return; }
            if (!int.TryParse(_qqPortInput.Box.Text.Trim(), out qp) || qp < 1 || qp > 65535) { SetStatus("qqflow 端口不合法"); return; }
            if (wp == qp) { SetStatus("两个端口不能相同"); return; }

            int oldW = Paths.WeflowPort, oldQ = Paths.QqflowPort;
            bool running = Svc.PortOpen(oldW) || Svc.PortOpen(oldQ);
            if (running)
            {
                SetStatus("正在按新端口重启采集器…");
                Task.Run(() =>
                {
                    Svc.StopByPort(oldW);
                    Svc.StopByPort(oldQ);
                    var s = new AppSettings { weflowPort = wp, qqflowPort = qp };
                    Svc.SaveApp(s);
                    bool a = Svc.StartExe(Paths.WeflowExe, wp);
                    bool b = Svc.StartExe(Paths.QqflowExe, qp);
                    if (a) Svc.Node(string.Format("\"{0}\" wechat --key {1} --db-root \"{2}\" --wxid {3} --port {4}",
                        Paths.ConnectJs, ReadStoredKey(),
                        Path.Combine(_wxPath.Box.Text.Trim(), _selectedWxid, "db_storage"),
                        _selectedWxid, wp), 90000);
                    if (b) Svc.Node(string.Format("\"{0}\" qq --qq {1} --db \"{2}\" --port {3}",
                        Paths.ConnectJs, _qqNum.Box.Text.Trim(),
                        Path.Combine(_qqPath.Box.Text.Trim(), "nt_msg.db"), qp), 90000);
                    SetStatus(string.Format("端口已更新：weflow {0} / qqflow {1}", wp, qp));
                    BeginInvoke(new Action(UpdatePortBadge));
                });
            }
            else
            {
                Svc.SaveApp(new AppSettings { weflowPort = wp, qqflowPort = qp });
                SetStatus(string.Format("端口已保存：weflow {0} / qqflow {1}", wp, qp));
                UpdatePortBadge();
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
            }
            base.OnFormClosing(e);
        }
    }
}
