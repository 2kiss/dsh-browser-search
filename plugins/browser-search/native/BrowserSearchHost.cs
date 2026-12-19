// Browser Search native host for Windows.
// Runs an ordinary installed Firefox, Edge or Chrome in a dedicated, non-displayed
// desktop of the interactive window station. The browser keeps rendering and its
// normal profile is not incognito. The user's desktop, input queue and clipboard
// are never written to. Chromium's window bounds are outside every monitor.
// No extension, CDP/DevTools, injected JavaScript, VM, virtual display driver,
// external package, page DOM scraping, or synthetic SendInput is used.
// Full-page images are produced and saved by the installed browsers themselves:
// Firefox's built-in Screenshot command and Edge's built-in Web capture command.
// This host only drives their native controls through UI Automation and moves
// the file the browser saved. It does not assemble images from viewport captures.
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
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

namespace BrowserSearch.Host
{
    internal static class Native
    {
        public delegate bool EnumProc(IntPtr h, IntPtr l);
        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] public struct STARTUPINFO
        {
            public int cb; public IntPtr lpReserved, lpDesktop, lpTitle;
            public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
            public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
        }
        [StructLayout(LayoutKind.Sequential)] public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
        [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
        [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr GetWindowDC(IntPtr h);
        [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr CreateDesktop(string name, IntPtr dev, IntPtr dm, uint flags, uint access, IntPtr sa);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool SetThreadDesktop(IntPtr h);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool CloseDesktop(IntPtr h);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleBitmap(IntPtr dc, int w, int h);
        [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr dc);
    }

    internal sealed class BrowserSession
    {
        public string browser, executable, profile;
        public int pid, rootPid, width, height;
        public IntPtr hwnd;
    }

    internal static class Program
    {
        private const string Version = "0.3.0-alpha.4";
        private const double DefaultPageScale = 1.30;
        private const uint WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_CLOSE = 0x0010;
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
        private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
        private static string dataDir, desktopName;
        private static IntPtr desktop;
        private static BrowserSession active;
        private static string storedFullPagePath, storedFullPageEngine, storedFullPageMediaType;
        private static int storedFullPageWidth, storedFullPageHeight;

        private static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.InputEncoding = Encoding.UTF8;
            string error = null;
            int result = 0;
            // SetThreadDesktop requires a thread without pre-existing GUI objects.
            var worker = new Thread(delegate()
            {
                try { Run(args); }
                catch (Exception ex) { error = ex.ToString(); result = 1; }
            });
            worker.Start();
            worker.Join();
            if (error != null)
            {
                try { Console.WriteLine(Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "HOST_FAILED" }, { "message", error } })); } catch { }
            }
            return result;
        }

        private static void Run(string[] args)
        {
            Native.SetProcessDPIAware();
            dataDir = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory);
            for (int i = 0; i < args.Length - 1; i++) if (args[i] == "--data") dataDir = Path.GetFullPath(args[i + 1]);
            Directory.CreateDirectory(Path.Combine(dataDir, "shots"));
            desktopName = "BrowserSearch-" + Process.GetCurrentProcess().Id + "-" + Guid.NewGuid().ToString("N").Substring(0, 8);
            desktop = Native.CreateDesktop(desktopName, IntPtr.Zero, IntPtr.Zero, 0, 0x01FF, IntPtr.Zero);
            if (desktop == IntPtr.Zero) throw new InvalidOperationException("CreateDesktop failed: " + Marshal.GetLastWin32Error());
            if (!Native.SetThreadDesktop(desktop)) throw new InvalidOperationException("SetThreadDesktop failed: " + Marshal.GetLastWin32Error());
            Console.WriteLine(Json.Serialize(new Dictionary<string, object> { { "ready", true }, { "version", Version }, { "desktop", "isolated" }, { "pid", Process.GetCurrentProcess().Id } }));
            Console.Out.Flush();
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                if (line.Trim().Length == 0) continue;
                Dictionary<string, object> req = null;
                Dictionary<string, object> res = new Dictionary<string, object>();
                try
                {
                    req = Json.Deserialize<Dictionary<string, object>>(line);
                    string op = Str(req, "op");
                    res["id"] = req.ContainsKey("id") ? req["id"] : null;
                    switch (op)
                    {
                        case "ping": res = Ping(res); break;
                        case "search": res = Search(req, res); break;
                        case "fetch": res = Fetch(req, res); break;
                        case "view": res = View(req, res); break;
                        case "find": res = Find(req, res); break;
                        case "fullpage": res = FullPage(req, res); break;
                        case "close": CloseBrowser(); res["closed"] = true; break;
                        case "quit": CloseBrowser(); res["closing"] = true; break;
                        default: throw new ArgumentException("Unknown operation: " + op);
                    }
                    res["ok"] = true;
                }
                catch (Exception ex)
                {
                    res["ok"] = false;
                    res["error"] = ex.GetType().Name;
                    res["message"] = ex.Message;
                }
                Console.WriteLine(Json.Serialize(res));
                Console.Out.Flush();
                if (req != null && Str(req, "op") == "quit") break;
            }
            CloseBrowser();
            try { Native.CloseDesktop(desktop); } catch { }
        }

        private static string Str(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v != null ? Convert.ToString(v, Inv) : null; }
        private static bool Has(Dictionary<string, object> d, string k) { return d.ContainsKey(k) && d[k] != null; }
        private static int Int(Dictionary<string, object> d, string k, int fallback) { string s = Str(d, k); int n; return s != null && int.TryParse(s, NumberStyles.Integer, Inv, out n) ? n : fallback; }
        private static double Dbl(Dictionary<string, object> d, string k, double fallback) { string s = Str(d, k); double n; return s != null && double.TryParse(s, NumberStyles.Float, Inv, out n) ? n : fallback; }

        private static string FindExe(string browser)
        {
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] paths;
            if (browser == "firefox") paths = new[] { Path.Combine(pf, "Mozilla Firefox", "firefox.exe"), Path.Combine(pf86, "Mozilla Firefox", "firefox.exe"), Path.Combine(local, "Mozilla Firefox", "firefox.exe") };
            else if (browser == "edge") paths = new[] { Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"), Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"), Path.Combine(local, "Microsoft", "Edge", "Application", "msedge.exe") };
            else if (browser == "chrome") paths = new[] { Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"), Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"), Path.Combine(local, "Google", "Chrome", "Application", "chrome.exe") };
            else throw new ArgumentException("Unsupported browser: " + browser);
            foreach (string p in paths) if (File.Exists(p)) return p;
            return null;
        }

        private static Dictionary<string, object> InstalledBrowsers()
        {
            var dict = new Dictionary<string, object>();
            foreach (string id in new[] { "firefox", "edge", "chrome" })
            {
                string exe = FindExe(id);
                dict[id] = new Dictionary<string, object> { { "installed", exe != null }, { "path", exe } };
            }
            return dict;
        }

        private static Dictionary<string, object> Ping(Dictionary<string, object> res)
        {
            res["version"] = Version;
            res["platform"] = "win32";
            res["transport"] = "windows-isolated-desktop-uia";
            res["input"] = "uia-value+uia-invoke+posted-enter";
            res["clipboardUsed"] = false;
            res["fullPage"] = new Dictionary<string, object>
            {
                { "firefox", "Built-in Screenshot toolbar command: Save full page, then Download. PNG." },
                { "edge", "Built-in Settings and more > Screenshot > Capture full page, then Save. JPEG." },
                { "chrome", null }
            };
            res["fullPageAssembly"] = "produced by the installed browser; no host-side viewport stitching";
            res["stitchedByHost"] = false;
            res["browsers"] = InstalledBrowsers();
            res["running"] = active == null ? null : SessionInfo(active);
            res["screenReadersNote"] = "UIA is used for native browser controls; no document text is returned as a page representation.";
            return res;
        }

        private static string ClassOf(IntPtr h) { var sb = new StringBuilder(256); Native.GetClassName(h, sb, 256); return sb.ToString(); }
        private static string TitleOf(IntPtr h) { var sb = new StringBuilder(1024); Native.GetWindowText(h, sb, 1024); return sb.ToString(); }
        private static string BrowserClass(string browser) { return browser == "firefox" ? "MozillaWindowClass" : "Chrome_WidgetWin_1"; }

        private static HashSet<long> BrowserWindows(string browser)
        {
            var set = new HashSet<long>();
            string cls = BrowserClass(browser);
            Native.EnumWindows(delegate(IntPtr h, IntPtr l) { if (ClassOf(h) == cls) set.Add(h.ToInt64()); return true; }, IntPtr.Zero);
            return set;
        }

        private static void WriteFirefoxProfile(string profile)
        {
            Directory.CreateDirectory(profile);
            string userJs = Path.Combine(profile, "user.js");
            var sb = new StringBuilder();
            foreach (string line in new[]
            {
                "user_pref(\"browser.shell.checkDefaultBrowser\", false);",
                "user_pref(\"browser.aboutwelcome.enabled\", false);",
                "user_pref(\"browser.startup.upgradeDialog.enabled\", false);",
                "user_pref(\"browser.startup.homepage_override.mstone\", \"ignore\");",
                "user_pref(\"datareporting.policy.dataSubmissionEnabled\", false);",
                "user_pref(\"datareporting.healthreport.uploadEnabled\", false);",
                "user_pref(\"toolkit.telemetry.enabled\", false);",
                "user_pref(\"browser.tabs.warnOnClose\", false);",
                "user_pref(\"signon.rememberSignons\", false);",
                "user_pref(\"browser.startup.page\", 0);",
                "user_pref(\"browser.sessionstore.resume_from_crash\", false);",
                "user_pref(\"browser.sessionstore.max_resumed_crashes\", 0);",
                "user_pref(\"browser.sessionstore.max_tabs_undo\", 0);",
                "user_pref(\"intl.accept_languages\", \"en-US,en\");",
                "user_pref(\"widget.windows.window_occlusion_tracking.enabled\", false);",
                "user_pref(\"layout.css.devPixelsPerPx\", \"1.30\");"
            }) sb.AppendLine(line);

            // The dedicated profile saves built-in Screenshot output only inside this
            // host's temporary folder. Firefox creates the final directory itself.
            sb.AppendLine("user_pref(\"browser.download.useDownloadDir\", true);");
            sb.AppendLine("user_pref(\"browser.screenshots.folderList\", 2);");
            sb.AppendLine("user_pref(\"browser.screenshots.dir\", " + Json.Serialize(Path.Combine(dataDir, "shots", "firefox-native")) + ");");

            // Current Firefox keeps Screenshot in the toolbar customization palette.
            // Put its ordinary toolbar button after the address bar in this profile.
            var state = new Dictionary<string, object>
            {
                { "placements", new Dictionary<string, object>
                    {
                        { "widget-overflow-fixed-list", new object[0] },
                        { "unified-extensions-area", new object[0] },
                        { "nav-bar", new object[] { "sidebar-button", "back-button", "forward-button", "stop-reload-button", "customizableui-special-spring1", "vertical-spacer", "urlbar-container", "screenshot-button", "customizableui-special-spring2", "downloads-button", "ipprotection-button", "fxa-toolbar-menu-button", "reset-pbm-toolbar-button", "unified-extensions-button" } },
                        { "toolbar-menubar", new object[] { "menubar-items" } },
                        { "TabsToolbar", new object[] { "tabbrowser-tabs", "new-tab-button", "customizableui-special-spring3", "alltabs-button" } },
                        { "vertical-tabs", new object[0] },
                        { "PersonalToolbar", new object[] { "personal-bookmarks" } }
                    }
                },
                { "seen", new object[] { "reset-pbm-toolbar-button", "developer-button", "screenshot-button", "ipprotection-button" } },
                { "dirtyAreaCache", new object[] { "nav-bar", "TabsToolbar", "vertical-tabs" } },
                { "currentVersion", 28 },
                { "newElementCount", 3 }
            };
            string stateJson = Json.Serialize(state);
            sb.AppendLine("user_pref(\"browser.uiCustomization.state\", " + Json.Serialize(stateJson) + ");");
            File.WriteAllText(userJs, sb.ToString(), new UTF8Encoding(false));
        }

        private static void WriteEdgeProfile(string profile)
        {
            // Edge's native Web capture saves a JPEG download. Keep that download in
            // the host's temporary folder instead of the user's Downloads folder.
            string defaultDir = Path.Combine(profile, "Default");
            string outputDir = Path.Combine(dataDir, "shots", "edge-native");
            Directory.CreateDirectory(defaultDir);
            Directory.CreateDirectory(outputDir);
            string prefsPath = Path.Combine(defaultDir, "Preferences");
            Dictionary<string, object> prefs = null;
            if (File.Exists(prefsPath))
            {
                try { prefs = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(prefsPath, Encoding.UTF8)); } catch { prefs = null; }
            }
            if (prefs == null) prefs = new Dictionary<string, object>();
            foreach (string section in new[] { "download", "savefile" })
            {
                Dictionary<string, object> child = null;
                object raw;
                if (prefs.TryGetValue(section, out raw)) child = raw as Dictionary<string, object>;
                if (child == null) { child = new Dictionary<string, object>(); prefs[section] = child; }
                child["default_directory"] = outputDir;
            }
            Dictionary<string, object> downloadPrefs = (Dictionary<string, object>)prefs["download"];
            downloadPrefs["prompt_for_download"] = false;
            downloadPrefs["directory_upgrade"] = true;
            File.WriteAllText(prefsPath, Json.Serialize(prefs), new UTF8Encoding(false));
        }

        private static BrowserSession StartBrowser(string browser, string requested)
        {
            string exe = FindExe(browser);
            if (exe == null) throw new InvalidOperationException("Browser is not installed: " + browser);
            string profile = Path.Combine(dataDir, "profiles", browser);
            if (browser == "firefox") WriteFirefoxProfile(profile);
            else
            {
                Directory.CreateDirectory(profile);
                if (browser == "edge") WriteEdgeProfile(profile);
            }
            string cmd;
            int logicalWidth = (int)Math.Round(1440 / DefaultPageScale), logicalHeight = (int)Math.Round(900 / DefaultPageScale);
            if (browser == "firefox")
                cmd = "\"" + exe + "\" -no-remote -new-instance -profile \"" + profile + "\" -width " + logicalWidth + " -height " + logicalHeight + " \"https://www.google.com/\"";
            else
            {
                string firstRun = browser == "edge" ? "msEdgeFirstRunExperience," : "";
                cmd = "\"" + exe + "\" --user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check --disable-sync --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --force-device-scale-factor=1.30 --disable-features=" + firstRun + "CalculateNativeWinOcclusion --window-size=" + logicalWidth + "," + logicalHeight + " --window-position=-24000,80 --new-window --lang=en-US \"https://www.google.com/\"";
            }
            var before = BrowserWindows(browser);
            var si = new Native.STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(Native.STARTUPINFO));
            si.lpDesktop = Marshal.StringToHGlobalUni("WinSta0\\" + desktopName);
            Native.PROCESS_INFORMATION pi;
            if (!Native.CreateProcess(null, new StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, false, 0x00000008, IntPtr.Zero, Path.GetDirectoryName(exe), ref si, out pi))
                throw new InvalidOperationException("CreateProcess failed: " + Marshal.GetLastWin32Error());
            Marshal.FreeHGlobal(si.lpDesktop);
            Native.CloseHandle(pi.hThread); Native.CloseHandle(pi.hProcess);
            IntPtr hwnd = IntPtr.Zero;
            var deadline = DateTime.UtcNow.AddSeconds(40);
            while (DateTime.UtcNow < deadline && hwnd == IntPtr.Zero)
            {
                foreach (long candidate in BrowserWindows(browser))
                {
                    if (before.Contains(candidate)) continue;
                    IntPtr h = new IntPtr(candidate);
                    Native.RECT rc; Native.GetWindowRect(h, out rc);
                    if (rc.Right - rc.Left < 300 || rc.Bottom - rc.Top < 200) continue;
                    hwnd = h; break;
                }
                if (hwnd == IntPtr.Zero) Thread.Sleep(25);
            }
            if (hwnd == IntPtr.Zero) throw new TimeoutException("Browser did not open a window");
            uint pid; Native.GetWindowThreadProcessId(hwnd, out pid);
            var s = new BrowserSession { browser = browser, executable = exe, profile = profile, pid = (int)pid, rootPid = pi.dwProcessId, hwnd = hwnd, width = 1440, height = 900 };
            active = s;
            Thread.Sleep(3800);
            if (browser == "firefox") DismissFirefoxOnboarding(hwnd);
            Thread.Sleep(1600);
            return s;
        }

        private static void DismissFirefoxOnboarding(IntPtr hwnd)
        {
            try
            {
                AutomationElement root = AutomationElement.FromHandle(hwnd);
                var buttons = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
                foreach (AutomationElement b in buttons)
                {
                    string nm = b.Current.Name ?? "";
                    if (nm == "Продолжить" || nm == "Continue" || nm == "Начнём" || nm == "Start browsing")
                    {
                        object pat;
                        if (b.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) { ((InvokePattern)pat).Invoke(); Thread.Sleep(1600); return; }
                    }
                }
            }
            catch { }
        }

        private static BrowserSession EnsureBrowser(string requested)
        {
            if (requested == null || requested == "auto") requested = active != null ? active.browser : (FindExe("firefox") != null ? "firefox" : FindExe("chrome") != null ? "chrome" : FindExe("edge") != null ? "edge" : "auto");
            if (requested == "auto") throw new InvalidOperationException("No supported browser is installed");
            if (active != null && active.browser == requested && Native.IsWindow(active.hwnd)) return active;
            CloseBrowser();
            return StartBrowser(requested, requested);
        }

        private static Dictionary<string, object> SessionInfo(BrowserSession s)
        {
            return new Dictionary<string, object> { { "browser", s.browser }, { "title", TitleOf(s.hwnd) }, { "pid", s.pid }, { "profileIsDedicated", true }, { "incognito", false } };
        }

        private static void SetAddress(string value, BrowserSession s)
        {
            AutomationElement root = AutomationElement.FromHandle(s.hwnd);
            AutomationElement bar = null;
            if (s.browser == "firefox")
                bar = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "urlbar-input"));
            else
            {
                var edits = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit));
                foreach (AutomationElement ed in edits) if (ed.Current.ClassName == "OmniboxViewViews") { bar = ed; break; }
            }
            if (bar == null) throw new InvalidOperationException("Native browser address field was not found");
            object pat;
            if (!bar.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) throw new InvalidOperationException("Native browser address field does not expose ValuePattern");
            ((ValuePattern)pat).SetValue(value);
            Thread.Sleep(180);
            bar.SetFocus();
            Thread.Sleep(120);
            Press(s.hwnd, 0x0D);
        }

        private static void Press(IntPtr hwnd, int vk)
        {
            uint scan = Native.MapVirtualKey((uint)vk, 0);
            bool extended = vk == 0x21 || vk == 0x22 || vk == 0x23 || vk == 0x24 || vk == 0x25 || vk == 0x26 || vk == 0x27 || vk == 0x28;
            long down = 1L | ((long)scan << 16) | (extended ? (1L << 24) : 0);
            long up = down | (1L << 30) | (1L << 31);
            Native.PostMessage(hwnd, WM_KEYDOWN, new IntPtr(vk), new IntPtr(down));
            Thread.Sleep(45);
            Native.PostMessage(hwnd, WM_KEYUP, new IntPtr(vk), new IntPtr(unchecked((int)(uint)up)));
        }

        private static void WaitForTitle(BrowserSession s, Func<string, bool> done, int minMs, int maxMs)
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < maxMs)
            {
                if (sw.ElapsedMilliseconds >= minMs && done(TitleOf(s.hwnd))) break;
                Thread.Sleep(150);
            }
            Thread.Sleep(900);
        }

        private static Dictionary<string, object> Search(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            string query = Str(req, "query");
            if (string.IsNullOrWhiteSpace(query)) throw new ArgumentException("query is required");
            ClearStoredFullPage();
            BrowserSession s = EnsureBrowser(Str(req, "browser"));
            if (s.browser == "firefox")
            {
                // Firefox's default engine is Google: enter the query itself in the address bar.
                SetAddress(query, s);
                WaitForTitle(s, t => t.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0, 2500, 15000);
            }
            else
            {
                // Edge's built-in omnibox default is Bing. A normal Google results URL keeps the search on Google.
                string url = "https://www.google.com/search?q=" + Uri.EscapeDataString(query);
                SetAddress(url, s);
                WaitForTitle(s, t => t.IndexOf("Google", StringComparison.OrdinalIgnoreCase) >= 0 && !t.StartsWith("Google —", StringComparison.Ordinal), 3000, 16000);
            }
            return Describe(s, req, res, "search");
        }

        private static Dictionary<string, object> Fetch(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            int resultIndex = Int(req, "result", 0);
            ClearStoredFullPage();
            if (resultIndex > 0)
            {
                BrowserSession current = active != null && Native.IsWindow(active.hwnd) ? active : EnsureBrowser(Str(req, "browser"));
                string before = TitleOf(current.hwnd);
                if (!InvokeResult(current.hwnd, resultIndex)) throw new InvalidOperationException("Search result #" + resultIndex + " is not available in the current browser page");
                WaitForTitle(current, t => !string.IsNullOrEmpty(t) && t != before, 1200, 18000);
                // The title can change on the first navigation commit, before layout and network fonts finish.
                Thread.Sleep(4500);
                return Describe(current, req, res, "fetch");
            }
            string url = Str(req, "url");
            Uri uri;
            if (string.IsNullOrWhiteSpace(url) || !Uri.TryCreate(url, UriKind.Absolute, out uri) || (uri.Scheme != "http" && uri.Scheme != "https"))
                throw new ArgumentException("url must be an absolute http(s) URL");
            BrowserSession s = EnsureBrowser(Str(req, "browser"));
            string old = TitleOf(s.hwnd);
            SetAddress(uri.AbsoluteUri, s);
            WaitForTitle(s, t => !string.IsNullOrEmpty(t) && t != old && t.IndexOf(uri.Host, StringComparison.OrdinalIgnoreCase) >= 0, 2500, 16000);
            Thread.Sleep(1800);
            return Describe(s, req, res, "fetch");
        }

        private static Dictionary<string, object> Describe(BrowserSession s, Dictionary<string, object> req, Dictionary<string, object> res, string kind)
        {
            res["kind"] = kind;
            res["session"] = SessionInfo(s);
            res["clipboardUsed"] = false;
            res["inputMethod"] = "Windows UI Automation native value pattern + posted Enter";
            res["pageScaleFactor"] = DefaultPageScale;
            if (!Has(req, "capture") || Convert.ToBoolean(req["capture"]))
            {
                if (!Has(req, "full_page") || Convert.ToBoolean(req["full_page"])) res["image"] = CaptureNativeFullPage(s);
                else res["image"] = Capture(s, req);
            }
            res["links"] = Links(s.hwnd);
            res["results"] = Results(s.hwnd);
            return res;
        }

        private static void ClearStoredFullPage()
        {
            storedFullPagePath = null;
            storedFullPageEngine = null;
            storedFullPageMediaType = null;
            storedFullPageWidth = 0;
            storedFullPageHeight = 0;
        }

        private static bool Ready(AutomationElement e)
        {
            try { return e != null && e.Current.IsEnabled && !e.Current.IsOffscreen; } catch { return false; }
        }

        private static AutomationElement WaitForAutomation(IntPtr hwnd, Func<AutomationElement, AutomationElement> finder, int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (true)
            {
                try
                {
                    AutomationElement root = AutomationElement.FromHandle(hwnd);
                    AutomationElement found = finder(root);
                    if (found != null) return found;
                }
                catch { }
                if (sw.ElapsedMilliseconds >= timeoutMs) return null;
                Thread.Sleep(180);
            }
        }

        private static void InvokeNative(AutomationElement el, string label)
        {
            object pat;
            if (el == null || !el.TryGetCurrentPattern(InvokePattern.Pattern, out pat))
                throw new InvalidOperationException("The browser's native control supports no Invoke action: " + label);
            ((InvokePattern)pat).Invoke();
        }

        private static HashSet<string> SnapshotFiles(string dir)
        {
            var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (Directory.Exists(dir)) foreach (string f in Directory.GetFiles(dir)) set.Add(f);
            return set;
        }

        private static AutomationElement FindFirefoxDownloadToolbar(AutomationElement root)
        {
            var condition = new AndCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
                new PropertyCondition(AutomationElement.AutomationIdProperty, "main-button"));
            var rows = new List<KeyValuePair<AutomationElement, System.Windows.Rect>>();
            foreach (AutomationElement button in root.FindAll(TreeScope.Descendants, condition))
            {
                try
                {
                    if (!Ready(button)) continue;
                    System.Windows.Rect r = button.Current.BoundingRectangle;
                    if (!ValidRect(r)) continue;
                    rows.Add(new KeyValuePair<AutomationElement, System.Windows.Rect>(button, r));
                }
                catch { }
            }
            // The ready preview renders four moz-buttons on one toolbar row: Retry,
            // Cancel, Copy and Download. Pick the rightmost button in a row of at
            // least three equally tall native buttons. This does not depend on UI language.
            AutomationElement best = null;
            System.Windows.Rect bestRect = new System.Windows.Rect();
            foreach (var row in rows)
            {
                int peers = 0;
                foreach (var other in rows)
                    if (Math.Abs(other.Value.Top - row.Value.Top) <= 8 && Math.Abs(other.Value.Height - row.Value.Height) <= 8) peers++;
                if (peers < 3) continue;
                if (best == null || row.Value.Left > bestRect.Left) { best = row.Key; bestRect = row.Value; }
            }
            return best;
        }

        private static Dictionary<string, object> CaptureWithFirefoxScreenshotUI(BrowserSession s)
        {
            string nativeDir = Path.Combine(dataDir, "shots", "firefox-native");
            var before = SnapshotFiles(nativeDir);
            AutomationElement shot = WaitForAutomation(s.hwnd, root =>
            {
                AutomationElement el = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "screenshot-button"));
                return Ready(el) ? el : null;
            }, 12000);
            if (shot == null) throw new TimeoutException("Firefox's built-in Screenshot toolbar button was not found");
            InvokeNative(shot, "Firefox Screenshot");

            AutomationElement full = WaitForAutomation(s.hwnd, root =>
            {
                AutomationElement el = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "full-page"));
                return Ready(el) ? el : null;
            }, 20000);
            if (full == null) throw new TimeoutException("Firefox's Screenshot panel did not offer its full-page action");
            InvokeNative(full, "Firefox Save full page");

            AutomationElement download = WaitForAutomation(s.hwnd, FindFirefoxDownloadToolbar, 240000);
            if (download == null) throw new TimeoutException("Firefox did not finish rendering the full-page preview");
            InvokeNative(download, "Firefox Download");

            SavedNativeImage saved = WaitForNativeImage(nativeDir, before, 60000);
            return StoreNativeImage("firefox-built-in-screenshot", saved);
        }

        private static AutomationElement EdgeControl(IntPtr hwnd, string automationId)
        {
            return WaitForAutomation(hwnd, root =>
            {
                AutomationElement el = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, automationId));
                return Ready(el) ? el : null;
            }, 10000);
        }

        private static bool CloseEdgeCaptureEditor(BrowserSession s)
        {
            try
            {
                AutomationElement close = EdgeControl(s.hwnd, "close_button_id");
                if (close == null) return true;
                InvokeNative(close, "Edge Web capture Close");
                var sw = Stopwatch.StartNew();
                while (sw.ElapsedMilliseconds < 10000)
                {
                    Thread.Sleep(180);
                    try
                    {
                        AutomationElement root = AutomationElement.FromHandle(s.hwnd);
                        AutomationElement still = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "close_button_id"));
                        if (still == null || !Ready(still)) return true;
                    }
                    catch { return true; }
                }
                return false;
            }
            catch { return false; }
        }

        private static Dictionary<string, object> CaptureWithEdgeWebCaptureUI(BrowserSession s)
        {
            string nativeDir = Path.Combine(dataDir, "shots", "edge-native");
            Directory.CreateDirectory(nativeDir);
            var before = SnapshotFiles(nativeDir);

            AutomationElement menu = WaitForAutomation(s.hwnd, root =>
            {
                AutomationElement el = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "view_1011"));
                return Ready(el) ? el : null;
            }, 12000);
            if (menu == null) throw new TimeoutException("Edge's Settings and more button was not found");
            object pat;
            if (!menu.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) throw new InvalidOperationException("Edge's main menu cannot be expanded through UI Automation");
            ((ExpandCollapsePattern)pat).Expand();

            AutomationElement screenshotItem = WaitForAutomation(s.hwnd, root =>
            {
                foreach (AutomationElement item in root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem)))
                {
                    try { if (item.Current.Name == "Screenshot" && Ready(item)) return item; } catch { }
                }
                return null;
            }, 12000);
            if (screenshotItem == null) throw new TimeoutException("Edge's built-in Screenshot menu item was not found");
            InvokeNative(screenshotItem, "Edge menu Screenshot");

            AutomationElement full = WaitForAutomation(s.hwnd, root =>
            {
                foreach (AutomationElement item in root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.RadioButton)))
                {
                    try
                    {
                        if (!Ready(item)) continue;
                        if (item.Current.Name == "Capture full page" || item.Current.AutomationId == "view_52561") return item;
                    }
                    catch { }
                }
                return null;
            }, 20000);
            if (full == null) throw new TimeoutException("Edge's Web capture toolbar did not offer Capture full page");
            if (!full.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) throw new InvalidOperationException("Edge's Capture full page option cannot be selected through UI Automation");
            ((SelectionItemPattern)pat).Select();

            AutomationElement save = WaitForAutomation(s.hwnd, root =>
            {
                AutomationElement el = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "save_button_id"));
                return Ready(el) ? el : null;
            }, 240000);
            if (save == null) throw new TimeoutException("Edge did not finish rendering the full-page capture");
            InvokeNative(save, "Edge Web capture Save");

            SavedNativeImage saved = WaitForNativeImage(nativeDir, before, 60000);
            if (!CloseEdgeCaptureEditor(s)) throw new InvalidOperationException("Edge saved the capture, but its Web capture editor did not close");
            return StoreNativeImage("edge-web-capture", saved);
        }

        private static Dictionary<string, object> CaptureNativeFullPage(BrowserSession s)
        {
            if (s.browser != "firefox" && s.browser != "edge")
                throw new NotSupportedException("A native full-page screenshot is available in installed Firefox and Microsoft Edge. This browser has no supported full-page screenshot command; omit full_page or pass full_page:false for a viewport capture.");
            try
            {
                if (s.browser == "firefox") return CaptureWithFirefoxScreenshotUI(s);
                return CaptureWithEdgeWebCaptureUI(s);
            }
            catch (Exception ex)
            {
                // An interrupted native capture can leave its editor open. Reset the
                // private browser instance so the next tool call starts cleanly.
                CloseBrowser();
                throw new InvalidOperationException("The browser's native full-page screenshot failed: " + ex.Message, ex);
            }
        }

        private static Dictionary<string, object> FullPage(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            BrowserSession s = active != null && Native.IsWindow(active.hwnd) ? active : EnsureBrowser(Str(req, "browser"));
            ClearStoredFullPage();
            res["kind"] = "view";
            res["session"] = SessionInfo(s);
            res["clipboardUsed"] = false;
            res["pageScaleFactor"] = DefaultPageScale;
            res["image"] = CaptureNativeFullPage(s);
            res["links"] = Links(s.hwnd);
            res["results"] = Results(s.hwnd);
            return res;
        }

        private sealed class SavedNativeImage
        {
            public string path, mediaType, format;
            public int width, height;
            public long bytes;
        }

        private static SavedNativeImage InspectSavedImage(string path)
        {
            try
            {
                using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.None))
                {
                    byte[] head = new byte[8];
                    int n = fs.Read(head, 0, head.Length);
                    bool png = n >= 8 && head[0] == 0x89 && head[1] == 0x50 && head[2] == 0x4E && head[3] == 0x47 && head[4] == 0x0D && head[5] == 0x0A && head[6] == 0x1A && head[7] == 0x0A;
                    bool jpeg = n >= 3 && head[0] == 0xFF && head[1] == 0xD8 && head[2] == 0xFF;
                    if (!png && !jpeg) return null;
                    fs.Position = 0;
                    using (Image img = Image.FromStream(fs))
                    {
                        if (img.Width <= 0 || img.Height <= 0) return null;
                        return new SavedNativeImage
                        {
                            path = path, width = img.Width, height = img.Height, bytes = new FileInfo(path).Length,
                            format = png ? "PNG" : "JPEG", mediaType = png ? "image/png" : "image/jpeg"
                        };
                    }
                }
            }
            catch { return null; }
        }

        private static SavedNativeImage WaitForNativeImage(string dir, HashSet<string> before, int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            string lastPath = null;
            long lastLen = -1, lastStamp = -1, stableSince = 0;
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (Directory.Exists(dir))
                {
                    foreach (string path in Directory.GetFiles(dir))
                    {
                        if (before.Contains(path)) continue;
                        string ext = Path.GetExtension(path).ToLowerInvariant();
                        if (ext != ".png" && ext != ".jpg" && ext != ".jpeg") continue;
                        long len, stamp;
                        try { len = new FileInfo(path).Length; stamp = File.GetLastWriteTimeUtc(path).Ticks; } catch { continue; }
                        if (len <= 0) continue;
                        if (path != lastPath || len != lastLen || stamp != lastStamp)
                        {
                            lastPath = path; lastLen = len; lastStamp = stamp; stableSince = sw.ElapsedMilliseconds;
                            continue;
                        }
                        if (sw.ElapsedMilliseconds - stableSince < 350) continue;
                        SavedNativeImage info = InspectSavedImage(path);
                        if (info != null) return info;
                    }
                }
                Thread.Sleep(180);
            }
            throw new TimeoutException("The browser did not finish saving its native full-page screenshot inside its temporary folder");
        }

        private static Dictionary<string, object> StoreNativeImage(string engine, SavedNativeImage saved)
        {
            string ext = saved.format == "PNG" ? ".png" : ".jpg";
            string outPath = Path.Combine(dataDir, "shots", DateTime.UtcNow.Ticks.ToString(Inv) + "-" + Guid.NewGuid().ToString("N").Substring(0, 8) + "-fullpage" + ext);
            File.Move(saved.path, outPath);
            storedFullPagePath = outPath;
            storedFullPageEngine = engine;
            storedFullPageMediaType = saved.mediaType;
            storedFullPageWidth = saved.width;
            storedFullPageHeight = saved.height;
            return new Dictionary<string, object>
            {
                { "path", outPath }, { "width", saved.width }, { "height", saved.height },
                { "sourceWidth", saved.width }, { "sourceHeight", saved.height }, { "bytes", saved.bytes },
                { "mediaType", saved.mediaType }, { "format", saved.format }, { "zoom", 1.0 },
                { "fullPage", true }, { "contentOnly", true }, { "captureScope", "full-page-content" },
                { "captureEngine", engine }, { "browserNative", true }, { "stitchedByHost", false },
                { "highlighted", false }
            };
        }

        private static Dictionary<string, object> View(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            BrowserSession s = active != null && Native.IsWindow(active.hwnd) ? active : EnsureBrowser(Str(req, "browser"));
            string scroll = Str(req, "scroll");
            int pages = Int(req, "pages", 1);
            if (scroll == null && !string.IsNullOrEmpty(storedFullPagePath) && File.Exists(storedFullPagePath))
            {
                res["kind"] = "view";
                res["session"] = SessionInfo(s);
                res["clipboardUsed"] = false;
                res["pageScaleFactor"] = DefaultPageScale;
                res["image"] = CaptureStoredFullPage(req);
                res["links"] = Links(s.hwnd);
                res["results"] = Results(s.hwnd);
                return res;
            }
            if (scroll != null)
            {
                AutomationElement root = AutomationElement.FromHandle(s.hwnd);
                AutomationElement doc = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
                object pat = null;
                bool usedUia = false;
                if (doc != null && doc.TryGetCurrentPattern(ScrollPattern.Pattern, out pat))
                {
                    var sp = (ScrollPattern)pat;
                    if (sp.Current.VerticallyScrollable)
                    {
                        double cur = sp.Current.VerticalScrollPercent, view = sp.Current.VerticalViewSize;
                        double target = cur;
                        if (scroll == "top") target = 0;
                        else if (scroll == "bottom") target = 100;
                        else if (scroll == "down") target = Math.Min(100, cur + Math.Max(5, view * 0.9) * pages);
                        else if (scroll == "up") target = Math.Max(0, cur - Math.Max(5, view * 0.9) * pages);
                        else throw new ArgumentException("scroll is top, bottom, up or down");
                        sp.SetScrollPercent(ScrollPattern.NoScroll, target);
                        usedUia = true;
                    }
                }
                if (!usedUia)
                {
                    // Firefox does not publish ScrollPattern. Move real focus to the document and post native navigation keys.
                    if (doc != null) { try { doc.SetFocus(); } catch { } }
                    int vk;
                    if (scroll == "top") { Press(s.hwnd, 0x24); }
                    else if (scroll == "bottom") { Press(s.hwnd, 0x23); }
                    else
                    {
                        vk = scroll == "down" ? 0x22 : scroll == "up" ? 0x21 : 0;
                        if (vk == 0) throw new ArgumentException("scroll is top, bottom, up or down");
                        for (int i = 0; i < Math.Max(1, Math.Min(pages, 50)); i++) { Press(s.hwnd, vk); Thread.Sleep(260); }
                    }
                }
                Thread.Sleep(900);
            }
            res["kind"] = "view";
            res["session"] = SessionInfo(s);
            res["clipboardUsed"] = false;
            res["pageScaleFactor"] = DefaultPageScale;
            res["image"] = Capture(s, req);
            res["links"] = Links(s.hwnd);
            res["results"] = Results(s.hwnd);
            return res;
        }

        private static Dictionary<string, object> CaptureStoredFullPage(Dictionary<string, object> req)
        {
            // Inspection of the browser's saved full-page image: rectangular crop
            // and optional pixel enlargement only. No rows are assembled from
            // scrolled captures and the stored original is never overwritten.
            int sw = storedFullPageWidth, sh = storedFullPageHeight;
            Rectangle src = new Rectangle(0, 0, sw, sh);
            if (Has(req, "region"))
            {
                var region = req["region"] as Dictionary<string, object>;
                if (region == null) throw new ArgumentException("region must be an object");
                double xp = Dbl(region, "x_percent", 0), yp = Dbl(region, "y_percent", 0);
                double wp = Dbl(region, "width_percent", 100), hp = Dbl(region, "height_percent", 100);
                if (xp < 0 || yp < 0 || wp <= 0 || hp <= 0 || xp + wp > 100.01 || yp + hp > 100.01)
                    throw new ArgumentException("region percentages must fit inside 0..100 of the saved full-page image");
                int rx = (int)Math.Round(sw * xp / 100.0), ry = (int)Math.Round(sh * yp / 100.0);
                int rw = Math.Max(1, (int)Math.Round(sw * wp / 100.0)), rh = Math.Max(1, (int)Math.Round(sh * hp / 100.0));
                if (rx + rw > sw) rw = sw - rx;
                if (ry + rh > sh) rh = sh - ry;
                src = new Rectangle(rx, ry, rw, rh);
            }
            double zoom = Math.Max(1.0, Math.Min(4.0, Dbl(req, "zoom", 1.0)));
            int dw = (int)Math.Round(src.Width * zoom), dh = (int)Math.Round(src.Height * zoom);
            string outPath = Path.Combine(dataDir, "shots", DateTime.UtcNow.Ticks.ToString(Inv) + "-" + Guid.NewGuid().ToString("N").Substring(0, 6) + "-region.png");
            using (var fs = new FileStream(storedFullPagePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (Image img = Image.FromStream(fs))
            using (var dst = new Bitmap(dw, dh, PixelFormat.Format32bppArgb))
            {
                using (var g = Graphics.FromImage(dst))
                {
                    g.Clear(Color.White);
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g.DrawImage(img, new Rectangle(0, 0, dw, dh), src, GraphicsUnit.Pixel);
                }
                dst.Save(outPath, ImageFormat.Png);
            }
            return new Dictionary<string, object>
            {
                { "path", outPath }, { "width", dw }, { "height", dh }, { "sourceWidth", sw }, { "sourceHeight", sh },
                { "pageWidth", sw }, { "pageHeight", sh },
                { "regionPixels", new Dictionary<string, object> { { "x", src.X }, { "y", src.Y }, { "width", src.Width }, { "height", src.Height } } },
                { "zoom", zoom }, { "captureScope", "full-page-content" }, { "mediaType", "image/png" },
                { "highlighted", false }, { "fullPage", false }, { "croppedFromFullPage", true },
                { "sourceMediaType", storedFullPageMediaType }, { "captureEngine", storedFullPageEngine },
                { "browserNative", false }, { "derivedFromNativeFullPage", true }
            };
        }

        private static bool ValidRect(System.Windows.Rect r)
        {
            return !r.IsEmpty && !double.IsNaN(r.Width) && !double.IsInfinity(r.Width) && r.Width > 0 && r.Height > 0 && Math.Abs(r.X) < 1e7 && Math.Abs(r.Y) < 1e7;
        }

        private static string Squash(string s)
        {
            return System.Text.RegularExpressions.Regex.Replace(s ?? "", "\\s+", " ").Trim();
        }

        private static Dictionary<string, object> Find(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            string query = (Str(req, "text") ?? "").Trim();
            if (query.Length == 0) throw new ArgumentException("text is required");
            if (query.Length > 500) throw new ArgumentException("text is too long (maximum 500 characters)");
            int wanted = Math.Max(1, Math.Min(200, Int(req, "occurrence", 1)));
            BrowserSession s = active != null && Native.IsWindow(active.hwnd) ? active : EnsureBrowser(Str(req, "browser"));
            AutomationElement root = AutomationElement.FromHandle(s.hwnd);
            var docs = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
            AutomationElement doc = null;
            double bestArea = -1;
            foreach (AutomationElement d in docs)
            {
                try
                {
                    if (d.Current.IsOffscreen) continue;
                    var r = d.Current.BoundingRectangle;
                    if (!ValidRect(r)) continue;
                    double area = r.Width * r.Height;
                    if (area > bestArea) { bestArea = area; doc = d; }
                }
                catch { }
            }
            if (doc == null) throw new InvalidOperationException("No accessible document is open in the browser");

            var all = doc.FindAll(TreeScope.Subtree, Condition.TrueCondition);
            var groups = new List<AutomationElement>[4];
            for (int i = 0; i < groups.Length; i++) groups[i] = new List<AutomationElement>();
            foreach (AutomationElement e in all)
            {
                try
                {
                    string type = e.Current.ControlType.ProgrammaticName;
                    int group = type == "ControlType.Text" ? 0 : type == "ControlType.Hyperlink" ? 1 : (type == "ControlType.Button" || type == "ControlType.Image") ? 2 : (type == "ControlType.ListItem" || type == "ControlType.DataItem") ? 3 : -1;
                    if (group < 0) continue;
                    string name = e.Current.Name ?? "";
                    if (name.Length < query.Length || name.Length > 4000) continue;
                    if (name.IndexOf(query, StringComparison.OrdinalIgnoreCase) < 0) continue;
                    groups[group].Add(e);
                }
                catch { }
            }
            List<AutomationElement> matches = null;
            string matchKind = "";
            string[] kindNames = { "Text", "Hyperlink", "ButtonOrImage", "ListItem" };
            for (int i = 0; i < groups.Length; i++) { if (groups[i].Count > 0) { matches = groups[i]; matchKind = kindNames[i]; break; } }
            if (matches == null) throw new InvalidOperationException("No accessible text containing \"" + query + "\" was found on the current page");
            if (wanted > matches.Count) throw new InvalidOperationException("Only " + matches.Count + " accessible match(es) found for \"" + query + "\" (occurrence " + wanted + " requested)");
            AutomationElement target = matches[wanted - 1];
            var docRect = doc.Current.BoundingRectangle;
            var rootRect = root.Current.BoundingRectangle;
            if (!ValidRect(rootRect)) rootRect = docRect;

            string method = "";
            object pat = null;
            bool hasScrollItem = false;
            try { hasScrollItem = target.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pat); } catch { hasScrollItem = false; }
            if (hasScrollItem)
            {
                try { ((ScrollItemPattern)pat).ScrollIntoView(); method = "uia-scroll-item"; Thread.Sleep(750); } catch { hasScrollItem = false; method = ""; }
            }
            int attempts = 0;
            bool focused = false;
            for (; attempts < 42; attempts++)
            {
                System.Windows.Rect tr;
                try { tr = target.Current.BoundingRectangle; } catch { break; }
                bool intersects = ValidRect(tr) && tr.Bottom > docRect.Top + 4 && tr.Top < docRect.Bottom - 4;
                bool fully = intersects && tr.Top >= docRect.Top - 4 && tr.Bottom <= docRect.Bottom + 4;
                if (fully || (hasScrollItem && intersects)) break;
                if (hasScrollItem) break;
                if (!focused) { try { doc.SetFocus(); } catch { } focused = true; }
                if (!ValidRect(tr))
                {
                    Press(s.hwnd, 0x22); method = "posted-pagedown";
                }
                else if (tr.Top >= docRect.Bottom - 20 || tr.Top > docRect.Top + docRect.Height * 0.55)
                {
                    Press(s.hwnd, 0x22); method = "posted-pagedown";
                }
                else if (tr.Bottom <= docRect.Top + 20 || tr.Top < docRect.Top)
                {
                    Press(s.hwnd, 0x21); method = "posted-pageup";
                }
                else break;
                Thread.Sleep(340);
            }
            Thread.Sleep(650);
            var finalRect = target.Current.BoundingRectangle;
            bool visible = ValidRect(finalRect) && finalRect.Bottom > docRect.Top + 4 && finalRect.Top < docRect.Bottom - 4;
            double[] highlight = null;
            var bounds = new Dictionary<string, object> { { "x", 0.0 }, { "y", 0.0 }, { "width", 0.0 }, { "height", 0.0 } };
            if (visible && ValidRect(rootRect))
            {
                double x0 = Math.Max(finalRect.Left, Math.Min(finalRect.Left, docRect.Left));
                double x1 = Math.Min(Math.Max(finalRect.Right, docRect.Left), rootRect.Right);
                double y0 = Math.Max(finalRect.Top, Math.Min(finalRect.Top, docRect.Top));
                double y1 = Math.Min(Math.Max(finalRect.Bottom, docRect.Top), Math.Min(docRect.Bottom, rootRect.Bottom));
                if (x1 > Math.Max(x0, rootRect.Left) && y1 > Math.Max(y0, docRect.Top))
                {
                    double nx = (Math.Max(x0, rootRect.Left) - rootRect.Left) / rootRect.Width;
                    double ny = (Math.Max(y0, docRect.Top) - rootRect.Top) / rootRect.Height;
                    double nw = (x1 - Math.Max(x0, rootRect.Left)) / rootRect.Width;
                    double nh = (y1 - Math.Max(y0, docRect.Top)) / rootRect.Height;
                    nx = Math.Max(0, Math.Min(0.995, nx)); ny = Math.Max(0, Math.Min(0.995, ny));
                    nw = Math.Max(0.005, Math.Min(1 - nx, nw)); nh = Math.Max(0.005, Math.Min(1 - ny, nh));
                    highlight = new[] { nx, ny, nw, nh };
                    bounds = new Dictionary<string, object> { { "x", nx }, { "y", ny }, { "width", nw }, { "height", nh } };
                }
            }
            res["kind"] = "find";
            res["session"] = SessionInfo(s);
            res["clipboardUsed"] = false;
            res["pageScaleFactor"] = DefaultPageScale;
            res["image"] = Capture(s, req, highlight);
            res["match"] = new Dictionary<string, object>
            {
                { "text", query }, { "occurrence", wanted }, { "totalAccessibleMatches", matches.Count }, { "matchKind", matchKind },
                { "visible", visible }, { "highlighted", highlight != null }, { "scrollMethod", method ?? "" }, { "scrollAttempts", attempts },
                { "bounds", bounds }
            };
            res["links"] = Links(s.hwnd);
            res["results"] = Results(s.hwnd);
            return res;
        }

        private static Dictionary<string, object> Capture(BrowserSession s, Dictionary<string, object> req, double[] highlight = null)
        {
            string outPath = Path.Combine(dataDir, "shots", DateTime.UtcNow.Ticks.ToString(Inv) + "-" + Guid.NewGuid().ToString("N").Substring(0, 6) + ".png");
            using (Bitmap bmp = Grab(s.hwnd))
            {
                int sw = bmp.Width, sh = bmp.Height;
                if (highlight != null && highlight.Length == 4)
                {
                    float hx = (float)(highlight[0] * sw), hy = (float)(highlight[1] * sh);
                    float hw = (float)(highlight[2] * sw), hh = (float)(highlight[3] * sh);
                    if (hw > 0 && hh > 0)
                    {
                        float pad = Math.Max(3f, sw / 500f);
                        var box = new RectangleF(hx - pad, hy - pad, hw + 2 * pad, hh + 2 * pad);
                        using (var g = Graphics.FromImage(bmp))
                        using (var fill = new SolidBrush(Color.FromArgb(42, 255, 193, 7)))
                        using (var pen = new Pen(Color.FromArgb(255, 255, 184, 0), Math.Max(2.5f, sw / 480f)))
                        {
                            g.SmoothingMode = SmoothingMode.AntiAlias;
                            g.FillRectangle(fill, box);
                            g.DrawRectangle(pen, box.X, box.Y, box.Width, box.Height);
                        }
                    }
                }
                Rectangle src = new Rectangle(0, 0, sw, sh);
                if (Has(req, "region"))
                {
                    var region = req["region"] as Dictionary<string, object>;
                    if (region == null) throw new ArgumentException("region must be an object");
                    double xp = Dbl(region, "x_percent", 0), yp = Dbl(region, "y_percent", 0);
                    double wp = Dbl(region, "width_percent", 100), hp = Dbl(region, "height_percent", 100);
                    if (xp < 0 || yp < 0 || wp <= 0 || hp <= 0 || xp + wp > 100.01 || yp + hp > 100.01)
                        throw new ArgumentException("region percentages must fit inside 0..100 of the current screenshot");
                    int rx = (int)Math.Round(sw * xp / 100.0), ry = (int)Math.Round(sh * yp / 100.0);
                    int rw = Math.Max(1, (int)Math.Round(sw * wp / 100.0)), rh = Math.Max(1, (int)Math.Round(sh * hp / 100.0));
                    if (rx + rw > sw) rw = sw - rx; if (ry + rh > sh) rh = sh - ry;
                    src = new Rectangle(rx, ry, rw, rh);
                }
                double zoom = Math.Max(1.0, Math.Min(4.0, Dbl(req, "zoom", 1.0)));
                int dw = (int)Math.Round(src.Width * zoom), dh = (int)Math.Round(src.Height * zoom);
                using (var dst = new Bitmap(dw, dh, PixelFormat.Format32bppArgb))
                {
                    using (var g = Graphics.FromImage(dst))
                    {
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        g.DrawImage(bmp, new Rectangle(0, 0, dw, dh), src, GraphicsUnit.Pixel);
                    }
                    dst.Save(outPath, ImageFormat.Png);
                }
                return new Dictionary<string, object>
                {
                    { "path", outPath }, { "width", dw }, { "height", dh }, { "sourceWidth", sw }, { "sourceHeight", sh },
                    { "regionPixels", new Dictionary<string, object> { { "x", src.X }, { "y", src.Y }, { "width", src.Width }, { "height", src.Height } } },
                    { "zoom", zoom }, { "captureScope", "current-browser-window" }, { "mediaType", "image/png" }, { "highlighted", highlight != null }
                };
            }
        }

        private static Bitmap Grab(IntPtr hwnd)
        {
            Native.RECT wr; Native.GetWindowRect(hwnd, out wr);
            int w = wr.Right - wr.Left, h = wr.Bottom - wr.Top;
            if (w < 10 || h < 10) throw new InvalidOperationException("Browser window has no drawable area");
            IntPtr src = Native.GetWindowDC(hwnd);
            IntPtr mem = Native.CreateCompatibleDC(src);
            IntPtr hb = Native.CreateCompatibleBitmap(src, w, h);
            IntPtr old = Native.SelectObject(mem, hb);
            try
            {
                if (!Native.PrintWindow(hwnd, mem, 2)) throw new InvalidOperationException("PrintWindow failed");
                using (var tmp = Image.FromHbitmap(hb)) return new Bitmap(tmp);
            }
            finally { Native.SelectObject(mem, old); Native.DeleteObject(hb); Native.DeleteDC(mem); Native.ReleaseDC(hwnd, src); }
        }

        private static List<Dictionary<string, object>> Links(IntPtr hwnd)
        {
            var rows = new List<Dictionary<string, object>>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                AutomationElement root = AutomationElement.FromHandle(hwnd);
                var all = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink));
                foreach (AutomationElement link in all)
                {
                    if (rows.Count >= 60) break;
                    try
                    {
                        string name = link.Current.Name ?? "";
                        object pat;
                        if (!link.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) continue;
                        string url = ((ValuePattern)pat).Current.Value ?? "";
                        Uri uri;
                        if (!Uri.TryCreate(url, UriKind.Absolute, out uri) || (uri.Scheme != "http" && uri.Scheme != "https")) continue;
                        if (!seen.Add(url)) continue;
                        if (name.Length > 180) name = name.Substring(0, 180) + "…";
                        rows.Add(new Dictionary<string, object> { { "title", name.Trim() }, { "url", url } });
                    }
                    catch { }
                }
            }
            catch { }
            return rows;
        }

        private static bool IsGoogleResult(string url, string name)
        {
            Uri uri;
            if (!Uri.TryCreate(url, UriKind.Absolute, out uri) || uri.Scheme != "https") return false;
            if (!uri.Host.EndsWith("google.com", StringComparison.OrdinalIgnoreCase)) return false;
            if (uri.AbsolutePath != "/goto" && uri.AbsolutePath != "/url") return false;
            string n = (name ?? "").Trim();
            if (n.Length == 0) return false;
            if (n.StartsWith("Перевести эту страницу", StringComparison.OrdinalIgnoreCase) || n.StartsWith("Translate this page", StringComparison.OrdinalIgnoreCase)) return false;
            if (n == "Всё о Google" || n == "About Google") return false;
            return true;
        }

        private static bool IsResultLink(AutomationElement link, out string name, out string url)
        {
            name = ""; url = "";
            try
            {
                name = link.Current.Name ?? "";
                object pat;
                if (!link.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) return false;
                url = ((ValuePattern)pat).Current.Value ?? "";
                return IsGoogleResult(url, name);
            }
            catch { return false; }
        }

        private static List<Dictionary<string, object>> Results(IntPtr hwnd)
        {
            var rows = new List<Dictionary<string, object>>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                AutomationElement root = AutomationElement.FromHandle(hwnd);
                var all = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink));
                foreach (AutomationElement link in all)
                {
                    string name, url;
                    if (!IsResultLink(link, out name, out url)) continue;
                    if (!seen.Add(name + "\n" + url)) continue;
                    if (name.Length > 220) name = name.Substring(0, 220) + "…";
                    rows.Add(new Dictionary<string, object> { { "result", rows.Count + 1 }, { "title", name.Trim() }, { "url", url } });
                    if (rows.Count >= 40) break;
                }
            }
            catch { }
            return rows;
        }

        private static bool InvokeResult(IntPtr hwnd, int index)
        {
            try
            {
                AutomationElement root = AutomationElement.FromHandle(hwnd);
                var all = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink));
                int n = 0;
                foreach (AutomationElement link in all)
                {
                    string name, url;
                    if (!IsResultLink(link, out name, out url)) continue;
                    n++;
                    if (n != index) continue;
                    object pat;
                    if (!link.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) return false;
                    ((InvokePattern)pat).Invoke();
                    return true;
                }
            }
            catch { }
            return false;
        }

        private static void CloseBrowser()
        {
            BrowserSession s = active;
            active = null;
            ClearStoredFullPage();
            if (s == null) return;
            try
            {
                if (Native.IsWindow(s.hwnd))
                {
                    Native.PostMessage(s.hwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                    var until = DateTime.UtcNow.AddSeconds(4);
                    while (DateTime.UtcNow < until && Native.IsWindow(s.hwnd)) Thread.Sleep(80);
                }
                if (Native.IsWindow(s.hwnd))
                {
                    try { using (var p = Process.GetProcessById(s.pid)) { if (!p.HasExited) p.Kill(); } } catch { }
                }
            }
            catch { }
        }
    }
}
