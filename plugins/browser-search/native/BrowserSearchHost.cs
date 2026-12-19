// Browser Search native host for Windows.
// Runs an ordinary installed Firefox or Microsoft Edge in a dedicated,
// non-displayed desktop of the interactive window station. The browser keeps
// rendering and its normal profile is not incognito. The user's desktop, input
// queue and clipboard are never written to. The browser window is placed outside
// every monitor.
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
        private const string Version = "0.3.0-alpha.6";
        private const int SnapshotLimitPx = 2048;
        // Successful warm calls take roughly 0.1-3.6 s on the reference machine.
        // This guard bounds the rare stalled native action so a tool call cannot
        // wait for minutes. A small margin is reserved for serialization and
        // attachment delivery so the end-to-end tool call stays within 5 s.
        private const int RequestBudgetMs = 4950;
        private const double DefaultPageScale = 1.30;
        private const uint WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_CLOSE = 0x0010;
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
        private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
        private static string dataDir, desktopName;
        private static IntPtr desktop;
        private static BrowserSession active;
        private static string storedFullPagePath, storedFullPageEngine, storedFullPageMediaType;
        private static int storedFullPageWidth, storedFullPageHeight;
        // Top-left pixel of the next automatically offered tile, or -1 when every
        // tile has been returned. Tiles are delivered row by row, top to bottom.
        private static int nextContinuationX = -1, nextContinuationY = -1;
        private static readonly Stopwatch RequestTimer = new Stopwatch();
        private static readonly List<string> TimingMarks = new List<string>();
        private static long LastTimingMark;

        private static void BeginTiming() { RequestTimer.Restart(); TimingMarks.Clear(); LastTimingMark = 0; }
        private static void MarkTiming(string label)
        {
            long now = RequestTimer.ElapsedMilliseconds;
            TimingMarks.Add(label + "=" + (now - LastTimingMark));
            if (debugTiming) Console.Error.WriteLine("TIMING " + now.ToString(Inv) + "ms " + label);
            LastTimingMark = now;
        }
        private static readonly bool debugTiming = Environment.GetEnvironmentVariable("DSH_BROWSER_SEARCH_DEBUG_TIMING") == "1";

        private static void BudgetSleep(int ms)
        {
            if (RequestTimer.ElapsedMilliseconds + ms > RequestBudgetMs - 30)
                throw new TimeoutException("The native browser operation reached its latency guard. The private browser instance is reset; retry the request.");
            Thread.Sleep(ms);
        }

        private static bool BudgetExpired() { return RequestTimer.ElapsedMilliseconds >= RequestBudgetMs; }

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
                BeginTiming();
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
                res["durationMs"] = RequestTimer.ElapsedMilliseconds;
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
            else throw new ArgumentException("Unsupported browser: " + browser);
            foreach (string p in paths) if (File.Exists(p)) return p;
            return null;
        }

        private static Dictionary<string, object> InstalledBrowsers()
        {
            var dict = new Dictionary<string, object>();
            foreach (string id in new[] { "firefox", "edge" })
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
                { "edge", "Built-in Settings and more > Screenshot > Capture full page, then Save. JPEG." }
            };
            res["fullPageAssembly"] = "produced by the installed browser; no host-side viewport stitching";
            res["stitchedByHost"] = false;
            res["defaultCapture"] = "auto";
            res["snapshotLimitPx"] = SnapshotLimitPx;
            res["defaultPolicy"] = "Firefox/Edge native full-page screenshot when both sides fit within 2048px; otherwise a bounded snapshot of the first tile with browser_view({continuation:true}) for unseen tiles. full_page:true is an explicit whole-page opt-in.";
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
                "user_pref(\"layout.css.devPixelsPerPx\", \"1.30\");",
                // Firefox's own automation opt-out for the first-run terms-of-use
                // spotlight. Without it a new private profile can sit on a welcome
                // overlay for several seconds before the toolbar is available.
                "user_pref(\"browser.preonboarding.enabled\", false);",
                "user_pref(\"termsofuse.bypassNotification\", true);"
            }) sb.AppendLine(line);

            // The dedicated profile saves built-in Screenshot output only inside this
            // host's temporary folder. Firefox creates the final directory itself.
            sb.AppendLine("user_pref(\"browser.download.useDownloadDir\", true);");
            // Saving the built-in Screenshot through Download must not pop open
            // Firefox's Downloads panel. If it stays open, the next posted Enter
            // in the address bar triggers the Windows default error beep.
            // Firefox opens the panel once even with alwaysOpenPanel=false while
            // panel.shown is false, so mark that first-run onboarding as done.
            sb.AppendLine("user_pref(\"browser.download.alwaysOpenPanel\", false);");
            sb.AppendLine("user_pref(\"browser.download.panel.shown\", true);");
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

        private static BrowserSession StartBrowser(string browser, string requested, string initialUrl)
        {
            string exe = FindExe(browser);
            if (exe == null) throw new InvalidOperationException("Browser is not installed: " + browser);
            if (string.IsNullOrEmpty(initialUrl)) initialUrl = "https://www.google.com/";
            string profile = Path.Combine(dataDir, "profiles", browser);
            if (browser == "firefox") WriteFirefoxProfile(profile);
            else
            {
                Directory.CreateDirectory(profile);
                if (browser == "edge") WriteEdgeProfile(profile);
            }
            MarkTiming("profile");
            string cmd;
            int logicalWidth = (int)Math.Round(1440 / DefaultPageScale), logicalHeight = (int)Math.Round(900 / DefaultPageScale);
            if (browser == "firefox")
                cmd = "\"" + exe + "\" -no-remote -new-instance -profile \"" + profile + "\" -width " + logicalWidth + " -height " + logicalHeight + " \"" + initialUrl + "\"";
            else
            {
                string firstRun = browser == "edge" ? "msEdgeFirstRunExperience," : "";
                cmd = "\"" + exe + "\" --user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check --disable-sync --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --force-device-scale-factor=1.30 --disable-features=" + firstRun + "CalculateNativeWinOcclusion --window-size=" + logicalWidth + "," + logicalHeight + " --window-position=-24000,80 --new-window --lang=en-US \"" + initialUrl + "\"";
            }
            var before = BrowserWindows(browser);
            var si = new Native.STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(Native.STARTUPINFO));
            si.lpDesktop = Marshal.StringToHGlobalUni("WinSta0\\" + desktopName);
            Native.PROCESS_INFORMATION pi;
            if (!Native.CreateProcess(null, new StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, false, 0x00000008, IntPtr.Zero, Path.GetDirectoryName(exe), ref si, out pi))
                throw new InvalidOperationException("CreateProcess failed: " + Marshal.GetLastWin32Error());
            MarkTiming("createProcess");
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
            MarkTiming("waitWindow");
            uint pid; Native.GetWindowThreadProcessId(hwnd, out pid);
            var s = new BrowserSession { browser = browser, executable = exe, profile = profile, pid = (int)pid, rootPid = pi.dwProcessId, hwnd = hwnd, width = 1440, height = 900 };
            active = s;
            if (browser == "firefox") ThreadPool.QueueUserWorkItem(delegate { try { DismissFirefoxOnboarding(hwnd, 1800); } catch { } });
            MarkTiming("browserReady");
            return s;
        }

        private static void DismissFirefoxOnboarding(IntPtr hwnd, int waitMs)
        {
            var deadline = Stopwatch.StartNew();
            while (deadline.ElapsedMilliseconds < waitMs)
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
                            if (b.TryGetCurrentPattern(InvokePattern.Pattern, out pat))
                            {
                                ((InvokePattern)pat).Invoke();
                                return;
                            }
                        }
                    }
                }
                catch { }
                Thread.Sleep(120);
            }
        }

        private static bool CanReuseActive(string requested)
        {
            if (active == null || !Native.IsWindow(active.hwnd)) return false;
            return requested == null || requested == "auto" || requested == active.browser;
        }

        private static BrowserSession EnsureBrowser(string requested, string initialUrl = null)
        {
            if (requested == null || requested == "auto") requested = active != null ? active.browser : (FindExe("firefox") != null ? "firefox" : FindExe("edge") != null ? "edge" : "auto");
            if (requested == "auto") throw new InvalidOperationException("No supported browser is installed");
            if (active != null && active.browser == requested && Native.IsWindow(active.hwnd)) return active;
            CloseBrowser();
            MarkTiming("closeOld");
            BrowserSession started = StartBrowser(requested, requested, initialUrl);
            MarkTiming("startup");
            return started;
        }

        private static Dictionary<string, object> SessionInfo(BrowserSession s)
        {
            return new Dictionary<string, object> { { "browser", s.browser }, { "title", TitleOf(s.hwnd) }, { "pid", s.pid }, { "profileIsDedicated", true }, { "incognito", false } };
        }

        private static void SetAddress(string value, BrowserSession s)
        {
            AutomationElement bar = null;
            ValuePattern valuePattern = null;
            var findSw = Stopwatch.StartNew();
            while (findSw.ElapsedMilliseconds < 2500 && !BudgetExpired())
            {
                try
                {
                    AutomationElement root = AutomationElement.FromHandle(s.hwnd);
                    if (s.browser == "firefox")
                        bar = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "urlbar-input"));
                    else
                    {
                        bar = null;
                        var edits = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit));
                        foreach (AutomationElement ed in edits) if (ed.Current.ClassName == "OmniboxViewViews") { bar = ed; break; }
                    }
                    object pattern;
                    if (bar != null && bar.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
                    {
                        valuePattern = (ValuePattern)pattern;
                        break;
                    }
                }
                catch { bar = null; valuePattern = null; }
                Thread.Sleep(30);
            }
            if (bar == null || valuePattern == null) throw new InvalidOperationException("Native browser address field was not found or was not ready for ValuePattern");
            MarkTiming("addrFind");
            RunUiaAsync("Address SetValue", delegate { valuePattern.SetValue(value); });
            var valueWait = Stopwatch.StartNew();
            bool valueApplied = false;
            while (valueWait.ElapsedMilliseconds < 2000)
            {
                try { if (valuePattern.Current.Value == value) { valueApplied = true; break; } } catch { }
                Thread.Sleep(15);
            }
            if (!valueApplied) throw new TimeoutException("Native browser address field did not accept the address in time");
            MarkTiming("addrValueApplied");
            RunUiaAsync("Address SetFocus", delegate { bar.SetFocus(); });
            var focusWait = Stopwatch.StartNew();
            bool focused = false;
            while (focusWait.ElapsedMilliseconds < 2000)
            {
                try { if (bar.Current.HasKeyboardFocus) { focused = true; break; } } catch { }
                Thread.Sleep(15);
            }
            if (!focused) throw new TimeoutException("Native browser address field did not take focus in time");
            MarkTiming("addrFocusApplied");
            Press(s.hwnd, 0x0D);
            MarkTiming("addrEnter");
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
                if (BudgetExpired()) return;
                if (sw.ElapsedMilliseconds >= minMs && done(TitleOf(s.hwnd))) break;
                Thread.Sleep(40);
            }
        }

        private static bool LooksLikeLoadedTitle(string title)
        {
            string t = (title ?? "").Trim();
            if (t.Length == 0) return false;
            if (t == "Mozilla Firefox" || t == "Microsoft Edge" || t == "Google" || t == "New Tab" || t == "Новая вкладка" || t == "about:blank") return false;
            if (t.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || t.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) return false;
            if (t.StartsWith("Google —", StringComparison.Ordinal) || t.StartsWith("Google - Personal", StringComparison.Ordinal)) return false;
            return true;
        }

        private static void WaitForStableTitle(BrowserSession s, int maxMs, int stableMs)
        {
            var sw = Stopwatch.StartNew();
            string last = "";
            long stableSince = 0;
            while (sw.ElapsedMilliseconds < maxMs)
            {
                if (BudgetExpired()) return;
                string current = TitleOf(s.hwnd);
                if (!LooksLikeLoadedTitle(current)) { last = ""; stableSince = 0; }
                else if (current != last) { last = current; stableSince = sw.ElapsedMilliseconds; }
                else if (sw.ElapsedMilliseconds - stableSince >= stableMs) return;
                Thread.Sleep(30);
            }
        }

        private static Dictionary<string, object> Search(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            string query = Str(req, "query");
            if (string.IsNullOrWhiteSpace(query)) throw new ArgumentException("query is required");
            ClearStoredFullPage();
            string requested = Str(req, "browser");
            bool reused = CanReuseActive(requested);
            string targetBrowser = reused ? active.browser : (requested == "firefox" || requested == "edge" ? requested : (FindExe("firefox") != null ? "firefox" : "edge"));
            // A cold call launches straight at the results URL, so startup overlaps
            // navigation. A warm call enters the same URL through the address bar.
            // Edge's native Web capture renders the lighter Google Web-results view
            // consistently inside the latency budget; Firefox keeps its normal
            // Google results layout and search entry behavior.
            string searchUrl = "https://www.google.com/search?q=" + Uri.EscapeDataString(query);
            if (targetBrowser == "edge") searchUrl += "&udm=14&hl=en";
            BrowserSession s = EnsureBrowser(requested, searchUrl);
            MarkTiming("ensure");
            if (reused)
            {
                SetAddress(searchUrl, s);
                MarkTiming("setAddress");
            }
            WaitForTitle(s, t => t.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0, 0, 10000);
            MarkTiming("waitTitle");
            // Google updates its title before its results and scripts settle. A
            // native Firefox full-page render requested during that window can
            // stall; Edge can also start a slow native render before the live
            // results settle. Let both live results layouts finish first.
            BudgetSleep(2200);
            MarkTiming("searchSettle");
            Dictionary<string, object> described = Describe(s, req, res, "search");
            MarkTiming("describe");
            return described;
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
                MarkTiming("invokeResult");
                WaitForTitle(current, t => !string.IsNullOrEmpty(t) && t != before, 0, 3500);
                MarkTiming("waitTitle");
                BudgetSleep(1050);
                MarkTiming("navigationSettle");
                Dictionary<string, object> resulted = Describe(current, req, res, "fetch");
                MarkTiming("describe");
                return resulted;
            }
            string url = Str(req, "url");
            Uri uri;
            if (string.IsNullOrWhiteSpace(url) || !Uri.TryCreate(url, UriKind.Absolute, out uri) || (uri.Scheme != "http" && uri.Scheme != "https"))
                throw new ArgumentException("url must be an absolute http(s) URL");
            string requested = Str(req, "browser");
            bool reused = CanReuseActive(requested);
            BrowserSession s = EnsureBrowser(requested, uri.AbsoluteUri);
            MarkTiming("ensure");
            if (reused)
            {
                string old = TitleOf(s.hwnd);
                SetAddress(uri.AbsoluteUri, s);
                MarkTiming("setAddress");
                WaitForTitle(s, t => !string.IsNullOrEmpty(t) && t != old, 0, 2800);
            }
            else
            {
                WaitForStableTitle(s, 9000, 180);
            }
            MarkTiming("waitTitle");
            BudgetSleep(1050);
            MarkTiming("navigationSettle");
            Dictionary<string, object> described = Describe(s, req, res, "fetch");
            MarkTiming("describe");
            return described;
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
                if (Has(req, "full_page") && !Convert.ToBoolean(req["full_page"]))
                {
                    res["image"] = Capture(s, req);
                }
                else
                {
                    bool explicitFull = Has(req, "full_page") && Convert.ToBoolean(req["full_page"]);
                    Dictionary<string, object> native = CaptureNativeFullPage(s);
                    MarkTiming("capture");
                    if (!explicitFull && (storedFullPageWidth > SnapshotLimitPx || storedFullPageHeight > SnapshotLimitPx))
                    {
                        // Large pages never return their whole native raster by
                        // default. Only the first bounded tile is shown; the rest
                        // stays in the original browser-saved file for continuation.
                        res["image"] = CaptureBoundedSnapshot("auto-snapshot", true);
                    }
                    else
                    {
                        native["selection"] = explicitFull ? "explicit-full" : "auto-full";
                        native["defaultLimitPx"] = SnapshotLimitPx;
                        res["image"] = native;
                    }
                    MarkTiming("snapshotCrop");
                }
            }
            res["links"] = Links(s.hwnd);
            MarkTiming("links");
            res["results"] = Results(s.hwnd);
            MarkTiming("results");
            return res;
        }

        private static void ClearStoredFullPage()
        {
            storedFullPagePath = null;
            storedFullPageEngine = null;
            storedFullPageMediaType = null;
            storedFullPageWidth = 0;
            storedFullPageHeight = 0;
            nextContinuationX = -1;
            nextContinuationY = -1;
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
                if (BudgetExpired()) return null;
                try
                {
                    AutomationElement root = AutomationElement.FromHandle(hwnd);
                    AutomationElement found = finder(root);
                    if (found != null) return found;
                }
                catch { }
                if (sw.ElapsedMilliseconds >= timeoutMs) return null;
                Thread.Sleep(45);
            }
        }

        private static void InvokeNative(AutomationElement el, string label)
        {
            object pat;
            if (el == null || !el.TryGetCurrentPattern(InvokePattern.Pattern, out pat))
                throw new InvalidOperationException("The browser's native control supports no Invoke action: " + label);
            ((InvokePattern)pat).Invoke();
        }

        private static volatile string asyncUiaError;
        private static int pendingUiaActions;

        private static void RunUiaAsync(string label, Action action)
        {
            Interlocked.Increment(ref pendingUiaActions);
            ThreadPool.QueueUserWorkItem(delegate
            {
                try { action(); }
                catch (Exception ex) { asyncUiaError = label + ": " + ex.Message; }
                finally { Interlocked.Decrement(ref pendingUiaActions); }
            });
        }

        private static void WaitForPendingUia(int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (Interlocked.CompareExchange(ref pendingUiaActions, 0, 0) > 0)
            {
                if (sw.ElapsedMilliseconds >= timeoutMs || BudgetExpired()) throw new TimeoutException("Native browser UI actions did not finish in time");
                Thread.Sleep(8);
            }
        }

        private static void InvokeNativeAsync(AutomationElement el, string label)
        {
            object pat;
            if (el == null || !el.TryGetCurrentPattern(InvokePattern.Pattern, out pat))
                throw new InvalidOperationException("The browser's native control supports no Invoke action: " + label);
            InvokePattern invoke = (InvokePattern)pat;
            RunUiaAsync(label, delegate { invoke.Invoke(); });
        }

        private static void ExpandNativeAsync(AutomationElement el, string label)
        {
            object pat;
            if (el == null || !el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat))
                throw new InvalidOperationException(label + ": ExpandCollapsePattern is unavailable");
            ExpandCollapsePattern expand = (ExpandCollapsePattern)pat;
            RunUiaAsync(label, delegate { expand.Expand(); });
        }

        private static void SelectNativeAsync(AutomationElement el, string label)
        {
            object pat;
            if (el == null || !el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat))
                throw new InvalidOperationException(label + ": SelectionItemPattern is unavailable");
            SelectionItemPattern select = (SelectionItemPattern)pat;
            RunUiaAsync(label, delegate { select.Select(); });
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
            MarkTiming("ffShotButton");
            InvokeNativeAsync(shot, "Firefox Screenshot");
            MarkTiming("ffShotInvoke");

            AutomationElement full = WaitForAutomation(s.hwnd, root =>
            {
                AutomationElement el = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "full-page"));
                return Ready(el) ? el : null;
            }, 20000);
            if (full == null) throw new TimeoutException("Firefox's Screenshot panel did not offer its full-page action");
            MarkTiming("ffFullReady");
            InvokeNativeAsync(full, "Firefox Save full page");
            MarkTiming("ffFullInvoke");

            AutomationElement download = WaitForAutomation(s.hwnd, FindFirefoxDownloadToolbar, 240000);
            if (download == null) throw new TimeoutException("Firefox did not finish rendering the full-page preview");
            MarkTiming("ffPreviewRendered");
            InvokeNativeAsync(download, "Firefox Download");
            MarkTiming("ffDownloadInvoke");

            SavedNativeImage saved = WaitForNativeImage(nativeDir, before, 60000);
            MarkTiming("ffFileSaved");
            WaitForPendingUia(3500);
            MarkTiming("uiaDrained");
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
                InvokeNativeAsync(close, "Edge Web capture Close");
                var sw = Stopwatch.StartNew();
                while (sw.ElapsedMilliseconds < 10000)
                {
                    if (BudgetExpired()) return false;
                    Thread.Sleep(35);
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
            MarkTiming("edgeMenuFound");
            ExpandNativeAsync(menu, "Edge main menu expand");
            MarkTiming("edgeMenuExpanded");

            AutomationElement screenshotItem = WaitForAutomation(s.hwnd, root =>
            {
                foreach (AutomationElement item in root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem)))
                {
                    try { if (item.Current.Name == "Screenshot" && Ready(item)) return item; } catch { }
                }
                return null;
            }, 12000);
            if (screenshotItem == null) throw new TimeoutException("Edge's built-in Screenshot menu item was not found");
            MarkTiming("edgeShotItemFound");
            InvokeNativeAsync(screenshotItem, "Edge menu Screenshot");
            MarkTiming("edgeShotInvoke");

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
            MarkTiming("edgeFullOptionFound");
            SelectNativeAsync(full, "Edge Capture full page");
            MarkTiming("edgeFullSelected");

            AutomationElement save = WaitForAutomation(s.hwnd, root =>
            {
                AutomationElement el = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "save_button_id"));
                return Ready(el) ? el : null;
            }, 240000);
            if (save == null) throw new TimeoutException("Edge did not finish rendering the full-page capture");
            MarkTiming("edgeRendered");
            InvokeNativeAsync(save, "Edge Web capture Save");
            MarkTiming("edgeSaveInvoke");

            SavedNativeImage saved = WaitForNativeImage(nativeDir, before, 60000);
            MarkTiming("edgeFileSaved");
            if (!CloseEdgeCaptureEditor(s)) throw new InvalidOperationException("Edge saved the capture, but its Web capture editor did not close");
            MarkTiming("edgeEditorClosed");
            WaitForPendingUia(3500);
            MarkTiming("uiaDrained");
            return StoreNativeImage("edge-web-capture", saved);
        }

        private static Dictionary<string, object> CaptureNativeFullPage(BrowserSession s)
        {
            if (s.browser != "firefox" && s.browser != "edge")
                throw new NotSupportedException("A native full-page screenshot is available in installed Firefox and Microsoft Edge. This browser has no supported full-page screenshot command; omit full_page or pass full_page:false for a viewport capture.");
            try
            {
                asyncUiaError = null;
                MarkTiming("beforeCapture");
                if (s.browser == "firefox") return CaptureWithFirefoxScreenshotUI(s);
                return CaptureWithEdgeWebCaptureUI(s);
            }
            catch (Exception ex)
            {
                // An interrupted native capture can leave its editor open. Reset the
                // private browser instance so the next tool call starts cleanly.
                CloseBrowser(BudgetExpired() || RequestTimer.ElapsedMilliseconds >= RequestBudgetMs - 350);
                throw new InvalidOperationException("The browser's native full-page screenshot failed: " + ex.Message + (asyncUiaError != null ? " Background UI action: " + asyncUiaError : ""), ex);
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
            ((Dictionary<string, object>)res["image"])["selection"] = "explicit-full";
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
                if (BudgetExpired()) return null;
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
                        if (sw.ElapsedMilliseconds - stableSince < 110) continue;
                        SavedNativeImage info = InspectSavedImage(path);
                        if (info != null) return info;
                    }
                }
                Thread.Sleep(25);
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
            nextContinuationX = -1;
            nextContinuationY = -1;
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

        private static Dictionary<string, object> StoredFullPageResult(string selection)
        {
            if (string.IsNullOrEmpty(storedFullPagePath) || !File.Exists(storedFullPagePath))
                throw new InvalidOperationException("No saved browser-native full-page screenshot is available. Run browser_search or browser_fetch first.");
            string format = storedFullPageMediaType == "image/jpeg" ? "JPEG" : "PNG";
            return new Dictionary<string, object>
            {
                { "path", storedFullPagePath }, { "width", storedFullPageWidth }, { "height", storedFullPageHeight },
                { "sourceWidth", storedFullPageWidth }, { "sourceHeight", storedFullPageHeight },
                { "bytes", new FileInfo(storedFullPagePath).Length },
                { "mediaType", storedFullPageMediaType }, { "format", format }, { "zoom", 1.0 },
                { "fullPage", true }, { "contentOnly", true }, { "captureScope", "full-page-content" },
                { "captureEngine", storedFullPageEngine }, { "browserNative", true }, { "stitchedByHost", false },
                { "highlighted", false }, { "selection", selection }, { "defaultLimitPx", SnapshotLimitPx }
            };
        }

        private static int TileColumns()
        {
            return (storedFullPageWidth + SnapshotLimitPx - 1) / SnapshotLimitPx;
        }

        private static int TilesRemainingFrom(int x, int y)
        {
            if (x < 0 || y < 0 || x >= storedFullPageWidth || y >= storedFullPageHeight) return 0;
            int cols = TileColumns();
            int rows = (storedFullPageHeight + SnapshotLimitPx - 1) / SnapshotLimitPx;
            int index = (y / SnapshotLimitPx) * cols + (x / SnapshotLimitPx);
            return Math.Max(0, cols * rows - index);
        }

        private static Dictionary<string, object> NextSliceInfo()
        {
            if (nextContinuationX < 0 || nextContinuationY < 0 || nextContinuationX >= storedFullPageWidth || nextContinuationY >= storedFullPageHeight) return null;
            return new Dictionary<string, object>
            {
                { "x", nextContinuationX }, { "y", nextContinuationY },
                { "width", Math.Min(SnapshotLimitPx, storedFullPageWidth - nextContinuationX) },
                { "height", Math.Min(SnapshotLimitPx, storedFullPageHeight - nextContinuationY) }
            };
        }

        private static void AdvanceContinuationAfter(int x, int y)
        {
            int nx = x + SnapshotLimitPx, ny = y;
            if (nx >= storedFullPageWidth) { nx = 0; ny = y + SnapshotLimitPx; }
            if (nx >= storedFullPageWidth || ny >= storedFullPageHeight) { nx = -1; ny = -1; }
            nextContinuationX = nx;
            nextContinuationY = ny;
        }

        private static void AddContinuationMetadata(Dictionary<string, object> result)
        {
            Dictionary<string, object> next = NextSliceInfo();
            result["continuationAvailable"] = next != null;
            result["nextSlice"] = next;
            result["remainingTiles"] = TilesRemainingFrom(nextContinuationX, nextContinuationY);
        }

        private static Dictionary<string, object> CaptureBoundedSnapshot(string selection, bool advanceSequence)
        {
            if (string.IsNullOrEmpty(storedFullPagePath) || !File.Exists(storedFullPagePath))
                throw new InvalidOperationException("No saved browser-native full-page screenshot is available. Run browser_search or browser_fetch first.");
            int w = Math.Min(SnapshotLimitPx, storedFullPageWidth);
            int h = Math.Min(SnapshotLimitPx, storedFullPageHeight);
            Dictionary<string, object> result = SaveStoredCrop(new Rectangle(0, 0, w, h), 1.0, "snapshot");
            result["selection"] = selection;
            result["snapshot"] = true;
            result["snapshotMaxPx"] = SnapshotLimitPx;
            result["snapshotReason"] = "saved-page-exceeds-2048px";
            result["autoSnapshot"] = selection == "auto-snapshot";
            result["continuation"] = false;
            result["truncatedWidth"] = storedFullPageWidth > w;
            result["truncatedHeight"] = storedFullPageHeight > h;
            if (advanceSequence) AdvanceContinuationAfter(0, 0);
            else if (nextContinuationX < 0) result["allPartsAlreadyReturned"] = true;
            AddContinuationMetadata(result);
            return result;
        }

        private static Dictionary<string, object> CaptureContinuation()
        {
            if (string.IsNullOrEmpty(storedFullPagePath) || !File.Exists(storedFullPagePath))
                throw new InvalidOperationException("No saved browser-native full-page screenshot is available. Run browser_search or browser_fetch first.");
            if (nextContinuationX < 0 || nextContinuationY < 0)
                throw new InvalidOperationException("No unseen continuation tile remains. The saved page has already been returned in full or all of its tiles have been delivered.");
            int x = nextContinuationX, y = nextContinuationY;
            int w = Math.Min(SnapshotLimitPx, storedFullPageWidth - x);
            int h = Math.Min(SnapshotLimitPx, storedFullPageHeight - y);
            Dictionary<string, object> result = SaveStoredCrop(new Rectangle(x, y, w, h), 1.0, "continuation");
            result["selection"] = "continuation";
            result["snapshot"] = true;
            result["snapshotMaxPx"] = SnapshotLimitPx;
            result["snapshotReason"] = "saved-page-exceeds-2048px";
            result["autoSnapshot"] = false;
            result["continuation"] = true;
            result["truncatedWidth"] = storedFullPageWidth > x + w;
            result["truncatedHeight"] = storedFullPageHeight > y + h;
            AdvanceContinuationAfter(x, y);
            AddContinuationMetadata(result);
            return result;
        }

        private static Dictionary<string, object> View(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            BrowserSession s = active != null && Native.IsWindow(active.hwnd) ? active : EnsureBrowser(Str(req, "browser"));
            string scroll = Str(req, "scroll");
            int pages = Int(req, "pages", 1);
            bool wantsFull = Has(req, "full_page") && Convert.ToBoolean(req["full_page"]);
            bool wantsContinuation = Has(req, "continuation") && Convert.ToBoolean(req["continuation"]);
            bool storedAvailable = !string.IsNullOrEmpty(storedFullPagePath) && File.Exists(storedFullPagePath);
            if (scroll != null && (wantsFull || wantsContinuation))
                throw new ArgumentException("full_page and continuation cannot be combined with scroll; use region and zoom for an explicit crop of the live viewport");
            if (scroll == null && wantsFull && wantsContinuation)
                throw new ArgumentException("Pass either full_page:true or continuation:true, not both");
            if (scroll == null && wantsFull)
            {
                if (Has(req, "region") || Has(req, "zoom")) throw new ArgumentException("full_page:true returns the complete saved image unchanged; do not combine it with region or zoom");
                Dictionary<string, object> whole = StoredFullPageResult("explicit-full");
                nextContinuationX = -1;
                nextContinuationY = -1;
                res["kind"] = "view";
                res["session"] = SessionInfo(s);
                res["clipboardUsed"] = false;
                res["pageScaleFactor"] = DefaultPageScale;
                res["image"] = whole;
                res["links"] = Links(s.hwnd);
                res["results"] = Results(s.hwnd);
                return res;
            }
            if (scroll == null && wantsContinuation)
            {
                if (Has(req, "region") || Has(req, "zoom")) throw new ArgumentException("continuation:true returns the next unseen tile at 1:1 pixels; do not combine it with region or zoom");
                res["kind"] = "view";
                res["session"] = SessionInfo(s);
                res["clipboardUsed"] = false;
                res["pageScaleFactor"] = DefaultPageScale;
                res["image"] = CaptureContinuation();
                res["links"] = Links(s.hwnd);
                res["results"] = Results(s.hwnd);
                return res;
            }
            if (scroll == null && storedAvailable && (Has(req, "region") || Has(req, "zoom")))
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
            if (scroll == null && storedAvailable)
            {
                // No arguments never returns an oversized page whole. A saved page
                // within the limit is returned unchanged; a larger one gives only
                // its first bounded tile. Whole-page reads must be explicit.
                res["kind"] = "view";
                res["session"] = SessionInfo(s);
                res["clipboardUsed"] = false;
                res["pageScaleFactor"] = DefaultPageScale;
                if (storedFullPageWidth <= SnapshotLimitPx && storedFullPageHeight <= SnapshotLimitPx)
                {
                    Dictionary<string, object> whole = StoredFullPageResult("auto-full");
                    nextContinuationX = -1;
                    nextContinuationY = -1;
                    res["image"] = whole;
                }
                else res["image"] = CaptureBoundedSnapshot("auto-snapshot", false);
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

        private static Dictionary<string, object> SaveStoredCrop(Rectangle src, double zoom, string label)
        {
            // Rectangular crop and optional pixel enlargement of the browser's
            // original saved screenshot. No rows are assembled from captures and
            // the stored original is never modified.
            int sw = storedFullPageWidth, sh = storedFullPageHeight;
            int dw = (int)Math.Round(src.Width * zoom), dh = (int)Math.Round(src.Height * zoom);
            string outPath = Path.Combine(dataDir, "shots", DateTime.UtcNow.Ticks.ToString(Inv) + "-" + Guid.NewGuid().ToString("N").Substring(0, 6) + "-" + label + ".png");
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
                { "pageWidth", sw }, { "pageHeight", sh }, { "format", "PNG" },
                { "regionPixels", new Dictionary<string, object> { { "x", src.X }, { "y", src.Y }, { "width", src.Width }, { "height", src.Height } } },
                { "zoom", zoom }, { "captureScope", "full-page-content" }, { "mediaType", "image/png" },
                { "highlighted", false }, { "fullPage", false }, { "croppedFromFullPage", true },
                { "sourceMediaType", storedFullPageMediaType }, { "sourceFormat", storedFullPageMediaType == "image/jpeg" ? "JPEG" : "PNG" },
                { "captureEngine", storedFullPageEngine }, { "browserNative", false }, { "derivedFromNativeFullPage", true },
                { "stitchedByHost", false }
            };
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
            Dictionary<string, object> result = SaveStoredCrop(src, zoom, "region");
            result["selection"] = "region";
            result["snapshot"] = false;
            result["continuation"] = false;
            Dictionary<string, object> next = NextSliceInfo();
            result["continuationAvailable"] = next != null;
            result["nextSlice"] = next;
            return result;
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
            AutomationElement doc = null;
            var docWatch = Stopwatch.StartNew();
            while (doc == null && docWatch.ElapsedMilliseconds < 1800 && !BudgetExpired())
            {
                try
                {
                    AutomationElement lookupRoot = AutomationElement.FromHandle(s.hwnd);
                    var docs = lookupRoot.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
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
                }
                catch { doc = null; }
                if (doc == null) Thread.Sleep(40);
            }
            if (doc == null) throw new InvalidOperationException("No accessible document is open in the browser");
            AutomationElement root = AutomationElement.FromHandle(s.hwnd);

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

        private static void CloseBrowser(bool force = false)
        {
            BrowserSession s = active;
            active = null;
            ClearStoredFullPage();
            if (s == null) return;
            try
            {
                if (force)
                {
                    try { using (var p = Process.GetProcessById(s.pid)) { if (!p.HasExited) p.Kill(); } } catch { }
                    return;
                }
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
