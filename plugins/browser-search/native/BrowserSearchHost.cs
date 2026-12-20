// Browser Search native host.
// Starts an installed Firefox or Microsoft Edge on a hidden desktop inside the
// interactive window station, with a temporary profile and the window placed
// outside the monitor area. The user's desktop, input queue and clipboard are
// left alone.
// Full-page images come from the browsers' own commands: Firefox Screenshot and
// Edge Web capture. This host only drives their controls through UI Automation
// and moves the saved file. No CDP, extensions, injected scripts or viewport
// stitching are involved.
using System;
using System.Collections.Concurrent;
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

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass, SchedulingClass;
        }
        [StructLayout(LayoutKind.Sequential)]
        public struct IO_COUNTERS { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }
        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
        }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct PROCESSENTRY32
        {
            public uint dwSize, cntUsage, th32ProcessID;
            public IntPtr th32DefaultHeapID;
            public uint th32ModuleID, cntThreads, th32ParentProcessID;
            public int pcPriClassBase;
            public uint dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint length);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern bool TerminateJobObject(IntPtr job, uint exitCode);
        [DllImport("kernel32.dll")] public static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool Process32First(IntPtr snapshot, ref PROCESSENTRY32 entry);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool Process32Next(IntPtr snapshot, ref PROCESSENTRY32 entry);
    }

    internal sealed class BrowserSession
    {
        public string browser, executable, profile;
        public int pid, rootPid, width, height;
        public IntPtr hwnd;
        public IntPtr job;
    }

    internal static class Program
    {
        private const string Version = "0.3.0-alpha.7";
        private const int SnapshotLimitPx = 2048;
        // A request may include opening a cold browser, loading a slow page and
        // waiting for the browser's own full-page renderer. Keep a generous
        // upper bound so normal network and rendering delays do not turn into
        // capture failures; the per-step timeouts still bound each UI wait.
        private const int RequestBudgetMs = 90000;
        // If Firefox's Screenshot preview has not appeared by then, the page
        // was probably still changing when the panel opened. Treat that as a
        // failed attempt so the fetch can retry once in a fresh browser.
        // A huge page can take longer than the old 15-second preview limit.
        // The per-request budget and the retry/fallback paths still bound it.
        private const double DefaultPageScale = 1.30;
        private const int DefaultIdleHibernateMs = 30000;
        private const int DefaultMemoryBudgetMb = 2048;
        private const int DefaultMaxTabs = 8;
        // Limits for one whole-page attachment. An original above a limit is
        // not downscaled or sent as an unreadable thumbnail: the result falls
        // back to a readable 1:1 bounded preview and keeps the original on disk.
        private const int WholeAttachmentMaxDimension = 8192;
        private const long WholeAttachmentMaxBytes = 32L * 1024 * 1024;
        private const uint WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_CLOSE = 0x0010;
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
        private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
        // The environment override exists for deterministic fallback tests.
        private static readonly int FirefoxPreviewTimeoutMs = ReadEnvInt("DSH_BROWSER_SEARCH_FIREFOX_PREVIEW_TIMEOUT_MS", 45000, 1, 60000);
        // Lowerable in tests; the default matches a single 64-megapixel image.
        private static readonly long WholeAttachmentMaxPixels = ReadEnvInt("DSH_BROWSER_SEARCH_WHOLE_IMAGE_MAX_PIXELS", 16000000, 100000, 1000000000);
        private static string dataDir, desktopName;
        private static IntPtr desktop;
        private static BrowserSession active;
        private static string storedFullPagePath, storedFullPageEngine, storedFullPageMediaType;
        private static int storedFullPageWidth, storedFullPageHeight;
        // Links and results from the live page that produced the saved image.
        // Read-only view calls return this snapshot without waking the browser.
        private static List<Dictionary<string, object>> storedLinks = new List<Dictionary<string, object>>();
        private static List<Dictionary<string, object>> storedResults = new List<Dictionary<string, object>>();
        private static string storedSessionBrowser, storedSessionTitle;
        // URLs of the latest search results, kept apart from the live browser
        // so browser_fetch({result:N}) can retry after the browser was reset.
        private static List<string> lastResultUrls = new List<string>();
        // Actual page address reached by opening a result; preferred over the
        // search engine's redirect URL when retrying that result.
        private static readonly Dictionary<int, string> resolvedResultUrls = new Dictionary<int, string>();
        // Top-left pixel of the next tile to return, or -1 when none is left.
        // Tiles go left to right, then top to bottom.
        private static int nextContinuationX = -1, nextContinuationY = -1;
        private static readonly Stopwatch RequestTimer = new Stopwatch();
        private static readonly List<string> TimingMarks = new List<string>();
        private static long LastTimingMark;
        private static long RequestElapsedOffset;
        // Efficiency policy. -1 for the idle timeout disables automatic
        // hibernation; 0 closes the private browser after every answered request.
        private static readonly int IdleHibernateMs = ReadEnvInt("DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS", DefaultIdleHibernateMs, -1, 3600000);
        private static readonly long MemoryBudgetBytes = (long)ReadEnvInt("DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB", DefaultMemoryBudgetMb, 0, 262144) * 1024L * 1024L;
        private static readonly int MaxTabs = ReadEnvInt("DSH_BROWSER_SEARCH_MAX_TABS", DefaultMaxTabs, 2, 64);
        private static string lastBrowser;
        // True when a release happened after the most recent successful live
        // browser request. Read-only views and diagnostic calls leave it alone.
        private static bool hibernatedSinceLastLiveRequest;
        private static Dictionary<string, object> lastHibernate;
        // Logical tabs. Only the foreground tab ever has a native browser
        // renderer (currentTab when active != null). Every other tab is a
        // suspended record with title, URL and result count and costs no
        // browser memory. Suspended pages reopen by URL when selected.
        private sealed class LogicalTab
        {
            public string id, role, browser, url, title;
            public int resultCount;
            public DateTime lastUsedUtc;
        }
        private static readonly List<LogicalTab> tabs = new List<LogicalTab>();
        private static LogicalTab currentTab;
        private static int nextPageTabNumber = 1;

        private static void BeginTiming() { RequestTimer.Restart(); RequestElapsedOffset = 0; TimingMarks.Clear(); LastTimingMark = 0; }
        // A readable viewport fallback after a failed native capture gets its
        // own bounded budget. Keep counting the time already spent in the
        // response so durationMs still describes the whole tool call.
        private static void RestartBudgetForRecovery()
        {
            RequestElapsedOffset += RequestTimer.ElapsedMilliseconds;
            RequestTimer.Restart();
            TimingMarks.Clear();
            LastTimingMark = 0;
        }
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

        private static int ReadEnvInt(string name, int fallback, int min, int max)
        {
            int value;
            string raw = Environment.GetEnvironmentVariable(name);
            if (string.IsNullOrWhiteSpace(raw) || !int.TryParse(raw.Trim(), NumberStyles.Integer, Inv, out value)) return fallback;
            return Math.Max(min, Math.Min(max, value));
        }

        private static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.InputEncoding = Encoding.UTF8;
            string error = null;
            int result = 0;
            // SetThreadDesktop rejects a thread that already has GUI objects.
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
            // Read stdin on a helper thread so the UI-automation thread can
            // enforce the idle hibernation deadline between requests.
            var input = new BlockingCollection<string>();
            var reader = new Thread(delegate()
            {
                try
                {
                    string incoming;
                    while ((incoming = Console.ReadLine()) != null) input.Add(incoming);
                }
                catch { }
                finally { input.CompleteAdding(); }
            });
            reader.IsBackground = true;
            reader.Start();
            DateTime idleSince = DateTime.UtcNow;
            string line;
            while (true)
            {
                if (!input.TryTake(out line, 50))
                {
                    if (input.IsCompleted) break;
                    if (active != null && IdleHibernateMs >= 0 && (DateTime.UtcNow - idleSince).TotalMilliseconds >= IdleHibernateMs)
                        HibernateBrowser("idle-timeout");
                    continue;
                }
                if (line.Trim().Length == 0) continue;
                // The previous response has been delivered before the next
                // request arrives. Free its derived crops and any stale native
                // downloads while keeping the saved full-page original needed
                // by continuation, region and full_page:true reads.
                CleanupTransientFiles();
                Dictionary<string, object> req = null;
                Dictionary<string, object> res = new Dictionary<string, object>();
                BeginTiming();
                bool hibernateAfterResponse = false;
                bool quit = false;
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
                        case "tabs": res = Tabs(req, res); break;
                        case "close": CloseBrowser(); res["closed"] = true; break;
                        case "quit": CloseBrowser(); res["closing"] = true; quit = true; break;
                        default: throw new ArgumentException("Unknown operation: " + op);
                    }
                    res["ok"] = true;
                    if (op != "ping" && op != "close" && !quit)
                    {
                        bool overBudget;
                        AttachResourceStats(res, out overBudget);
                        hibernateAfterResponse = overBudget;
                    }
                }
                catch (Exception ex)
                {
                    res["ok"] = false;
                    res["error"] = ex.GetType().Name;
                    res["message"] = ex.Message;
                }
                res["durationMs"] = RequestElapsedOffset + RequestTimer.ElapsedMilliseconds;
                Console.WriteLine(Json.Serialize(res));
                Console.Out.Flush();
                if (quit) break;
                // Only real browser work extends the idle deadline. Metadata
                // calls (ping, tabs list, close of a suspended tab) and reads
                // of a saved screenshot must not keep a hot browser alive.
                object usedLive;
                bool successfulLiveWork = active != null && res.TryGetValue("usedLiveBrowser", out usedLive) && usedLive is bool && (bool)usedLive
                    && res.TryGetValue("ok", out usedLive) && usedLive is bool && (bool)usedLive;
                if (successfulLiveWork)
                {
                    idleSince = DateTime.UtcNow;
                    hibernatedSinceLastLiveRequest = false;
                }
                if (hibernateAfterResponse && active != null) HibernateBrowser("memory-budget");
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

        private sealed class ResourceStats
        {
            public int browserProcesses;
            public long browserWorkingSet, browserPrivate, hostWorkingSet, hostPrivate;
            public long totalWorkingSet { get { return hostWorkingSet + browserWorkingSet; } }
            public long totalPrivate { get { return hostPrivate + browserPrivate; } }
        }

        // Walk the browser's process tree using a Toolhelp snapshot. Browser
        // children (content, GPU, utility) do not share the main process command
        // line, so filtering by command line would undercount memory badly.
        private static ResourceStats MeasureResources()
        {
            var stats = new ResourceStats();
            try
            {
                using (Process self = Process.GetCurrentProcess())
                {
                    self.Refresh();
                    stats.hostWorkingSet = self.WorkingSet64;
                    stats.hostPrivate = self.PrivateMemorySize64;
                }
            }
            catch { }
            BrowserSession s = active;
            if (s == null) return stats;
            try
            {
                var children = new Dictionary<int, List<int>>();
                IntPtr snapshot = Native.CreateToolhelp32Snapshot(0x00000002, 0);
                if (snapshot != IntPtr.Zero && snapshot != new IntPtr(-1))
                {
                    try
                    {
                        var entry = new Native.PROCESSENTRY32();
                        entry.dwSize = (uint)Marshal.SizeOf(typeof(Native.PROCESSENTRY32));
                        if (Native.Process32First(snapshot, ref entry))
                        {
                            do
                            {
                                int pid = (int)entry.th32ProcessID, ppid = (int)entry.th32ParentProcessID;
                                List<int> list;
                                if (!children.TryGetValue(ppid, out list)) { list = new List<int>(); children[ppid] = list; }
                                list.Add(pid);
                            } while (Native.Process32Next(snapshot, ref entry));
                        }
                    }
                    finally { Native.CloseHandle(snapshot); }
                }
                var queue = new Queue<int>();
                var seen = new HashSet<int>();
                queue.Enqueue(s.pid);
                while (queue.Count > 0)
                {
                    int pid = queue.Dequeue();
                    if (pid <= 0 || !seen.Add(pid)) continue;
                    try
                    {
                        using (Process p = Process.GetProcessById(pid))
                        {
                            if (p.HasExited) continue;
                            stats.browserProcesses++;
                            stats.browserWorkingSet += p.WorkingSet64;
                            stats.browserPrivate += p.PrivateMemorySize64;
                        }
                    }
                    catch { }
                    List<int> kids;
                    if (children.TryGetValue(pid, out kids))
                        foreach (int kid in kids) queue.Enqueue(kid);
                }
            }
            catch { }
            return stats;
        }

        private static Dictionary<string, object> ResourceInfo(ResourceStats m)
        {
            return new Dictionary<string, object>
            {
                { "liveNativeTabs", active != null ? 1 : 0 },
                { "liveBrowser", active != null },
                { "browser", active != null ? active.browser : lastBrowser },
                { "browserProcesses", m.browserProcesses },
                { "browserWorkingSetBytes", m.browserWorkingSet },
                { "browserPrivateBytes", m.browserPrivate },
                { "hostWorkingSetBytes", m.hostWorkingSet },
                { "hostPrivateBytes", m.hostPrivate },
                { "totalWorkingSetBytes", m.totalWorkingSet },
                { "totalPrivateBytes", m.totalPrivate },
                { "idleTimeoutMs", IdleHibernateMs },
                { "memoryBudgetBytes", MemoryBudgetBytes },
                { "maxTabs", MaxTabs },
                { "lastHibernate", lastHibernate }
            };
        }

        private static Dictionary<string, object> AttachResourceStats(Dictionary<string, object> res, out bool overBudget)
        {
            ResourceStats stats = MeasureResources();
            Dictionary<string, object> info = ResourceInfo(stats);
            overBudget = active != null && MemoryBudgetBytes > 0 && stats.totalPrivate > MemoryBudgetBytes;
            if (overBudget) info["hibernateAfterResponse"] = true;
            res["resources"] = info;
            return info;
        }

        private static Dictionary<string, object> EfficiencyPolicy()
        {
            return new Dictionary<string, object>
            {
                { "tabModel", "single-live-native-tab-with-suspended-logical-tabs" },
                { "maxTabs", MaxTabs },
                { "idleHibernateMs", IdleHibernateMs },
                { "memoryBudgetMb", MemoryBudgetBytes / (1024L * 1024L) },
                { "memoryBudgetBytes", MemoryBudgetBytes },
                { "idleHibernateDisabled", IdleHibernateMs < 0 },
                { "hibernateAfterEveryRequest", IdleHibernateMs == 0 },
                { "configEnvironment", new[] { "DSH_BROWSER_SEARCH_IDLE_TIMEOUT_MS", "DSH_BROWSER_SEARCH_MEMORY_BUDGET_MB", "DSH_BROWSER_SEARCH_MAX_TABS" } },
                { "hibernatedSinceLastRequest", hibernatedSinceLastLiveRequest },
                { "lastHibernate", lastHibernate }
            };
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
            res["efficiency"] = EfficiencyPolicy();
            bool overBudget;
            AttachResourceStats(res, out overBudget);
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
                // Firefox's own "screenshot was cropped because it was too
                // large" warning must stay inside the non-displayed desktop.
                // With the Windows system backend it becomes a real toast on
                // the user's desktop even though this is a temporary private
                // profile. Keep native alerts in-process instead.
                "user_pref(\"alerts.useSystemBackend\", false);",
                "user_pref(\"alerts.useSystemBackend.windows.notificationserver.enabled\", false);",
                "user_pref(\"browser.startup.page\", 0);",
                "user_pref(\"browser.sessionstore.resume_from_crash\", false);",
                "user_pref(\"browser.sessionstore.max_resumed_crashes\", 0);",
                "user_pref(\"browser.sessionstore.max_tabs_undo\", 0);",
                "user_pref(\"intl.accept_languages\", \"en-US,en\");",
                "user_pref(\"widget.windows.window_occlusion_tracking.enabled\", false);",
                "user_pref(\"layout.css.devPixelsPerPx\", \"1.30\");",
                // Skip the first-run terms-of-use spotlight. A fresh profile
                // otherwise sits on it for a few seconds before the toolbar loads.
                "user_pref(\"browser.preonboarding.enabled\", false);",
                "user_pref(\"termsofuse.bypassNotification\", true);"
            }) sb.AppendLine(line);

            // Keep Screenshot downloads in the host's temporary folder.
            sb.AppendLine("user_pref(\"browser.download.useDownloadDir\", true);");
            // Saving from Screenshot must not leave the Downloads panel open:
            // the next posted Enter in the address bar would beep. Firefox shows
            // the panel once even with alwaysOpenPanel=false until panel.shown
            // is true, so mark that onboarding as done.
            sb.AppendLine("user_pref(\"browser.download.alwaysOpenPanel\", false);");
            sb.AppendLine("user_pref(\"browser.download.panel.shown\", true);");
            sb.AppendLine("user_pref(\"browser.screenshots.folderList\", 2);");
            sb.AppendLine("user_pref(\"browser.screenshots.dir\", " + Json.Serialize(Path.Combine(dataDir, "shots", "firefox-native")) + ");");

            // Screenshot sits in the toolbar palette by default. Place the
            // ordinary button right after the address bar in this profile.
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
            // Web capture saves a JPEG download. Send it to the host's temporary
            // folder, not to the user's Downloads folder.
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
                // Do not disable component extensions or background networking
                // here: that saved renderer processes but made Google's Edge
                // search consistently present a captcha in testing. The same
                // instance stays warm during a burst and is closed on
                // hibernation, which releases the full tree without changing
                // what Google sees.
                cmd = "\"" + exe + "\" --user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check --disable-sync --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --force-device-scale-factor=1.30 --disable-features=" + firstRun + "CalculateNativeWinOcclusion --window-size=" + logicalWidth + "," + logicalHeight + " --window-position=-24000,80 --new-window --lang=en-US \"" + initialUrl + "\"";
            }
            var before = BrowserWindows(browser);
            var si = new Native.STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(Native.STARTUPINFO));
            si.lpDesktop = Marshal.StringToHGlobalUni("WinSta0\\" + desktopName);
            // Assign the suspended browser to a kill-on-close job before it can
            // spawn content, GPU or utility processes. TerminateJobObject then
            // releases the whole private tree, not only the window process.
            IntPtr job = Native.CreateJobObject(IntPtr.Zero, null);
            if (job != IntPtr.Zero)
            {
                var limits = new Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                limits.BasicLimitInformation.LimitFlags = 0x00002000; // KILL_ON_JOB_CLOSE
                if (!Native.SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
                {
                    Native.CloseHandle(job); job = IntPtr.Zero;
                }
            }
            Native.PROCESS_INFORMATION pi;
            if (!Native.CreateProcess(null, new StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, false, 0x0000000C, IntPtr.Zero, Path.GetDirectoryName(exe), ref si, out pi))
            {
                if (job != IntPtr.Zero) Native.CloseHandle(job);
                Marshal.FreeHGlobal(si.lpDesktop);
                throw new InvalidOperationException("CreateProcess failed: " + Marshal.GetLastWin32Error());
            }
            MarkTiming("createProcess");
            Marshal.FreeHGlobal(si.lpDesktop);
            if (job != IntPtr.Zero && !Native.AssignProcessToJobObject(job, pi.hProcess))
            {
                // Some hosted environments put the host itself in a job that
                // does not allow nested assignment. Fall back to window close
                // plus root-process termination instead of an unbound job.
                Native.CloseHandle(job);
                job = IntPtr.Zero;
            }
            Native.ResumeThread(pi.hThread);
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
            if (hwnd == IntPtr.Zero)
            {
                if (job != IntPtr.Zero) { Native.TerminateJobObject(job, 1); Native.CloseHandle(job); }
                throw new TimeoutException("Browser did not open a window");
            }
            MarkTiming("waitWindow");
            uint pid; Native.GetWindowThreadProcessId(hwnd, out pid);
            var s = new BrowserSession { browser = browser, executable = exe, profile = profile, pid = (int)pid, rootPid = pi.dwProcessId, hwnd = hwnd, width = 1440, height = 900, job = job };
            active = s;
            lastBrowser = browser;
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
            requested = ResolveBrowserName(requested);
            if (active != null && active.browser == requested && Native.IsWindow(active.hwnd)) return active;
            // Switching or waking the browser only releases its process tree.
            // A new search or navigation clears the saved page at its entry
            // point; browser_find and scrolling must keep the original image,
            // continuation cursor and cached metadata of the same tab.
            if (active != null)
            {
                ReleaseBrowserProcess(false);
                MarkTiming("closeOld");
            }
            BrowserSession started = StartBrowser(requested, requested, initialUrl);
            MarkTiming("startup");
            return started;
        }

        private static string ResolveBrowserName(string requested)
        {
            if (requested == "firefox" || requested == "edge") return requested;
            if (active != null) return active.browser;
            if (lastBrowser != null && FindExe(lastBrowser) != null) return lastBrowser;
            if (FindExe("firefox") != null) return "firefox";
            if (FindExe("edge") != null) return "edge";
            throw new InvalidOperationException("No supported browser is installed");
        }

        private static string RestoreUrl()
        {
            return currentTab != null && IsHttpUrl(currentTab.url) ? currentTab.url : null;
        }

        private static LogicalTab FindTab(string id)
        {
            if (string.IsNullOrWhiteSpace(id)) return null;
            foreach (LogicalTab tab in tabs) if (string.Equals(tab.id, id.Trim(), StringComparison.OrdinalIgnoreCase)) return tab;
            return null;
        }

        private static void EnforceTabLimit()
        {
            while (tabs.Count > MaxTabs)
            {
                LogicalTab victim = null;
                foreach (LogicalTab tab in tabs)
                {
                    if (tab == currentTab || tab.role == "search") continue;
                    if (victim == null || tab.lastUsedUtc < victim.lastUsedUtc) victim = tab;
                }
                if (victim == null)
                {
                    foreach (LogicalTab tab in tabs)
                    {
                        if (tab == currentTab) continue;
                        if (victim == null || tab.lastUsedUtc < victim.lastUsedUtc) victim = tab;
                    }
                }
                if (victim == null) break;
                tabs.Remove(victim);
            }
        }

        private static LogicalTab BeginSearchTab(string url, string browser)
        {
            LogicalTab tab = FindTab("search");
            if (tab == null)
            {
                tab = new LogicalTab { id = "search", role = "search" };
                tabs.Add(tab);
            }
            tab.browser = browser;
            tab.url = url;
            tab.lastUsedUtc = DateTime.UtcNow;
            currentTab = tab;
            return tab;
        }

        private static LogicalTab CreatePageTab(string url, string browser)
        {
            LogicalTab tab = new LogicalTab
            {
                id = "page-" + (nextPageTabNumber++), role = "page",
                browser = browser, url = IsHttpUrl(url) ? url : "",
                title = "Loading…", lastUsedUtc = DateTime.UtcNow
            };
            tabs.Add(tab);
            currentTab = tab;
            EnforceTabLimit();
            return tab;
        }

        private static void RemoveTab(LogicalTab tab)
        {
            if (tab == null) return;
            tabs.Remove(tab);
            if (currentTab == tab) currentTab = null;
        }

        private static Dictionary<string, object> TabInfo(LogicalTab tab)
        {
            if (tab == null) return null;
            string state = tab == currentTab ? (active != null ? "live" : "hibernated") : "suspended";
            return new Dictionary<string, object>
            {
                { "id", tab.id }, { "role", tab.role }, { "browser", tab.browser },
                { "title", tab.title ?? "" }, { "url", tab.url ?? "" }, { "resultCount", tab.resultCount },
                { "state", state }, { "foreground", tab == currentTab }, { "nativeRenderer", state == "live" },
                { "lastUsedUtc", tab.lastUsedUtc.ToString("o", Inv) }
            };
        }

        private static List<Dictionary<string, object>> TabList()
        {
            var list = new List<Dictionary<string, object>>();
            foreach (LogicalTab tab in tabs) list.Add(TabInfo(tab));
            return list;
        }

        private static void AttachTabMetadata(Dictionary<string, object> res, LogicalTab tab = null)
        {
            LogicalTab target = tab ?? currentTab;
            if (target != null) res["tab"] = TabInfo(target);
            res["tabs"] = TabList();
            res["foregroundTabId"] = currentTab != null ? currentTab.id : null;
        }

        private static BrowserSession EnsureLiveBrowserForPage(string requested)
        {
            bool alreadyLive = CanReuseActive(requested);
            BrowserSession s = EnsureBrowser(requested, RestoreUrl());
            if (!alreadyLive)
            {
                if (s.browser == "firefox") WaitForPageSettled(s, 15000, false);
                else WaitForStableTitle(s, 9000, 180);
                BudgetSleep(220);
            }
            if (currentTab != null) currentTab.browser = s.browser;
            return s;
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
            if (t == "Mozilla Firefox" || t == "Microsoft Edge" || t == "Google" || t == "New Tab" || t == "New tab" || t == "Новая вкладка" || t == "about:blank") return false;
            // Edge briefly titles a freshly created private window
            // "Untitled - Profile 1 - Microsoft Edge" before the document
            // supplies its title. Capturing then gives a generic session title.
            if (t.StartsWith("Untitled - ", StringComparison.OrdinalIgnoreCase)) return false;
            if (t.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || t.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) return false;
            if (t.StartsWith("Google —", StringComparison.Ordinal) || t.StartsWith("Google - Personal", StringComparison.Ordinal)) return false;
            return true;
        }

        // Firefox replaces its enabled Reload toolbar button with a disabled
        // button or nothing while a navigation is in progress. Waiting for the
        // enabled button to come back avoids capturing an old page or opening
        // Screenshot while the new document is still loading (which can leave
        // the preview panel empty). The title is not reliable here: different
        // pages can share a title, and slow pages can keep a placeholder title.
        private static bool ReloadButtonReady(BrowserSession s)
        {
            try
            {
                AutomationElement root = AutomationElement.FromHandle(s.hwnd);
                AutomationElement reload = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "reload-button"));
                if (reload == null || !reload.Current.IsEnabled) return false;
                string address = ReadAddress(s);
                return !string.IsNullOrWhiteSpace(address) && address != "about:blank" && !address.StartsWith("about:", StringComparison.OrdinalIgnoreCase);
            }
            catch { return false; }
        }

        private static void WaitForPageSettled(BrowserSession s, int maxMs, bool requireTransition = true)
        {
            if (s.browser != "firefox") return;
            var sw = Stopwatch.StartNew();
            string logged = null;
            bool sawNotReady = false;
            bool ready = false;
            while (sw.ElapsedMilliseconds < maxMs)
            {
                if (BudgetExpired()) return;
                if (debugTiming)
                {
                    string current = TitleOf(s.hwnd);
                    if (current != logged) { Console.Error.WriteLine("TITLE " + sw.ElapsedMilliseconds.ToString(Inv) + "ms " + current); logged = current; }
                }
                bool nowReady = ReloadButtonReady(s);
                if (!nowReady) sawNotReady = true;
                else if (!requireTransition || sawNotReady || sw.ElapsedMilliseconds >= 1500)
                {
                    ready = true;
                    break;
                }
                Thread.Sleep(30);
            }
            if (debugTiming) Console.Error.WriteLine("PAGE_SETTLED " + sw.ElapsedMilliseconds.ToString(Inv) + "ms ready=" + ready + " sawNotReady=" + sawNotReady);
        }

        // Edge has no Firefox toolbar Reload control in its accessibility tree;
        // keep the title-based readiness check used for Chromium navigations.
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

        // Google publishes its title before result links finish rendering. A
        // fixed 2.2 second sleep made every search pay for the slowest layout.
        // Wait for the accessibility tree to expose real result links and stay
        // unchanged for a few frames instead. If the layout is unknown or the
        // page is a captcha/interstitial, fall back to the old upper bound so
        // the capture is never started earlier than before.
        private static void WaitForSearchResultsReady(BrowserSession s, int maxMs = 2200)
        {
            var sw = Stopwatch.StartNew();
            int lastCount = -1;
            long stableSince = 0;
            while (sw.ElapsedMilliseconds < maxMs && !BudgetExpired())
            {
                int count = OrganicResultCount(s);
                if (count != lastCount)
                {
                    if (debugTiming) Console.Error.WriteLine("SEARCH_RESULTS " + sw.ElapsedMilliseconds.ToString(Inv) + "ms count=" + count);
                    lastCount = count;
                    stableSince = sw.ElapsedMilliseconds;
                }
                bool stableLongEnough = sw.ElapsedMilliseconds - stableSince >= 160;
                if (stableLongEnough && lastCount >= 3) break;
                if (stableLongEnough && lastCount == 0 && sw.ElapsedMilliseconds >= 450) break;
                Thread.Sleep(50);
            }
            if (debugTiming) Console.Error.WriteLine("SEARCH_RESULTS_READY " + sw.ElapsedMilliseconds.ToString(Inv) + "ms count=" + lastCount);
        }

        // Clicking a result asynchronously lets the host stop waiting on a
        // blocked UIA Invoke call. The old page can briefly present a generic
        // window title ("Mozilla Firefox") before the destination paints, so a
        // completed Reload-button cycle alone is not enough. Require a real,
        // changed title and (in Firefox) the enabled Reload button to stay
        // stable for a few frames before capturing the destination.
        private static void WaitForResultDestinationReady(BrowserSession s, string oldTitle, int maxMs)
        {
            var sw = Stopwatch.StartNew();
            string stableTitle = null;
            long stableSince = 0;
            while (sw.ElapsedMilliseconds < maxMs && !BudgetExpired())
            {
                string title = TitleOf(s.hwnd);
                bool realTitle = LooksLikeLoadedTitle(title) && !string.Equals(title, oldTitle, StringComparison.Ordinal);
                bool ready = realTitle && (s.browser != "firefox" || ReloadButtonReady(s));
                if (!ready) { stableTitle = null; stableSince = 0; }
                else if (title != stableTitle) { stableTitle = title; stableSince = sw.ElapsedMilliseconds; }
                else if (sw.ElapsedMilliseconds - stableSince >= 180) break;
                Thread.Sleep(35);
            }
            if (debugTiming) Console.Error.WriteLine("RESULT_DESTINATION_READY " + sw.ElapsedMilliseconds.ToString(Inv) + "ms title=" + TitleOf(s.hwnd));
        }

        private static Dictionary<string, object> Search(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            string query = Str(req, "query");
            if (string.IsNullOrWhiteSpace(query)) throw new ArgumentException("query is required");
            ClearStoredFullPage();
            lastResultUrls = new List<string>();
            resolvedResultUrls.Clear();
            string requested = Str(req, "browser");
            for (int attempt = 0; ; attempt++)
            {
                bool reused = CanReuseActive(requested);
                string targetBrowser = ResolveBrowserName(requested);
                // A cold call opens the results URL directly, so startup overlaps with
                // navigation. A warm call types the URL into the address bar. Edge gets
                // the lighter web-results view (udm=14), which fits the request budget;
                // Firefox uses the normal Google results page.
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
                if (s.browser == "firefox")
                {
                    WaitForPageSettled(s, 15000, false);
                    MarkTiming("pageSettled");
                }
                // Google sets the title before results and scripts finish. Wait
                // for actual result rows instead of always sleeping 2.2 seconds.
                WaitForSearchResultsReady(s);
                MarkTiming("searchReady");
                try
                {
                    BeginSearchTab(searchUrl, s.browser);
                    Dictionary<string, object> described = Describe(s, req, res, "search");
                    MarkTiming("describe");
                    CacheSearchResults(res);
                    return described;
                }
                catch (Exception ex)
                {
                    // A transient native preview failure closed the browser. Retry
                    // the same search once from a fresh browser when budget allows.
                    bool canRetry = attempt < 1 && active == null && !BudgetExpired() && RequestTimer.ElapsedMilliseconds < RequestBudgetMs / 2;
                    if (canRetry)
                    {
                        MarkTiming("searchCaptureRetry");
                        continue;
                    }
                    Dictionary<string, object> fallback = DescribeFallbackAfterCaptureFailure(searchUrl, requested, req, res, "search", ex, FindTab("search"));
                    CacheSearchResults(fallback);
                    return fallback;
                }
            }
        }

        private static void CacheSearchResults(Dictionary<string, object> res)
        {
            lastResultUrls = new List<string>();
            resolvedResultUrls.Clear();
            object raw;
            if (!res.TryGetValue("results", out raw)) return;
            var rows = raw as List<Dictionary<string, object>>;
            if (rows == null) return;
            foreach (var row in rows)
            {
                object url;
                lastResultUrls.Add(row.TryGetValue("url", out url) && url != null ? Convert.ToString(url, Inv) : null);
            }
        }

        private static bool IsHttpUrl(string value)
        {
            Uri uri;
            return !string.IsNullOrWhiteSpace(value) && Uri.TryCreate(value, UriKind.Absolute, out uri) && (uri.Scheme == "http" || uri.Scheme == "https");
        }

        // Firefox's address bar exposes https pages without the scheme, for
        // example "www.example.com/page". Normalize that for direct retries.
        private static string HttpUrlFromAddress(string value)
        {
            string text = (value ?? "").Trim();
            if (IsHttpUrl(text)) return text;
            if (text.Length == 0 || text.IndexOf(' ') >= 0 || text.StartsWith("about:", StringComparison.OrdinalIgnoreCase)) return null;
            string candidate = text.StartsWith("//", StringComparison.Ordinal) ? "https:" + text : "https://" + text;
            Uri uri;
            if (!Uri.TryCreate(candidate, UriKind.Absolute, out uri) || string.IsNullOrEmpty(uri.Host) || uri.Host.IndexOf('.') < 0) return null;
            return uri.AbsoluteUri;
        }

        private static string CachedResultUrl(int index)
        {
            string resolved;
            if (resolvedResultUrls.TryGetValue(index, out resolved) && IsHttpUrl(resolved)) return resolved;
            if (index >= 1 && index <= lastResultUrls.Count && IsHttpUrl(lastResultUrls[index - 1])) return lastResultUrls[index - 1];
            return null;
        }

        private static string ReadAddress(BrowserSession s)
        {
            try
            {
                AutomationElement root = AutomationElement.FromHandle(s.hwnd);
                AutomationElement bar = null;
                if (s.browser == "firefox")
                    bar = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "urlbar-input"));
                else
                {
                    var edits = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit));
                    foreach (AutomationElement edit in edits)
                    {
                        try { if (edit.Current.ClassName == "OmniboxViewViews") { bar = edit; break; } } catch { }
                    }
                }
                object pattern;
                if (bar == null || !bar.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return null;
                return ((ValuePattern)pattern).Current.Value;
            }
            catch { return null; }
        }

        private static Dictionary<string, object> FetchUrl(string url, string requested, Dictionary<string, object> req, Dictionary<string, object> res, bool allowRetry = true, LogicalTab targetTab = null)
        {
            Uri uri;
            if (string.IsNullOrWhiteSpace(url) || !Uri.TryCreate(url, UriKind.Absolute, out uri) || (uri.Scheme != "http" && uri.Scheme != "https"))
                throw new ArgumentException("url must be an absolute http(s) URL");
            if (targetTab != null)
            {
                currentTab = targetTab;
                targetTab.url = uri.AbsoluteUri;
                targetTab.title = "Loading…";
                targetTab.lastUsedUtc = DateTime.UtcNow;
            }
            for (int attempt = 0; ; attempt++)
            {
                bool reused = CanReuseActive(requested);
                BrowserSession s = EnsureBrowser(requested, uri.AbsoluteUri);
                MarkTiming("ensure");
                if (reused)
                {
                    string old = TitleOf(s.hwnd);
                    SetAddress(uri.AbsoluteUri, s);
                    MarkTiming("setAddress");
                    if (s.browser == "firefox") WaitForPageSettled(s, 15000);
                    else WaitForTitle(s, t => LooksLikeLoadedTitle(t) && t != old, 0, 3500);
                }
                else
                {
                    if (s.browser == "firefox") WaitForPageSettled(s, 15000);
                    else WaitForStableTitle(s, 9000, 180);
                }
                MarkTiming("waitTitle");
                BudgetSleep(250);
                MarkTiming("navigationSettle");
                if (currentTab != null)
                {
                    currentTab.browser = s.browser;
                    string landed = HttpUrlFromAddress(ReadAddress(s));
                    if (landed != null) currentTab.url = landed;
                }
                try
                {
                    Dictionary<string, object> described = Describe(s, req, res, "fetch");
                    MarkTiming("describe");
                    return described;
                }
                catch (Exception ex)
                {
                    // A failed native capture closes the private browser. If
                    // enough of the request budget remains, open the same URL
                    // once in a fresh browser instead of making the user retry.
                    bool canRetry = allowRetry && attempt < 1 && active == null && !BudgetExpired() && RequestTimer.ElapsedMilliseconds < RequestBudgetMs / 2;
                    if (canRetry)
                    {
                        MarkTiming("captureRetry");
                        continue;
                    }
                    return DescribeFallbackAfterCaptureFailure(uri.AbsoluteUri, requested, req, res, "fetch", ex, currentTab);
                }
            }
        }

        private static Dictionary<string, object> Fetch(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            int resultIndex = Int(req, "result", 0);
            ClearStoredFullPage();
            if (resultIndex > 0)
            {
                string requested = Str(req, "browser");
                BrowserSession current = active != null && Native.IsWindow(active.hwnd) && CanReuseActive(requested) ? active : null;
                if (current != null)
                {
                    string before = TitleOf(current.hwnd);
                    LogicalTab previous = currentTab;
                    if (InvokeResult(current, resultIndex, true))
                    {
                        LogicalTab pageTab = CreatePageTab(CachedResultUrl(resultIndex) ?? "", current.browser);
                        MarkTiming("invokeResult");
                        try
                        {
                            if (current.browser == "firefox") WaitForPageSettled(current, 15000);
                            else WaitForTitle(current, t => !string.IsNullOrEmpty(t) && t != before, 0, 3500);
                            WaitForResultDestinationReady(current, before, current.browser == "firefox" ? 3500 : 3000);
                            MarkTiming("waitTitle");
                            BudgetSleep(250);
                            MarkTiming("navigationSettle");
                            // Remember where the click actually led. If the native
                            // capture fails and the host closes this browser, the
                            // next browser_fetch({result:N}) can open that page again.
                            string reached = HttpUrlFromAddress(ReadAddress(current));
                            if (reached != null)
                            {
                                resolvedResultUrls[resultIndex] = reached;
                                pageTab.url = reached;
                            }
                            try
                            {
                                Dictionary<string, object> opened = Describe(current, req, res, "fetch");
                                MarkTiming("describe");
                                return opened;
                            }
                            catch (Exception ex)
                            {
                                // The host closed this browser after a failed native
                                // capture. Open the destination directly once in a
                                // fresh browser rather than failing the whole call.
                                string destination = reached ?? CachedResultUrl(resultIndex);
                                if (destination == null) throw;
                                if (active == null && reached != null && !BudgetExpired() && RequestTimer.ElapsedMilliseconds < RequestBudgetMs / 2)
                                {
                                    MarkTiming("resultCaptureRetry");
                                    return FetchUrl(reached, requested, req, res, false, pageTab);
                                }
                                MarkTiming("resultCaptureFallback");
                                return DescribeFallbackAfterCaptureFailure(destination, requested, req, res, "fetch", ex, pageTab);
                            }
                        }
                        catch (Exception)
                        {
                            RemoveTab(pageTab);
                            if (previous != null && tabs.Contains(previous)) currentTab = previous;
                            throw;
                        }
                    }
                }
                string cached = CachedResultUrl(resultIndex);
                if (cached == null)
                {
                    if (current != null)
                        throw new InvalidOperationException("Search result #" + resultIndex + " is not available in the current browser page. Run browser_search again to refresh the results.");
                    throw new InvalidOperationException("Search result #" + resultIndex + " is not available because no browser search results are open. Run browser_search first, then browser_fetch({result:" + resultIndex + "}).");
                }
                MarkTiming("resultFallback");
                LogicalTab fallback = CreatePageTab(cached, ResolveBrowserName(requested));
                try { return FetchUrl(cached, requested, req, res, true, fallback); }
                catch
                {
                    RemoveTab(fallback);
                    LogicalTab search = FindTab("search");
                    if (search != null && currentTab == null) currentTab = search;
                    throw;
                }
            }
            string url = Str(req, "url");
            Uri parsed;
            if (string.IsNullOrWhiteSpace(url) || !Uri.TryCreate(url, UriKind.Absolute, out parsed) || (parsed.Scheme != "http" && parsed.Scheme != "https"))
                throw new ArgumentException("url must be an absolute http(s) URL");
            string requestedBrowser = Str(req, "browser");
            LogicalTab previousTab = currentTab;
            LogicalTab page = CreatePageTab(parsed.AbsoluteUri, ResolveBrowserName(requestedBrowser));
            try { return FetchUrl(url, requestedBrowser, req, res, true, page); }
            catch
            {
                RemoveTab(page);
                if (previousTab != null && tabs.Contains(previousTab)) currentTab = previousTab;
                throw;
            }
        }

        private static Dictionary<string, object> Tabs(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            string action = (Str(req, "action") ?? "list").Trim().ToLowerInvariant();
            if (action == "list")
            {
                res["kind"] = "tabs";
                res["action"] = "list";
                res["tabs"] = TabList();
                res["foregroundTabId"] = currentTab != null ? currentTab.id : null;
                res["liveNativeTabs"] = active != null && currentTab != null ? 1 : 0;
                res["suspendedLogicalTabs"] = tabs.Count - (active != null && currentTab != null ? 1 : 0);
                return res;
            }
            string id = Str(req, "tab");
            if (string.IsNullOrWhiteSpace(id)) throw new ArgumentException("tab id is required for browser_tabs action " + action + "; call browser_tabs({action:\"list\"}) first");
            LogicalTab target = FindTab(id);
            if (target == null) throw new ArgumentException("Unknown tab id \"" + id + "\". Call browser_tabs({action:\"list\"}) to refresh the tab list.");
            if (action == "select")
            {
                if (!IsHttpUrl(target.url)) throw new InvalidOperationException("Tab \"" + target.id + "\" has no restorable http(s) URL yet. Repeat the search or fetch that created it.");
                target.lastUsedUtc = DateTime.UtcNow;
                currentTab = target;
                Dictionary<string, object> opened = FetchUrl(target.url, target.browser, req, res, true, target);
                opened["tabAction"] = "selected";
                opened["tabs"] = TabList();
                opened["foregroundTabId"] = target.id;
                opened["liveNativeTabs"] = active != null ? 1 : 0;
                opened["suspendedLogicalTabs"] = tabs.Count - (active != null ? 1 : 0);
                return opened;
            }
            if (action == "close")
            {
                bool wasForeground = target == currentTab;
                tabs.Remove(target);
                if (wasForeground)
                {
                    currentTab = null;
                    HibernateBrowser("tab-closed");
                    ClearStoredFullPage();
                    LogicalTab next = null;
                    foreach (LogicalTab tab in tabs) if (next == null || tab.lastUsedUtc > next.lastUsedUtc) next = tab;
                    currentTab = next;
                }
                res["kind"] = "tabs";
                res["action"] = "close";
                res["closedTab"] = target.id;
                res["tabs"] = TabList();
                res["foregroundTabId"] = currentTab != null ? currentTab.id : null;
                res["liveNativeTabs"] = active != null && currentTab != null ? 1 : 0;
                res["suspendedLogicalTabs"] = tabs.Count - (active != null && currentTab != null ? 1 : 0);
                return res;
            }
            throw new ArgumentException("Unknown browser_tabs action \"" + action + "\". Use list, select or close.");
        }

        private static Dictionary<string, object> Describe(BrowserSession s, Dictionary<string, object> req, Dictionary<string, object> res, string kind, string captureFailure = null)
        {
            res["kind"] = kind;
            res["usedLiveBrowser"] = true;
            res["session"] = SessionInfo(s);
            res["clipboardUsed"] = false;
            res["inputMethod"] = "Windows UI Automation native value pattern + posted Enter";
            res["pageScaleFactor"] = DefaultPageScale;
            if (captureFailure != null)
            {
                // Native full-page rendering failed even after the retry. Keep
                // the model's screenshot readable at 1:1 and report the
                // fallback explicitly instead of surfacing a red tool error.
                res["image"] = Capture(s, req);
                res["captureFallback"] = new Dictionary<string, object>
                {
                    { "used", true }, { "kind", "live-viewport" }, { "reason", "native-capture-failed" },
                    { "message", "The browser's native full-page screenshot was unavailable. A readable live viewport screenshot is returned instead; no full-page original was saved for this page." },
                    { "requestedFullPage", Has(req, "full_page") && Convert.ToBoolean(req["full_page"]) },
                    { "nativeError", captureFailure }
                };
                MarkTiming("viewportFallback");
            }
            else if (!Has(req, "capture") || Convert.ToBoolean(req["capture"]))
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
                        // Oversized pages return only the first bounded tile by
                        // default. The rest stays in the saved file for continuation.
                        res["image"] = CaptureBoundedSnapshot("auto-snapshot", true);
                    }
                    else if (explicitFull && WholeAttachmentOmittedInfo() != null)
                    {
                        // Do not create an unreadable thumbnail. Return the first
                        // readable tile at 1:1 and keep the full original saved.
                        res["image"] = CaptureBoundedSnapshot("bounded-fallback", true);
                        res["captureFallback"] = WholeAttachmentOmittedInfo();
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
            PageSnapshot snapshot = ReadStablePageSnapshot(s, 3000);
            MarkTiming("pageData");
            if (snapshot != null)
            {
                res["links"] = snapshot.Links;
                res["results"] = snapshot.Results;
                res["navigation"] = NavigationInfo(snapshot);
                storedSessionBrowser = s.browser;
                storedSessionTitle = snapshot.WindowTitle;
                storedLinks = snapshot.Links;
                storedResults = snapshot.Results;
                if (currentTab != null)
                {
                    currentTab.browser = s.browser;
                    currentTab.title = storedSessionTitle;
                    currentTab.resultCount = snapshot.Results.Count;
                    currentTab.lastUsedUtc = DateTime.UtcNow;
                    AttachTabMetadata(res);
                }
            }
            else
            {
                // The current Document changed or stayed unreadable. Returning
                // an empty list is safer than caching nodes from an earlier
                // page; the next live request retries the metadata read.
                res["links"] = new List<Dictionary<string, object>>();
                res["results"] = new List<Dictionary<string, object>>();
                res["navigation"] = new Dictionary<string, object>
                {
                    { "ok", false }, { "kind", "unstable-document" }, { "error", "DOCUMENT_CHANGED_DURING_READ" },
                    { "title", TitleOf(s.hwnd) }, { "httpStatus", null }
                };
                storedSessionBrowser = null;
                storedSessionTitle = null;
                storedLinks = new List<Dictionary<string, object>>();
                storedResults = new List<Dictionary<string, object>>();
                if (currentTab != null)
                {
                    currentTab.title = TitleOf(s.hwnd);
                    currentTab.resultCount = 0;
                    currentTab.lastUsedUtc = DateTime.UtcNow;
                    AttachTabMetadata(res);
                }
            }
            return res;
        }

        // Reopen the same URL in a fresh private browser after all native
        // capture attempts failed, then return a readable live viewport. This
        // path is for pages too large or slow for the browser's own full-page
        // renderer; ordinary transient failures still succeed on retry.
        private static Dictionary<string, object> DescribeFallbackAfterCaptureFailure(string url, string requested, Dictionary<string, object> req, Dictionary<string, object> res, string kind, Exception failure, LogicalTab targetTab)
        {
            RestartBudgetForRecovery();
            MarkTiming("captureFallbackRecovery");
            LogicalTab tab = targetTab ?? currentTab;
            if (tab != null)
            {
                currentTab = tab;
                tab.url = url;
                tab.title = "Loading…";
                tab.lastUsedUtc = DateTime.UtcNow;
            }
            BrowserSession s = EnsureBrowser(requested, url);
            if (s.browser == "firefox") WaitForPageSettled(s, 12000, false);
            else WaitForStableTitle(s, 7000, 180);
            BudgetSleep(180);
            if (currentTab != null)
            {
                currentTab.browser = s.browser;
                string landed = HttpUrlFromAddress(ReadAddress(s));
                if (landed != null) currentTab.url = landed;
            }
            return Describe(s, req, res, kind, failure.Message);
        }

        private static void ClearStoredFullPage()
        {
            string oldOriginal = storedFullPagePath;
            storedFullPagePath = null;
            storedFullPageEngine = null;
            storedFullPageMediaType = null;
            storedFullPageWidth = 0;
            storedFullPageHeight = 0;
            nextContinuationX = -1;
            nextContinuationY = -1;
            storedLinks = new List<Dictionary<string, object>>();
            storedResults = new List<Dictionary<string, object>>();
            storedSessionBrowser = null;
            storedSessionTitle = null;
            if (!string.IsNullOrEmpty(oldOriginal))
            {
                try { if (File.Exists(oldOriginal)) File.Delete(oldOriginal); } catch { }
            }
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
            // The ready preview has four moz-button controls in one row: Retry,
            // Cancel, Copy and Download. Download is the rightmost button among
            // at least three buttons of equal height, so this works in any UI language.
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

            AutomationElement download = WaitForAutomation(s.hwnd, FindFirefoxDownloadToolbar, FirefoxPreviewTimeoutMs);
            if (download == null) throw new TimeoutException("Firefox did not finish rendering the full-page preview");
            MarkTiming("ffPreviewRendered");
            InvokeNativeAsync(download, "Firefox Download");
            MarkTiming("ffDownloadInvoke");

            SavedNativeImage saved = WaitForNativeImage(nativeDir, before, 60000);
            if (saved == null) throw new TimeoutException("Firefox did not finish saving its full-page screenshot before the request budget expired");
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
            if (saved == null) throw new TimeoutException("Edge did not finish saving its full-page screenshot before the request budget expired");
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
                // A failed capture can leave an editor or dialog open. Release
                // this browser instance so the next call starts fresh, but do
                // not erase a previously saved original of the same tab. New
                // searches and navigations already cleared their old original.
                ReleaseBrowserProcess(BudgetExpired() || RequestTimer.ElapsedMilliseconds >= RequestBudgetMs - 350);
                throw new InvalidOperationException("The browser's native full-page screenshot failed: " + ex.Message + (asyncUiaError != null ? " Background UI action: " + asyncUiaError : ""), ex);
            }
        }

        private static Dictionary<string, object> FullPage(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            BrowserSession s = active != null && Native.IsWindow(active.hwnd) ? active : EnsureLiveBrowserForPage(Str(req, "browser"));
            ClearStoredFullPage();
            res["kind"] = "view";
            res["usedLiveBrowser"] = true;
            res["session"] = SessionInfo(s);
            res["clipboardUsed"] = false;
            res["pageScaleFactor"] = DefaultPageScale;
            Dictionary<string, object> full = CaptureNativeFullPage(s);
            Dictionary<string, object> omitted = WholeAttachmentOmittedInfo();
            if (omitted != null)
            {
                res["image"] = CaptureBoundedSnapshot("bounded-fallback", true);
                res["captureFallback"] = omitted;
            }
            else
            {
                full["selection"] = "explicit-full";
                res["image"] = full;
            }
            AttachLivePageData(s, res);
            AttachTabMetadata(res);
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
            var whole = new Dictionary<string, object>
            {
                { "path", storedFullPagePath }, { "width", storedFullPageWidth }, { "height", storedFullPageHeight },
                { "sourceWidth", storedFullPageWidth }, { "sourceHeight", storedFullPageHeight },
                { "bytes", new FileInfo(storedFullPagePath).Length },
                { "mediaType", storedFullPageMediaType }, { "format", format }, { "zoom", 1.0 },
                { "fullPage", true }, { "contentOnly", true }, { "captureScope", "full-page-content" },
                { "captureEngine", storedFullPageEngine }, { "browserNative", true }, { "stitchedByHost", false },
                { "highlighted", false }, { "selection", selection }, { "defaultLimitPx", SnapshotLimitPx }
            };
            return whole;
        }

        // A runtime accepts only a bounded image. If the native original is
        // above those limits, do not shrink it into an unreadable thumbnail:
        // return a readable 1:1 tile instead, while leaving the original intact
        // for continuation and region reads.
        private static Dictionary<string, object> WholeAttachmentOmittedInfo()
        {
            if (storedFullPageWidth <= 0 || storedFullPageHeight <= 0 || string.IsNullOrEmpty(storedFullPagePath) || !File.Exists(storedFullPagePath)) return null;
            int originalWidth = storedFullPageWidth, originalHeight = storedFullPageHeight;
            long pixels = (long)originalWidth * originalHeight;
            long bytes;
            try { bytes = new FileInfo(storedFullPagePath).Length; } catch { bytes = 0; }
            string reason = null;
            if (pixels > WholeAttachmentMaxPixels) reason = "whole-image-pixel-limit";
            else if (originalWidth > WholeAttachmentMaxDimension || originalHeight > WholeAttachmentMaxDimension) reason = "whole-image-dimension-limit";
            else if (bytes > WholeAttachmentMaxBytes) reason = "whole-image-byte-limit";
            if (reason == null) return null;
            return new Dictionary<string, object>
            {
                { "used", true }, { "kind", "bounded-preview" }, { "reason", reason },
                { "message", "The native whole-page original is too large for one attachment. A readable 1:1 bounded preview is returned instead; the saved original is unchanged." },
                { "requestedFullPage", true },
                { "originalWidth", originalWidth }, { "originalHeight", originalHeight }, { "originalBytes", bytes },
                { "originalFormat", storedFullPageMediaType == "image/jpeg" ? "JPEG" : "PNG" },
                { "maxPixels", WholeAttachmentMaxPixels }, { "maxDimension", WholeAttachmentMaxDimension }, { "maxBytes", WholeAttachmentMaxBytes }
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

        private static Dictionary<string, object> StoredSessionInfo()
        {
            return new Dictionary<string, object>
            {
                { "browser", storedSessionBrowser ?? (active != null ? active.browser : "unknown") },
                { "title", storedSessionTitle ?? "" },
                { "pid", active != null ? active.pid : -1 },
                { "profileIsDedicated", true }, { "incognito", false },
                { "live", active != null }, { "hibernated", active == null }
            };
        }

        private static void AttachStoredPageData(Dictionary<string, object> res)
        {
            res["links"] = storedLinks ?? new List<Dictionary<string, object>>();
            res["results"] = storedResults ?? new List<Dictionary<string, object>>();
            AttachTabMetadata(res);
        }

        private static Dictionary<string, object> View(Dictionary<string, object> req, Dictionary<string, object> res)
        {
            string scroll = Str(req, "scroll");
            int pages = Int(req, "pages", 1);
            bool wantsFull = Has(req, "full_page") && Convert.ToBoolean(req["full_page"]);
            bool wantsContinuation = Has(req, "continuation") && Convert.ToBoolean(req["continuation"]);
            bool storedAvailable = !string.IsNullOrEmpty(storedFullPagePath) && File.Exists(storedFullPagePath);
            if (scroll != null && (wantsFull || wantsContinuation))
                throw new ArgumentException("full_page and continuation cannot be combined with scroll; use region and zoom for an explicit crop of the live viewport");
            if (scroll == null && wantsFull && wantsContinuation)
                throw new ArgumentException("Pass either full_page:true or continuation:true, not both");
            if (scroll == null && wantsFull && (Has(req, "region") || Has(req, "zoom")))
                throw new ArgumentException("full_page:true returns the complete saved image unchanged; do not combine it with region or zoom");
            if (scroll == null && wantsContinuation && (Has(req, "region") || Has(req, "zoom")))
                throw new ArgumentException("continuation:true returns the next unseen tile at 1:1 pixels; do not combine it with region or zoom");

            // Everything below reads the saved file, the continuation cursor or
            // cached metadata. It deliberately never touches the browser: a view
            // after idle hibernation must be instant and must not relaunch it.
            if (scroll == null && (wantsFull || wantsContinuation || storedAvailable))
            {
                res["kind"] = "view";
                res["session"] = StoredSessionInfo();
                res["clipboardUsed"] = false;
                res["pageScaleFactor"] = DefaultPageScale;
                if (wantsFull)
                {
                    Dictionary<string, object> omitted = WholeAttachmentOmittedInfo();
                    if (omitted != null)
                    {
                        // Keep the original and cursor. The caller gets the first
                        // readable 1:1 tile and can continue from where it ends.
                        res["image"] = CaptureBoundedSnapshot("bounded-fallback", true);
                        res["captureFallback"] = omitted;
                    }
                    else
                    {
                        Dictionary<string, object> whole = StoredFullPageResult("explicit-full");
                        nextContinuationX = -1;
                        nextContinuationY = -1;
                        res["image"] = whole;
                    }
                }
                else if (wantsContinuation)
                {
                    res["image"] = CaptureContinuation();
                }
                else if (Has(req, "region") || Has(req, "zoom"))
                {
                    res["image"] = CaptureStoredFullPage(req);
                }
                else if (storedFullPageWidth <= SnapshotLimitPx && storedFullPageHeight <= SnapshotLimitPx)
                {
                    // With no arguments a page within the limit is returned unchanged,
                    // and a larger one gives only the top tile. The whole original is
                    // available only through full_page:true.
                    Dictionary<string, object> whole = StoredFullPageResult("auto-full");
                    nextContinuationX = -1;
                    nextContinuationY = -1;
                    res["image"] = whole;
                }
                else res["image"] = CaptureBoundedSnapshot("auto-snapshot", false);
                AttachStoredPageData(res);
                return res;
            }

            BrowserSession s = active != null && Native.IsWindow(active.hwnd) ? active : EnsureLiveBrowserForPage(Str(req, "browser"));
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
                    // Firefox has no ScrollPattern. Focus the document and post navigation keys instead.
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
            res["usedLiveBrowser"] = true;
            res["session"] = SessionInfo(s);
            res["clipboardUsed"] = false;
            res["pageScaleFactor"] = DefaultPageScale;
            res["image"] = Capture(s, req);
            AttachLivePageData(s, res);
            AttachTabMetadata(res);
            return res;
        }

        private static Dictionary<string, object> SaveStoredCrop(Rectangle src, double zoom, string label)
        {
            // Crop the saved original, optionally enlarging the crop. The source
            // file is opened read-only; nothing is captured again.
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
            // Read a region of the saved full-page image. The original is not modified.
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
            BrowserSession s = active != null && Native.IsWindow(active.hwnd) ? active : EnsureLiveBrowserForPage(Str(req, "browser"));
            AutomationElement doc = null;
            var docWatch = Stopwatch.StartNew();
            while (doc == null && docWatch.ElapsedMilliseconds < 1800 && !BudgetExpired())
            {
                doc = FindCurrentDocument(s);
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
            // After a cold wake Firefox exposes the restored text nodes before
            // layout has given them a non-empty rectangle. Waiting for the
            // target's first painted bounds avoids returning a good match with
            // zero bounds and no amber outline.
            var targetReady = Stopwatch.StartNew();
            while (targetReady.ElapsedMilliseconds < 3000 && !BudgetExpired())
            {
                try
                {
                    System.Windows.Rect targetNow = target.Current.BoundingRectangle;
                    System.Windows.Rect documentNow = doc.Current.BoundingRectangle;
                    if (ValidRect(targetNow) && ValidRect(documentNow)) break;
                }
                catch { }
                Thread.Sleep(60);
            }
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
            res["usedLiveBrowser"] = true;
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
            AttachLivePageData(s, res);
            AttachTabMetadata(res);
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

        private sealed class OrganicResultLink
        {
            public AutomationElement Element;
            public string Name, Url;
        }

        private sealed class PageSnapshot
        {
            public string RuntimeId, DocumentName, DocumentUrl, WindowTitle, Address, ErrorCode;
            public List<Dictionary<string, object>> Links, Results;
            public List<AutomationElement> ResultElements;
            public bool NavigationFailed { get { return ErrorCode != null; } }
        }

        // Firefox keeps documents from earlier navigations in its accessibility
        // tree and marks them offscreen; Edge can expose internal pages such as
        // the downloads pane as separate non-offscreen Documents. Only the
        // visible http(s) page (or the browser's own network-error document) is
        // the current document. Reading from the window root mixes all of them.
        private static AutomationElement FindCurrentDocument(BrowserSession s)
        {
            try
            {
                AutomationElement root = AutomationElement.FromHandle(s.hwnd);
                var docs = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
                string windowTitle = TitleOf(s.hwnd);
                string wantedUrl = HttpUrlFromAddress(ReadAddress(s));
                AutomationElement best = null;
                double bestScore = double.MinValue;
                foreach (AutomationElement candidate in docs)
                {
                    try
                    {
                        AutomationElement.AutomationElementInformation c = candidate.Current;
                        if (!c.IsEnabled || c.IsOffscreen) continue;
                        string url = ElementValue(candidate) ?? "";
                        if (!IsHttpUrl(url) && !IsErrorDocumentUrl(url)) continue;
                        string name = c.Name ?? "";
                        double score = 0;
                        if (name.Length > 0 && !string.IsNullOrEmpty(windowTitle) && windowTitle.IndexOf(name, StringComparison.OrdinalIgnoreCase) >= 0) score += 100;
                        if (wantedUrl != null && SameNavigationTarget(url, wantedUrl)) score += 40;
                        System.Windows.Rect rect = c.BoundingRectangle;
                        if (ValidRect(rect)) score += Math.Min(15.0, rect.Width * rect.Height / (1445.0 * 900.0) * 15.0);
                        if (score > bestScore) { bestScore = score; best = candidate; }
                    }
                    catch { }
                }
                return best;
            }
            catch { return null; }
        }

        private static bool IsErrorDocumentUrl(string value)
        {
            string url = (value ?? "").Trim();
            return url.StartsWith("chrome-error://", StringComparison.OrdinalIgnoreCase)
                || url.StartsWith("about:neterror", StringComparison.OrdinalIgnoreCase)
                || url.StartsWith("about:certerror", StringComparison.OrdinalIgnoreCase)
                || url.StartsWith("about:httpsonlyerror", StringComparison.OrdinalIgnoreCase)
                || url.StartsWith("about:blocked", StringComparison.OrdinalIgnoreCase);
        }

        private static bool SameNavigationTarget(string a, string b)
        {
            Uri ua, ub;
            if (!Uri.TryCreate(a, UriKind.Absolute, out ua) || !Uri.TryCreate(b, UriKind.Absolute, out ub)) return false;
            if (!string.IsNullOrEmpty(ua.Host) && !string.IsNullOrEmpty(ub.Host) && !string.Equals(ua.Host, ub.Host, StringComparison.OrdinalIgnoreCase)) return false;
            if (ua.Port != ub.Port) return false;
            string pa = ua.AbsolutePath.TrimEnd('/'), pb = ub.AbsolutePath.TrimEnd('/');
            return string.Equals(pa, pb, StringComparison.OrdinalIgnoreCase);
        }

        private static string ElementValue(AutomationElement el)
        {
            try
            {
                object pat;
                if (el != null && el.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) return ((ValuePattern)pat).Current.Value ?? "";
            }
            catch { }
            return null;
        }

        private static string ElementRuntimeId(AutomationElement el)
        {
            try { return string.Join(".", el.GetRuntimeId() ?? new int[0]); } catch { return ""; }
        }

        private static bool HasClassToken(string classes, string token)
        {
            if (string.IsNullOrEmpty(classes)) return false;
            foreach (string part in classes.Split(new[] { ' ', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
                if (string.Equals(part, token, StringComparison.Ordinal)) return true;
            return false;
        }

        // Google's organic result block. The title anchor is the direct heading
        // link of that block; AI-overview citations, "Read more", translate
        // controls, sitelinks and related-question chips live elsewhere or use
        // nested/auxiliary anchors. UI Automation exposes the DOM classes as
        // ClassName, which lets us select by result structure rather than by
        // the /goto redirect shape shared by almost every Google link.
        private static bool IsOrganicResultContainerClass(string classes)
        {
            return HasClassToken(classes, "wHYlTd")
                && (HasClassToken(classes, "tF2Cxc") || HasClassToken(classes, "Ww4FFb") || HasClassToken(classes, "asEBEc"));
        }

        private static bool IsAuxiliaryGoogleLinkName(string name)
        {
            string n = Squash(name ?? "");
            return string.Equals(n, "Read more", StringComparison.OrdinalIgnoreCase)
                || string.Equals(n, "Read more...", StringComparison.OrdinalIgnoreCase)
                || string.Equals(n, "Читать далее", StringComparison.OrdinalIgnoreCase)
                || string.Equals(n, "Подробнее", StringComparison.OrdinalIgnoreCase)
                || string.Equals(n, "Translate this page", StringComparison.OrdinalIgnoreCase)
                || string.Equals(n, "Перевести эту страницу", StringComparison.OrdinalIgnoreCase);
        }

        private static List<OrganicResultLink> BuildOrganicResults(AutomationElement doc, AutomationElementCollection allLinks)
        {
            var rows = new List<OrganicResultLink>();
            if (doc == null || allLinks == null) return rows;
            var seenContainers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (AutomationElement link in allLinks)
            {
                try
                {
                    if (!HasClassToken(link.Current.ClassName ?? "", "zReHs")) continue;
                    AutomationElement container = null;
                    AutomationElement cursor = TreeWalker.ControlViewWalker.GetParent(link);
                    for (int depth = 0; cursor != null && depth < 5; depth++)
                    {
                        string parentClass = cursor.Current.ClassName ?? "";
                        if (IsOrganicResultContainerClass(parentClass)) { container = cursor; break; }
                        ControlType parentType = cursor.Current.ControlType;
                        if (parentType == ControlType.Document || parentType == ControlType.ListItem) break;
                        cursor = TreeWalker.ControlViewWalker.GetParent(cursor);
                    }
                    if (container == null) continue;
                    string name = (link.Current.Name ?? "").Trim();
                    string url = ElementValue(link) ?? "";
                    if (name.Length == 0 || !IsHttpUrl(url) || IsAuxiliaryGoogleLinkName(name)) continue;
                    string containerId = ElementRuntimeId(container);
                    if (containerId.Length == 0 || !seenContainers.Add(containerId)) continue;
                    rows.Add(new OrganicResultLink { Element = link, Name = name, Url = url });
                    if (rows.Count >= 40) break;
                }
                catch { }
            }
            return rows;
        }

        private static int OrganicResultCount(BrowserSession s)
        {
            try
            {
                AutomationElement doc = FindCurrentDocument(s);
                if (doc == null) return 0;
                var all = doc.FindAll(TreeScope.Subtree, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink));
                return BuildOrganicResults(doc, all).Count;
            }
            catch { return 0; }
        }

        private static string[] FirefoxErrorTitles()
        {
            return new[]
            {
                "problem loading page", "server not found", "unable to connect", "secure connection failed",
                "warning: potential security risk ahead", "the page isn’t redirecting properly", "the page isn't redirecting properly",
                "the connection has timed out", "corrupted content error", "did not connect: potential security issue",
                "проблема при загрузке страницы", "сервер не найден", "не удаётся подключиться", "защищённое соединение не удалось",
                "предупреждение: возможный риск для безопасности", "страница не перенаправляется должным образом",
                "время ожидания соединения истекло", "ошибка повреждённого содержимого"
            };
        }

        private static bool IsFirefoxErrorTitle(string name)
        {
            string n = Squash(name ?? "").ToLowerInvariant();
            foreach (string title in FirefoxErrorTitles()) if (n == title) return true;
            return false;
        }

        private static string ReadNavigationErrorCode(BrowserSession s, AutomationElement doc, string docName, string docUrl)
        {
            bool firefoxErrorTitle = s.browser == "firefox" && IsFirefoxErrorTitle(docName);
            bool chromeError = s.browser == "edge" && IsErrorDocumentUrl(docUrl);
            if (!firefoxErrorTitle && !chromeError) return null;
            try
            {
                var texts = doc.FindAll(TreeScope.Subtree, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text));
                foreach (AutomationElement text in texts)
                {
                    string value = text.Current.Name ?? "";
                    System.Text.RegularExpressions.Match match = System.Text.RegularExpressions.Regex.Match(value, "\\b(?:ERR|PR|NS|SEC|SSL|MOZ)_[A-Z0-9_]+\\b");
                    if (match.Success) return match.Value;
                }
            }
            catch { }
            return chromeError ? "ERR_FAILED" : "BROWSER_ERROR_PAGE";
        }

        private static PageSnapshot TryReadPageSnapshot(BrowserSession s)
        {
            try
            {
                AutomationElement doc = FindCurrentDocument(s);
                if (doc == null) return null;
                string windowBefore = TitleOf(s.hwnd);
                string addressBefore = ReadAddress(s);
                string runtimeId = ElementRuntimeId(doc);
                if (runtimeId.Length == 0) return null;
                string docName = doc.Current.Name ?? "";
                string docUrl = ElementValue(doc) ?? "";
                var allLinks = doc.FindAll(TreeScope.Subtree, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink));
                var links = new List<Dictionary<string, object>>();
                var seenLinks = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (AutomationElement link in allLinks)
                {
                    if (links.Count >= 60) break;
                    try
                    {
                        string name = link.Current.Name ?? "";
                        string url = ElementValue(link) ?? "";
                        if (!IsHttpUrl(url) || !seenLinks.Add(url)) continue;
                        if (name.Length > 180) name = name.Substring(0, 180) + "…";
                        links.Add(new Dictionary<string, object> { { "title", name.Trim() }, { "url", url } });
                    }
                    catch { }
                }
                var results = new List<Dictionary<string, object>>();
                var resultElements = new List<AutomationElement>();
                foreach (OrganicResultLink organic in BuildOrganicResults(doc, allLinks))
                {
                    string title = organic.Name.Length > 220 ? organic.Name.Substring(0, 220) + "…" : organic.Name;
                    results.Add(new Dictionary<string, object> { { "result", results.Count + 1 }, { "title", title.Trim() }, { "url", organic.Url } });
                    resultElements.Add(organic.Element);
                }
                // Do not cache a half-old snapshot: the same Document must still
                // be current and the window title/address must not have changed
                // while its links were being read.
                AutomationElement current = FindCurrentDocument(s);
                if (current == null || ElementRuntimeId(current) != runtimeId) return null;
                if (string.Equals(TitleOf(s.hwnd), windowBefore, StringComparison.Ordinal) == false || string.Equals(ReadAddress(s), addressBefore, StringComparison.Ordinal) == false) return null;
                if (!string.Equals(current.Current.Name ?? "", docName, StringComparison.Ordinal) || !string.Equals(ElementValue(current) ?? "", docUrl, StringComparison.Ordinal)) return null;
                return new PageSnapshot
                {
                    RuntimeId = runtimeId, DocumentName = docName, DocumentUrl = docUrl,
                    WindowTitle = windowBefore, Address = addressBefore,
                    ErrorCode = ReadNavigationErrorCode(s, current, docName, docUrl),
                    Links = links, Results = results, ResultElements = resultElements
                };
            }
            catch { return null; }
        }

        private static PageSnapshot ReadStablePageSnapshot(BrowserSession s, int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs && !BudgetExpired())
            {
                PageSnapshot snapshot = TryReadPageSnapshot(s);
                if (snapshot != null) return snapshot;
                Thread.Sleep(45);
            }
            return null;
        }

        private static Dictionary<string, object> NavigationInfo(PageSnapshot snapshot)
        {
            var info = new Dictionary<string, object>
            {
                { "ok", !snapshot.NavigationFailed },
                { "kind", snapshot.NavigationFailed ? "network-error" : "page" },
                { "title", snapshot.DocumentName },
                { "finalUrl", snapshot.DocumentUrl },
                // UIA exposes the rendered document, not the HTTP response.
                // A status code is reported only when a browser exposes it;
                // network-error pages are identified by their error code.
                { "httpStatus", null }
            };
            if (snapshot.NavigationFailed) info["error"] = snapshot.ErrorCode;
            return info;
        }

        private static void AttachLivePageData(BrowserSession s, Dictionary<string, object> res)
        {
            PageSnapshot snapshot = ReadStablePageSnapshot(s, 2000);
            if (snapshot != null)
            {
                res["links"] = snapshot.Links;
                res["results"] = snapshot.Results;
            }
            else
            {
                res["links"] = new List<Dictionary<string, object>>();
                res["results"] = new List<Dictionary<string, object>>();
            }
        }

        private static bool InvokeResult(BrowserSession s, int index, bool asynchronous = false)
        {
            try
            {
                if (index < 1) return false;
                AutomationElement doc = FindCurrentDocument(s);
                if (doc == null) return false;
                var all = doc.FindAll(TreeScope.Subtree, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink));
                List<OrganicResultLink> organic = BuildOrganicResults(doc, all);
                if (index > organic.Count) return false;
                AutomationElement link = organic[index - 1].Element;
                object pat;
                if (!link.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) return false;
                // A synchronous UIA Invoke can stay blocked until the target
                // site starts painting its first frame. Issue it on a worker
                // and let the navigation readiness checks below determine
                // when the destination is settled.
                if (asynchronous) InvokeNativeAsync(link, "Open search result #" + index);
                else ((InvokePattern)pat).Invoke();
                return true;
            }
            catch { }
            return false;
        }

        private static void ReleaseBrowserProcess(bool force)
        {
            BrowserSession s = active;
            active = null;
            if (s == null) return;
            try
            {
                if (!force && Native.IsWindow(s.hwnd))
                {
                    // Give the browser a short chance to flush and close its
                    // own children cleanly. Hibernation runs after the tool
                    // response, so this does not add latency to the request.
                    Native.PostMessage(s.hwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                    var until = DateTime.UtcNow.AddMilliseconds(850);
                    while (DateTime.UtcNow < until && Native.IsWindow(s.hwnd)) Thread.Sleep(35);
                }
                if (s.job != IntPtr.Zero)
                {
                    Native.TerminateJobObject(s.job, 0);
                    Native.CloseHandle(s.job);
                    s.job = IntPtr.Zero;
                }
                else
                {
                    try { using (var p = Process.GetProcessById(s.pid)) { if (!p.HasExited) p.Kill(); } } catch { }
                }
                var gone = DateTime.UtcNow.AddMilliseconds(900);
                while (DateTime.UtcNow < gone)
                {
                    try { using (var p = Process.GetProcessById(s.pid)) { if (p.HasExited) break; } } catch { break; }
                    Thread.Sleep(30);
                }
            }
            catch { }
        }

        private static void CloseBrowser(bool force = false)
        {
            ReleaseBrowserProcess(force);
            ClearStoredFullPage();
        }

        private static void CleanupTransientFiles()
        {
            try
            {
                string shots = Path.Combine(dataDir, "shots");
                if (Directory.Exists(shots))
                {
                    foreach (string path in Directory.GetFiles(shots))
                        if (storedFullPagePath == null || !string.Equals(path, storedFullPagePath, StringComparison.OrdinalIgnoreCase))
                            try { File.Delete(path); } catch { }
                }
                foreach (string name in new[] { "firefox-native", "edge-native" })
                {
                    string dir = Path.Combine(shots, name);
                    if (!Directory.Exists(dir)) continue;
                    foreach (string path in Directory.GetFiles(dir)) try { File.Delete(path); } catch { }
                }
            }
            catch { }
        }

        // Drop the browser process tree but keep the logical page: its saved
        // original, cached result URLs, links and title remain usable for
        // read-only browser_view calls without waking any browser process.
        private static void HibernateBrowser(string reason, bool force = false)
        {
            BrowserSession s = active;
            if (s == null) return;
            ResourceStats before = MeasureResources();
            string browser = s.browser;
            ReleaseBrowserProcess(force);
            hibernatedSinceLastLiveRequest = true;
            lastHibernate = new Dictionary<string, object>
            {
                { "reason", reason }, { "atUtc", DateTime.UtcNow.ToString("o", Inv) }, { "browser", browser },
                { "releasedWorkingSetBytes", before.browserWorkingSet }, { "releasedPrivateBytes", before.browserPrivate },
                { "releasedProcesses", before.browserProcesses }, { "liveBrowser", false },
                { "logicalTabsKept", tabs.Count }, { "foregroundTabId", currentTab != null ? currentTab.id : null }
            };
            if (debugTiming) Console.Error.WriteLine("HIBERNATE " + reason + " releasedProcesses=" + before.browserProcesses + " ws=" + before.browserWorkingSet + " priv=" + before.browserPrivate);
        }
    }
}
