using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Windows.Foundation;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

namespace LoLGoldReader
{
    class Program
    {
        [DllImport("user32.dll")]
        static extern bool SetProcessDPIAware();

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        [DllImport("user32.dll")]
        static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);

        [DllImport("user32.dll")]
        static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);

        [DllImport("user32.dll")]
        static extern IntPtr WindowFromPoint(POINT Point);

        [DllImport("user32.dll")]
        static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int Left, Top, Right, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT { public int X, Y; }

        static Bitmap reusableFullBmp = null;
        static OcrEngine ocrEngine = null;

        static void Main(string[] args)
        {
            try { SetProcessDPIAware(); } catch { }
            Console.OutputEncoding = new UTF8Encoding(false);

            InitOcrEngine();
            if (ocrEngine == null)
            {
                Console.WriteLine("{\"ok\":false,\"reason\":\"no_ocr_engine\"}");
                return;
            }

            if (args.Length >= 2 && args[0] == "--test-image")
            {
                RunTestImage(args[1]);
                return;
            }

            int intervalMs = 950;
            if (args.Length >= 2 && args[0] == "--interval")
            {
                int parsed;
                if (int.TryParse(args[1], out parsed) && parsed >= 300 && parsed <= 5000)
                    intervalMs = parsed;
            }

            while (true)
            {
                try
                {
                    string json = PollOnce();
                    if (!string.IsNullOrEmpty(json))
                    {
                        Console.WriteLine(json);
                        Console.Out.Flush();
                    }
                }
                catch (Exception ex)
                {
                    Console.WriteLine("{\"ok\":false,\"reason\":\"" + EscapeJson(ex.Message) + "\"}");
                    Console.Out.Flush();
                }
                Thread.Sleep(intervalMs);
            }
        }

        static void InitOcrEngine()
        {
            string[] langs = new string[] { "en-US", "en-GB", "en", "zh-Hans-CN", "zh-CN" };
            foreach (string tag in langs)
            {
                try
                {
                    Language lang = new Language(tag);
                    if (OcrEngine.IsLanguageSupported(lang))
                    {
                        ocrEngine = OcrEngine.TryCreateFromLanguage(lang);
                        if (ocrEngine != null) return;
                    }
                }
                catch { }
            }
            try
            {
                ocrEngine = OcrEngine.TryCreateFromUserProfileLanguages();
            }
            catch { }
        }

        static IntPtr FindLeagueWindow()
        {
            IntPtr hwnd = FindWindow("RiotWindowClass", null);
            if (hwnd != IntPtr.Zero && IsWindowVisible(hwnd) && !IsIconic(hwnd))
                return hwnd;

            try
            {
                Process[] procs = Process.GetProcessesByName("League of Legends");
                foreach (Process p in procs)
                {
                    if (p.MainWindowHandle != IntPtr.Zero && IsWindowVisible(p.MainWindowHandle) && !IsIconic(p.MainWindowHandle))
                        return p.MainWindowHandle;
                }
            }
            catch { }
            return IntPtr.Zero;
        }

        static string PollOnce()
        {
            IntPtr hwnd = FindLeagueWindow();
            if (hwnd == IntPtr.Zero)
                return "{\"ok\":false,\"reason\":\"no_game_window\"}";

            RECT rc;
            if (!GetClientRect(hwnd, out rc))
                return "{\"ok\":false,\"reason\":\"rect_failed\"}";

            int cw = rc.Right - rc.Left;
            int ch = rc.Bottom - rc.Top;
            if (cw < 640 || ch < 400)
                return "{\"ok\":false,\"reason\":\"window_minimized\"}";

            int cropX = (int)(cw * 0.18);
            int cropY = 0;
            int cropW = (int)(cw * 0.64);
            int cropH = Math.Max(42, (int)(ch * 0.065));

            using (Bitmap strip = CaptureTopStrip(hwnd, cw, ch, cropX, cropY, cropW, cropH))
            {
                if (strip == null)
                    return "{\"ok\":false,\"reason\":\"capture_empty\"}";

                return RecognizeStrip(strip);
            }
        }

        static Bitmap CaptureTopStrip(IntPtr hwnd, int cw, int ch, int cropX, int cropY, int cropW, int cropH)
        {
            if (reusableFullBmp == null || reusableFullBmp.Width != cw || reusableFullBmp.Height != ch)
            {
                if (reusableFullBmp != null) reusableFullBmp.Dispose();
                reusableFullBmp = new Bitmap(cw, ch, PixelFormat.Format32bppArgb);
            }

            bool printed = false;
            using (Graphics g = Graphics.FromImage(reusableFullBmp))
            {
                IntPtr hdc = g.GetHdc();
                try
                {
                    // 3 = PW_CLIENTONLY (1) | PW_RENDERFULLCONTENT (2) -> DWM 直接合成抓取，即使被 OBS 窗口遮挡也能抓到纯净游戏顶栏！
                    printed = PrintWindow(hwnd, hdc, 3);
                }
                finally
                {
                    g.ReleaseHdc(hdc);
                }
            }

            Bitmap strip = new Bitmap(cropW, cropH, PixelFormat.Format32bppArgb);
            if (printed)
            {
                using (Graphics gs = Graphics.FromImage(strip))
                {
                    gs.DrawImage(reusableFullBmp, new Rectangle(0, 0, cropW, cropH), new Rectangle(cropX, cropY, cropW, cropH), GraphicsUnit.Pixel);
                }
                if (HasNonBlackPixels(strip))
                    return strip;
            }

            // Fallback: 仅当游戏顶栏未被 OBS 或其他窗口遮挡时从屏幕抓取
            POINT ptTopLeft = new POINT { X = 0, Y = 0 };
            if (ClientToScreen(hwnd, ref ptTopLeft))
            {
                POINT probe = new POINT { X = ptTopLeft.X + cw / 2, Y = ptTopLeft.Y + Math.Min(18, cropH / 2) };
                IntPtr hit = WindowFromPoint(probe);
                IntPtr root = hit != IntPtr.Zero ? GetAncestor(hit, 2) : IntPtr.Zero;
                if (root == hwnd || hit == hwnd)
                {
                    using (Graphics gs = Graphics.FromImage(strip))
                    {
                        gs.CopyFromScreen(ptTopLeft.X + cropX, ptTopLeft.Y + cropY, 0, 0, new System.Drawing.Size(cropW, cropH), CopyPixelOperation.SourceCopy);
                    }
                    if (HasNonBlackPixels(strip))
                        return strip;
                }
            }

            strip.Dispose();
            return null;
        }

        static bool HasNonBlackPixels(Bitmap bmp)
        {
            int stepX = Math.Max(1, bmp.Width / 24);
            int stepY = Math.Max(1, bmp.Height / 6);
            int maxSum = 0;
            for (int y = 2; y < bmp.Height; y += stepY)
            {
                for (int x = 4; x < bmp.Width; x += stepX)
                {
                    Color c = bmp.GetPixel(x, y);
                    int s = c.R + c.G + c.B;
                    if (s > maxSum) maxSum = s;
                    if (maxSum > 45) return true;
                }
            }
            return false;
        }

        static void RunTestImage(string path)
        {
            if (!File.Exists(path))
            {
                Console.WriteLine("{\"ok\":false,\"reason\":\"file_not_found\"}");
                return;
            }
            using (Bitmap src = new Bitmap(path))
            {
                int cropH = Math.Min(src.Height, Math.Max(48, (int)(src.Height * 0.12)));
                int cropX = (int)(src.Width * 0.04);
                int cropW = (int)(src.Width * 0.92);
                using (Bitmap strip = new Bitmap(cropW, cropH, PixelFormat.Format32bppArgb))
                {
                    using (Graphics g = Graphics.FromImage(strip))
                    {
                        g.DrawImage(src, new Rectangle(0, 0, cropW, cropH), new Rectangle(cropX, 0, cropW, cropH), GraphicsUnit.Pixel);
                    }
                    string res = RecognizeStrip(strip);
                    Console.WriteLine(res);
                }
            }
        }

        class TokenItem
        {
            public string Text;
            public double X;
            public double Y;
            public double Right;
        }

        static string RecognizeStrip(Bitmap strip)
        {
            int scale = 3;
            int uw = strip.Width * scale;
            int uh = strip.Height * scale;

            using (Bitmap upscaled = new Bitmap(uw, uh, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(upscaled))
                {
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    g.DrawImage(strip, new Rectangle(0, 0, uw, uh));
                }

                OcrResult res = RunWinRtOcr(upscaled);
                int blueGold, redGold;
                string debugRaw;
                if (TryExtractPairFromOcr(res, uw, out blueGold, out redGold, out debugRaw))
                {
                    return string.Format(CultureInfo.InvariantCulture,
                        "{{\"ok\":true,\"blueGold\":{0},\"redGold\":{1},\"diff\":{2},\"raw\":\"{3}\"}}",
                        blueGold, redGold, blueGold - redGold, EscapeJson(debugRaw));
                }

                using (Bitmap hiContrast = BuildHighContrastBitmap(upscaled))
                {
                    OcrResult res2 = RunWinRtOcr(hiContrast);
                    string debugRaw2;
                    if (TryExtractPairFromOcr(res2, uw, out blueGold, out redGold, out debugRaw2))
                    {
                        return string.Format(CultureInfo.InvariantCulture,
                            "{{\"ok\":true,\"blueGold\":{0},\"redGold\":{1},\"diff\":{2},\"raw\":\"{3}\"}}",
                            blueGold, redGold, blueGold - redGold, EscapeJson(debugRaw2));
                    }
                    return "{\"ok\":false,\"reason\":\"no_gold_pair\",\"raw\":\"" + EscapeJson(debugRaw + " | " + debugRaw2) + "\"}";
                }
            }
        }

        static Bitmap BuildHighContrastBitmap(Bitmap src)
        {
            Bitmap dst = new Bitmap(src.Width, src.Height, PixelFormat.Format32bppArgb);
            Rectangle rect = new Rectangle(0, 0, src.Width, src.Height);
            BitmapData sData = src.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            BitmapData dData = dst.LockBits(rect, ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
            try
            {
                int bytes = Math.Abs(sData.Stride) * src.Height;
                byte[] buf = new byte[bytes];
                Marshal.Copy(sData.Scan0, buf, 0, bytes);
                for (int i = 0; i < bytes; i += 4)
                {
                    int b = buf[i];
                    int g = buf[i + 1];
                    int r = buf[i + 2];
                    int lum = (r * 30 + g * 59 + b * 11) / 100;
                    // 原生顶栏数字比深色底板亮明显 (> 85)，提亮为黑底白字方便 OCR 识别小数点与 k
                    byte v = (byte)(lum >= 88 ? Math.Min(255, (lum - 60) * 2) : 0);
                    buf[i] = (byte)(255 - v);
                    buf[i + 1] = (byte)(255 - v);
                    buf[i + 2] = (byte)(255 - v);
                    buf[i + 3] = 255;
                }
                Marshal.Copy(buf, 0, dData.Scan0, bytes);
            }
            finally
            {
                src.UnlockBits(sData);
                dst.UnlockBits(dData);
            }
            return dst;
        }

        static T WaitWinRt<T>(IAsyncOperation<T> op)
        {
            int spins = 0;
            while (op.Status == AsyncStatus.Started)
            {
                Thread.Sleep(2);
                spins++;
                if (spins > 1500) throw new TimeoutException("OCR timeout");
            }
            if (op.Status == AsyncStatus.Error)
                throw op.ErrorCode ?? new Exception("WinRT Async Error");
            return op.GetResults();
        }

        static OcrResult RunWinRtOcr(Bitmap bmp)
        {
            using (MemoryStream ms = new MemoryStream())
            {
                bmp.Save(ms, ImageFormat.Bmp);
                byte[] arr = ms.ToArray();
                using (InMemoryRandomAccessStream ras = new InMemoryRandomAccessStream())
                {
                    using (DataWriter writer = new DataWriter(ras))
                    {
                        writer.WriteBytes(arr);
                        WaitWinRt(writer.StoreAsync());
                        writer.DetachStream();
                    }
                    ras.Seek(0);
                    BitmapDecoder decoder = WaitWinRt(BitmapDecoder.CreateAsync(ras));
                    using (SoftwareBitmap softBmp = WaitWinRt(decoder.GetSoftwareBitmapAsync()))
                    {
                        return WaitWinRt(ocrEngine.RecognizeAsync(softBmp));
                    }
                }
            }
        }

        static Regex GoldTokenRegex = new Regex(@"(?<![0-9A-Za-z])([0-9OolISs]{1,3}(?:[.,][0-9OolISs])?)\s*[kK](?![A-Za-z])", RegexOptions.Compiled);

        static bool TryExtractPairFromOcr(OcrResult res, int totalWidth, out int blueGold, out int redGold, out string rawSummary)
        {
            blueGold = 0;
            redGold = 0;
            rawSummary = "";
            if (res == null || res.Lines == null) return false;

            List<TokenItem> words = new List<TokenItem>();
            StringBuilder sb = new StringBuilder();

            foreach (var line in res.Lines)
            {
                foreach (var w in line.Words)
                {
                    var br = w.BoundingRect;
                    words.Add(new TokenItem
                    {
                        Text = w.Text ?? "",
                        X = br.X,
                        Y = br.Y,
                        Right = br.X + br.Width
                    });
                    sb.Append(w.Text).Append(' ');
                }
            }
            rawSummary = sb.ToString().Trim();
            if (words.Count == 0) return false;

            words.Sort((a, b) => a.X.CompareTo(b.X));

            // 将水平紧邻的碎片词（例如 "25.6" + "k" 或 "12." + "0k"）合并为连续短语
            List<TokenItem> merged = new List<TokenItem>();
            for (int i = 0; i < words.Count; i++)
            {
                TokenItem cur = new TokenItem
                {
                    Text = words[i].Text,
                    X = words[i].X,
                    Y = words[i].Y,
                    Right = words[i].Right
                };
                while (i + 1 < words.Count &&
                       Math.Abs(words[i + 1].Y - cur.Y) < 28 &&
                       (words[i + 1].X - cur.Right) < 36)
                {
                    i++;
                    cur.Text += words[i].Text;
                    cur.Right = Math.Max(cur.Right, words[i].Right);
                }
                merged.Add(cur);
            }

            List<KeyValuePair<double, int>> candidates = new List<KeyValuePair<double, int>>();
            foreach (var item in merged)
            {
                MatchCollection matches = GoldTokenRegex.Matches(item.Text);
                foreach (Match m in matches)
                {
                    int val = ParseGoldKValue(m.Groups[1].Value);
                    if (val >= 2200 && val <= 180000)
                    {
                        double cx = (item.X + item.Right) * 0.5;
                        candidates.Add(new KeyValuePair<double, int>(cx, val));
                    }
                }
            }

            // 如果碎片被分成更远或整行拼接才匹配，补充按原始行扫描
            if (candidates.Count < 2)
            {
                foreach (var line in res.Lines)
                {
                    if (line.Words.Count == 0) continue;
                    string lineStr = "";
                    List<int> charWordIdx = new List<int>();
                    for (int wi = 0; wi < line.Words.Count; wi++)
                    {
                        string wt = line.Words[wi].Text ?? "";
                        for (int ci = 0; ci < wt.Length; ci++) charWordIdx.Add(wi);
                        lineStr += wt + " ";
                        charWordIdx.Add(wi);
                    }
                    foreach (Match m in GoldTokenRegex.Matches(lineStr))
                    {
                        int val = ParseGoldKValue(m.Groups[1].Value);
                        if (val >= 2200 && val <= 180000 && m.Index < charWordIdx.Count)
                        {
                            var w = line.Words[charWordIdx[m.Index]].BoundingRect;
                            double cx = w.X + w.Width * 0.5;
                            bool dup = false;
                            foreach (var ex in candidates)
                            {
                                if (Math.Abs(ex.Key - cx) < 30 && ex.Value == val) { dup = true; break; }
                            }
                            if (!dup) candidates.Add(new KeyValuePair<double, int>(cx, val));
                        }
                    }
                }
            }

            if (candidates.Count < 2) return false;
            candidates.Sort((a, b) => a.Key.CompareTo(b.Key));

            double midX = totalWidth * 0.5;
            int bestBlue = 0;
            int bestRed = 0;
            double bestBlueDist = double.MaxValue;
            double bestRedDist = double.MaxValue;

            // 原生观战顶栏中：蓝方经济紧贴中央人头比左侧，红方经济紧贴中央人头比右侧
            foreach (var c in candidates)
            {
                if (c.Key < midX)
                {
                    double dist = midX - c.Key;
                    if (dist < bestBlueDist) { bestBlueDist = dist; bestBlue = c.Value; }
                }
                else
                {
                    double dist = c.Key - midX;
                    if (dist < bestRedDist) { bestRedDist = dist; bestRed = c.Value; }
                }
            }

            // 若窗口裁剪略偏导致两个候选同侧但间距明显 (> 8% 宽度)，按左右顺序兜底配对
            if ((bestBlue == 0 || bestRed == 0) && candidates.Count == 2)
            {
                if (candidates[1].Key - candidates[0].Key > totalWidth * 0.08)
                {
                    bestBlue = candidates[0].Value;
                    bestRed = candidates[1].Value;
                }
            }

            if (bestBlue >= 2200 && bestRed >= 2200)
            {
                blueGold = bestBlue;
                redGold = bestRed;
                return true;
            }
            return false;
        }

        static int ParseGoldKValue(string rawNum)
        {
            if (string.IsNullOrEmpty(rawNum)) return 0;
            StringBuilder clean = new StringBuilder();
            bool hasDot = false;
            foreach (char ch in rawNum)
            {
                if (ch >= '0' && ch <= '9') clean.Append(ch);
                else if (ch == 'O' || ch == 'o') clean.Append('0');
                else if (ch == 'l' || ch == 'I' || ch == '|') clean.Append('1');
                else if (ch == 'S' || ch == 's') clean.Append('5');
                else if (ch == '.' || ch == ',') { clean.Append('.'); hasDot = true; }
            }
            double val;
            if (!double.TryParse(clean.ToString(), NumberStyles.Float, CultureInfo.InvariantCulture, out val))
                return 0;

            // 英雄联盟原生顶栏经济恒带 1 位小数 (如 7.1k / 25.6k / 102.4k)；若小数点被漏识成 256k，自动还原为 25.6k
            if (!hasDot && val >= 220 && val <= 1800)
                val = val / 10.0;

            return (int)Math.Round(val * 1000.0);
        }

        static string EscapeJson(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
        }
    }
}
