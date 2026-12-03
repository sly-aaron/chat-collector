using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace ChatCollector
{
    public static class Palette
    {
        public static readonly Color Bg = Color.FromArgb(8, 8, 11);
        public static readonly Color Card = Color.FromArgb(19, 19, 23);
        public static readonly Color Card2 = Color.FromArgb(24, 24, 30);
        public static readonly Color Border = Color.FromArgb(42, 42, 51);
        public static readonly Color Text = Color.FromArgb(238, 238, 243);
        public static readonly Color Dim = Color.FromArgb(150, 155, 165);
        public static readonly Color Accent = Color.FromArgb(74, 125, 255);
        public static readonly Color Green = Color.FromArgb(74, 222, 128);
        public static readonly Color GreenBg = Color.FromArgb(20, 40, 28);
        public static readonly Color Red = Color.FromArgb(242, 103, 143);
        public static readonly Color RedBg = Color.FromArgb(45, 22, 30);
        public static readonly Font FontBase = new Font("Microsoft YaHei UI", 9.5f);
        public static readonly Font FontBold = new Font("Microsoft YaHei UI", 10f, FontStyle.Bold);
        public static readonly Font FontTitle = new Font("Microsoft YaHei UI", 20f, FontStyle.Bold);
        public static readonly Font FontSub = new Font("Microsoft YaHei UI", 9.5f);
        public static readonly Font FontSmall = new Font("Microsoft YaHei UI", 8.5f);
    }

    public static class Draw
    {
        public static GraphicsPath Round(Rectangle r, int rad)
        {
            var p = new GraphicsPath();
            if (rad <= 0 || r.Width <= 0 || r.Height <= 0) { p.AddRectangle(r); return p; }
            int d = rad * 2;
            if (d > r.Width) d = r.Width;
            if (d > r.Height) d = r.Height;
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }
    }

    public class RoundedPanel : Panel
    {
        public int Radius = 14;
        public Color FillColor = Palette.Card;
        public Color BorderColor = Palette.Border;
        public int BorderWidth = 1;

        public RoundedPanel()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            BackColor = Color.Transparent;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            var r = new Rectangle(0, 0, Width - 1, Height - 1);
            using (var path = Draw.Round(r, Radius))
            {
                using (var b = new SolidBrush(FillColor)) e.Graphics.FillPath(b, path);
                if (BorderWidth > 0)
                {
                    using (var pen = new Pen(BorderColor, BorderWidth)) e.Graphics.DrawPath(pen, path);
                }
            }
        }
    }

    public class RoundedButton : Button
    {
        public int Radius = 8;
        public Color HoverColor = Color.Empty;

        public RoundedButton()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            FlatStyle = FlatStyle.Flat;
            FlatAppearance.BorderSize = 0;
            Cursor = Cursors.Hand;
            Font = Palette.FontBase;
        }

        protected override void OnMouseEnter(EventArgs e)
        {
            base.OnMouseEnter(e);
            if (HoverColor != Color.Empty) BackColor = HoverColor;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            var r = new Rectangle(0, 0, Width - 1, Height - 1);
            using (var path = Draw.Round(r, Radius))
            {
                using (var b = new SolidBrush(Enabled ? BackColor : Color.FromArgb(45, 45, 55))) e.Graphics.FillPath(b, path);
                if (FlatAppearance.BorderSize > 0)
                {
                    using (var pen = new Pen(FlatAppearance.BorderColor, 1)) e.Graphics.DrawPath(pen, path);
                }
            }
            TextRenderer.DrawText(e.Graphics, Text, Font, r, Enabled ? ForeColor : Palette.Dim,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }

        public static RoundedButton Outline(string text, int w, int h)
        {
            var b = new RoundedButton();
            b.Text = text;
            b.Size = new Size(w, h);
            b.BackColor = Palette.Card;
            b.ForeColor = Palette.Text;
            b.FlatAppearance.BorderSize = 1;
            b.FlatAppearance.BorderColor = Palette.Border;
            b.HoverColor = Palette.Card2;
            return b;
        }

        public static RoundedButton Primary(string text, int w, int h)
        {
            var b = new RoundedButton();
            b.Text = text;
            b.Size = new Size(w, h);
            b.BackColor = Palette.Accent;
            b.ForeColor = Color.White;
            b.Font = Palette.FontBold;
            return b;
        }
    }

    public class Badge : Label
    {
        public int Radius = 10;
        public Color BorderColor = Palette.Border;

        public Badge(string text)
        {
            Text = text;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            TextAlign = ContentAlignment.MiddleCenter;
            Font = Palette.FontSmall;
            AutoSize = false;
            BackColor = Palette.Card;
            ForeColor = Palette.Dim;
            Size = new Size(88, 24);
        }

        public void SetState(string text, bool ok)
        {
            Text = text;
            BackColor = ok ? Palette.GreenBg : Palette.Card;
            ForeColor = ok ? Palette.Green : Palette.Dim;
            BorderColor = ok ? Color.FromArgb(34, 74, 50) : Palette.Border;
            Invalidate();
        }

        public void SetWarn(string text)
        {
            Text = text;
            BackColor = Palette.RedBg;
            ForeColor = Palette.Red;
            BorderColor = Color.FromArgb(70, 32, 42);
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            var r = new Rectangle(0, 0, Width - 1, Height - 1);
            using (var path = Draw.Round(r, Radius))
            {
                using (var b = new SolidBrush(BackColor)) e.Graphics.FillPath(b, path);
                using (var pen = new Pen(BorderColor, 1)) e.Graphics.DrawPath(pen, path);
            }
            TextRenderer.DrawText(e.Graphics, Text, Font, r, ForeColor,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        }
    }

    public class RoundInput : Panel
    {
        public TextBox Box;
        public Color BorderColor = Color.FromArgb(45, 45, 56);
        public int Radius = 8;

        public RoundInput(bool password = false)
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            BackColor = Color.Transparent;
            Height = 36;
            Box = new TextBox();
            Box.BorderStyle = BorderStyle.None;
            Box.BackColor = Color.FromArgb(10, 10, 13);
            Box.ForeColor = Palette.Text;
            Box.Font = new Font("Consolas", 9.5f);
            Box.UseSystemPasswordChar = password;
            Box.Location = new Point(12, 9);
            Controls.Add(Box);
            Resize += (s, e) => { Box.Width = Math.Max(40, Width - 24); };
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            var r = new Rectangle(0, 0, Width - 1, Height - 1);
            using (var path = Draw.Round(r, Radius))
            {
                using (var b = new SolidBrush(Color.FromArgb(10, 10, 13))) e.Graphics.FillPath(b, path);
                using (var pen = new Pen(BorderColor, 1)) e.Graphics.DrawPath(pen, path);
            }
        }
    }
}
