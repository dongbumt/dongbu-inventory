using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyCompany("동부엠티")]
[assembly: AssemblyProduct("동부엠티 ERP")]
[assembly: AssemblyVersion("1.0.0.0")]
#if WHALE
[assembly: AssemblyTitle("동부엠티 ERP 바로가기 만들기 (웨일)")]
#elif EDGE
[assembly: AssemblyTitle("동부엠티 ERP 바로가기 만들기 (엣지)")]
#else
#error Build with WHALE or EDGE
#endif

namespace DongbuMT
{
    public static class ErpShortcut
    {
        const string Name = "동부엠티 ERP";
        const string Arguments = "--app=https://dongbumt.github.io/dongbu-inventory/ --start-maximized";
#if WHALE
        const string Browser = "네이버 웨일";
        const string Label = "웨일";
        const string Client = "Naver Whale";
        const string Executable = "whale.exe";
        const string InstallFolder = @"Naver\Naver Whale\Application";
#else
        const string Browser = "Microsoft Edge";
        const string Label = "엣지";
        const string Client = "Microsoft Edge";
        const string Executable = "msedge.exe";
        const string InstallFolder = @"Microsoft\Edge\Application";
#endif
        const string Title = Name + " 바로가기 만들기 (" + Label + ")";

        static string RegisteredPath(RegistryHive hive, RegistryView view, string key)
        {
            try
            {
                using (var root = RegistryKey.OpenBaseKey(hive, view))
                using (var entry = root.OpenSubKey(key))
                {
                    if (entry == null) return null;
                    string value = Convert.ToString(entry.GetValue(null)).Trim();
                    // A StartMenuInternet command may have arguments after the executable.
                    int end = value.IndexOf(".exe", StringComparison.OrdinalIgnoreCase);
                    return end < 0 ? null : value.Substring(0, end + 4).TrimStart('"');
                }
            }
            catch (UnauthorizedAccessException) { return null; }
            catch (System.Security.SecurityException) { return null; }
            catch (IOException) { return null; }
        }

        static bool IsBrowser(string path)
        {
            return !String.IsNullOrEmpty(path) && Path.IsPathRooted(path)
                && File.Exists(path) && String.Equals(Path.GetFileName(path), Executable, StringComparison.OrdinalIgnoreCase);
        }

        public static string FindBrowser()
        {
            string[] keys = {
                @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + Executable,
                @"SOFTWARE\Clients\StartMenuInternet\" + Client + @"\shell\open\command"
            };
            foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
            foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
            foreach (var key in keys)
            {
                string path = RegisteredPath(hive, view, key);
                if (IsBrowser(path)) return path;
            }
            foreach (var folder in new[] { Environment.SpecialFolder.LocalApplicationData,
                        Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 })
            {
                string root = Environment.GetFolderPath(folder);
                if (String.IsNullOrEmpty(root)) continue;
                string path = Path.Combine(root, InstallFolder, Executable);
                if (IsBrowser(path)) return path;
            }
            return null;
        }

        static string LinkPath(dynamic shell, string desktop)
        {
            // Preserve the other browser's link, and any unrelated shortcut with the same name.
            for (int i = 0; i < 100; ++i)
            {
                string suffix = i == 0 ? "" : " (" + Label + (i == 1 ? "" : " " + i) + ")";
                string path = Path.Combine(desktop, Name + suffix + ".lnk");
                if (Directory.Exists(path)) continue;
                if (!File.Exists(path)) return path;
                try
                {
                    var existing = shell.CreateShortcut(path);
                    if (existing.Arguments == Arguments &&
                        String.Equals(Path.GetFileName((string)existing.TargetPath), Executable, StringComparison.OrdinalIgnoreCase))
                        return path;
                }
                catch (COMException) { /* Leave an unreadable shortcut alone. */ }
            }
            throw new IOException("바탕화면에 같은 이름의 파일이 너무 많습니다.");
        }

        public static string CreateShortcut(string browser, string desktop, string localAppData)
        {
            if (!IsBrowser(browser)) throw new FileNotFoundException(Browser + " 실행 파일을 찾지 못했습니다.");
            if (!Directory.Exists(desktop) || String.IsNullOrEmpty(localAppData))
                throw new DirectoryNotFoundException("바탕화면 또는 사용자 폴더를 찾지 못했습니다.");

            string directory = Path.Combine(localAppData, "DongbuMT", "ERP");
            Directory.CreateDirectory(directory);
            string icon = Path.Combine(directory, "company-erp.ico");
            using (var logo = Assembly.GetExecutingAssembly().GetManifestResourceStream("Company.ico"))
            using (var file = File.Create(icon))
                logo.CopyTo(file);

            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
            string path = LinkPath(shell, desktop);
            var link = shell.CreateShortcut(path);
            link.TargetPath = browser;
            link.Arguments = Arguments;
            link.WindowStyle = 3; // Maximized within the Windows work area.
            link.WorkingDirectory = Path.GetDirectoryName(browser);
            link.IconLocation = icon + ",0";
            link.Description = Name + " · " + Browser + " 전용 창";
            link.Save();
            if (!File.Exists(path)) throw new IOException("바탕화면에 바로가기를 저장하지 못했습니다.");
            return path;
        }

        [STAThread]
        static int Main()
        {
            try
            {
                string browser = FindBrowser();
                if (browser == null)
                {
                    MessageBox.Show(Browser + " 설치 경로를 찾지 못했습니다.\n설치 여부를 확인한 뒤 다시 실행해 주세요.",
                        Title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return 1;
                }
                string link = CreateShortcut(browser,
                    Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
                MessageBox.Show("바탕화면에 바로가기를 만들었습니다.\n\n" + Path.GetFileNameWithoutExtension(link)
                    + "\n" + Browser + " 전용 창으로 열립니다.", Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 0;
            }
            catch (Exception e)
            {
                MessageBox.Show("바로가기를 만들지 못했습니다.\n\n" + e.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 2;
            }
        }
    }
}
