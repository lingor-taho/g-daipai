// Windows-only Chrome native messaging host. No credentials on the command line.
using System;
using System.Drawing;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class PostageLogin
{
    const string Host = "com.gdaipai.postage";
    const string RegistryPath = @"Software\Google\Chrome\NativeMessagingHosts\" + Host;
    static readonly string DirectoryPath = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string DataPath = Path.Combine(DirectoryPath, "login.dat");
    static readonly string Manifest = Path.Combine(DirectoryPath, Host + ".json");
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    public sealed class Login
    {
        public string extensionId;
        public string email;
        public string password;
    }

    static string Origin(string id) { return "chrome-extension://" + id + "/"; }

    static Login Read()
    {
        byte[] clear = ProtectedData.Unprotect(File.ReadAllBytes(DataPath), null, DataProtectionScope.CurrentUser);
        try { return Json.Deserialize<Login>(Encoding.UTF8.GetString(clear)); }
        finally { Array.Clear(clear, 0, clear.Length); }
    }

    static void WriteFile(string path, byte[] bytes)
    {
        string temp = path + "." + Guid.NewGuid().ToString("N");
        try {
            File.WriteAllBytes(temp, bytes);
            if (File.Exists(path)) File.Replace(temp, path, null);
            else File.Move(temp, path);
        } finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    internal static void SaveFiles(Login login)
    {
        if (!Regex.IsMatch(login.extensionId, @"\A[a-p]{32}\z") ||
            !Regex.IsMatch(login.email, @"\A[^@\s]+@[^@\s]+\z") || login.email.Length > 100 ||
            String.IsNullOrEmpty(login.password) || login.password.Length > 16)
            throw new ArgumentException();
        var manifest = new {
            name = Host, description = "g-daipai Japan Post login", type = "stdio",
            path = Application.ExecutablePath, allowed_origins = new[] { Origin(login.extensionId) }
        };
        byte[] clear = Encoding.UTF8.GetBytes(Json.Serialize(login));
        try { WriteFile(DataPath, ProtectedData.Protect(clear, null, DataProtectionScope.CurrentUser)); }
        finally { Array.Clear(clear, 0, clear.Length); }
        WriteFile(Manifest, Encoding.UTF8.GetBytes(Json.Serialize(manifest)));
    }

    static TextBox Field(Form form, string label, int y)
    {
        form.Controls.Add(new Label { Text = label, Left = 20, Top = y + 3, Width = 134 });
        var box = new TextBox { Left = 155, Top = y, Width = 360 };
        form.Controls.Add(box);
        return box;
    }

    static void Setup()
    {
        Application.EnableVisualStyles();
        using (var form = new Form {
            Text = "g-daipai · 日本邮政登录设置", StartPosition = FormStartPosition.CenterScreen,
            ClientSize = new Size(540, 303), FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false, Font = new Font("Microsoft YaHei UI", 10)
        }) {
            form.Controls.Add(new Label { Left = 20, Top = 15, Width = 496, Height = 58,
                Text = "打开 chrome://extensions，开启开发者模式，复制主号浏览器中 Yahoo Auto Bid Agent 的扩展 ID。" });
            var id = Field(form, "主号插件 ID", 80);
            var email = Field(form, "邮政邮箱", 122);
            var password = Field(form, "邮政密码", 164);
            password.UseSystemPasswordChar = true;
            form.Controls.Add(new Label { Left = 20, Top = 207, Width = 505, Height = 32,
                Text = "用当前 Windows 账户加密保存在本机。修改时请重新输入密码。" });
            var remove = new Button { Text = "清除设置", Left = 20, Top = 249, Width = 112, Height = 34 };
            var save = new Button { Text = "保存", Left = 404, Top = 249, Width = 112, Height = 34 };
            form.Controls.AddRange(new Control[] { save, remove });
            form.AcceptButton = save;
            if (File.Exists(DataPath)) {
                try {
                    var login = Read();
                    id.Text = login.extensionId;
                    email.Text = login.email;
                } catch { MessageBox.Show(form, "无法读取原设置，请核对 Windows 账户或重新填写。"); }
            }
            save.Click += delegate {
                try {
                    SaveFiles(new Login { extensionId = id.Text.Trim(), email = email.Text.Trim(), password = password.Text });
                    using (var key = Registry.CurrentUser.CreateSubKey(RegistryPath)) key.SetValue("", Manifest);
                    password.Clear();
                    MessageBox.Show(form, "已保存到本机。请确认主号插件已更新，之后无需重复设置。");
                    form.Close();
                } catch (ArgumentException) {
                    MessageBox.Show(form, "请核对 32 位扩展 ID、邮政邮箱和 1 至 16 位邮政密码。");
                } catch { MessageBox.Show(form, "保存失败，请检查当前账户的文件和注册表权限。"); }
            };
            remove.Click += delegate {
                if (MessageBox.Show(form, "清除此 Windows 账户已保存的邮政登录设置？", "确认清除",
                    MessageBoxButtons.YesNo) != DialogResult.Yes) return;
                try {
                    File.Delete(DataPath);
                    Registry.CurrentUser.DeleteSubKey(RegistryPath, false);
                    File.Delete(Manifest);
                    form.Close();
                } catch { MessageBox.Show(form, "清除未完成，请检查文件和注册表权限。"); }
            };
            Application.Run(form);
        }
    }

    // One length-prefixed request from the registered Chrome extension.
    static int Serve(string origin)
    {
        if (!Regex.IsMatch(origin, @"\Achrome-extension://[a-p]{32}/\z")) return 1;
        using (var reader = new BinaryReader(Console.OpenStandardInput())) {
            int size = reader.ReadInt32();
            if (size < 1 || size > 256) return 1;
            byte[] input = reader.ReadBytes(size);
            if (input.Length != size || Encoding.UTF8.GetString(input) != "{\"action\":\"postage-login\"}") return 1;
        }
        var login = Read();
        if (origin != Origin(login.extensionId)) return 1;
        byte[] response = Encoding.UTF8.GetBytes(Json.Serialize(new { login.email, login.password }));
        try {
            using (var writer = new BinaryWriter(Console.OpenStandardOutput())) {
                writer.Write(response.Length);
                writer.Write(response);
            }
        } finally { Array.Clear(response, 0, response.Length); }
        return 0;
    }

    [STAThread]
    static int Main(string[] args)
    {
        try {
            if (args.Length == 1 && args[0] == "--setup") { Setup(); return 0; }
            return args.Length > 0 ? Serve(args[0]) : 1;
        } catch { return 1; }
    }
}
