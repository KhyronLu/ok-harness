// Run production UIA logic against our own isolated WinForms controls. No
// vendor credentials, command line agent, test endpoint or test mode in the app.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using System.Threading.Tasks;
using System.Windows.Forms;
using OKHarness;

internal sealed class WindowTest : Form
{
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    const string Question = "This is the question for this window";
    const string Reply = "This is the reply in this same window";
    readonly TextBox editor = new TextBox { Left = 5, Top = 5, Width = 490, Multiline = true, Height = 50 };
    readonly Button model = new Button { Left = 5, Top = 62, Width = 245 };
    readonly Button send = new Button { Left = 325, Top = 62, Width = 100, Text = "发送" };
    readonly Panel menu = new Panel { Left = 15, Top = 85, Width = 540, Height = 105, Visible = false };
    readonly Label question = new Label { Left = 10, Top = 8, Width = 515, Text = Question };
    int sent;
    string active, last;
    bool ignore, switchOnEdit;
    WindowTest()
    {
        Text = "Original chat";
        ClientSize = new Size(570, 340);
        var area = new Panel { AccessibleName = "Composer", AccessibleRole = AccessibleRole.Grouping, Left = 12, Top = 213, Width = 525, Height = 110 };
        area.Controls.AddRange(new Control[] { editor, model, send });
        Controls.AddRange(new Control[] { area, question, new Label { Left = 10, Top = 38, Width = 515, Text = Reply }, menu });
        model.Click += (s, e) => menu.Visible = true;
        Add(5, "GPT-6.2 Astra", true);
        Add(155, "Gemini Flash", true);
        Add(5, "轻度", false);
        Add(155, "中", false);
        Add(305, "高", false);
        editor.TextChanged += (s, e) => { if (switchOnEdit) question.Text = "different question"; };
        send.Click += (s, e) => { last = editor.Text; sent++; editor.Clear(); };
    }
    void Add(int x, string label, bool isModel)
    {
        var item = new Button { Left = x, Top = isModel ? 5 : 48, Width = 140, Text = label };
        item.Click += (s, e) => {
            if (isModel) active = label;
            if (!ignore) model.Text = active + " " + (isModel ? "中" : label);
            menu.Visible = false;
        };
        menu.Controls.Add(item);
    }
    void UI(Action action) { Invoke(action); }
    static void Assert(bool ok, string label) { if (!ok) throw new Exception(label); }
    void Test(IntPtr window, bool codex)
    {
        UI(() => {
            active = codex ? "GPT-6.3 Astra" : "Gemini Pro";
            model.Text = active + " 中";
            sent = 0;
            editor.Clear();
            editor.Focus();
        });
        var input = new WindowRequest {
            command = "applyModel", agent = codex ? "codex" : "antigravity",
            title = "Original chat", anchors = new[] { Question, Reply },
            uuid = Guid.NewGuid().ToString(), threadId = Guid.NewGuid().ToString(),
            choice = new ModelChoice { model = codex ? "gpt-6.2-astra" : "gemini-4-flash", effort = "low" }
        };
        Action<string> run = expected => {
            string result = WindowActions.Execute(window, input);
            if (result != expected)
            {
                // Only inspect our own fixture. Do not print text or window titles.
                var controls = AutomationElement.FromHandle(window).FindAll(TreeScope.Descendants, Condition.TrueCondition);
                Console.WriteLine("Fixture interactive=" + Environment.UserInteractive +
                    " foreground=" + (GetForegroundWindow() == window ? "our window" : GetForegroundWindow() == IntPtr.Zero ? "none" : "another"));
                foreach (AutomationElement el in controls)
                    Console.WriteLine(el.Current.ControlType.ProgrammaticName + " offscreen=" + el.Current.IsOffscreen +
                        " focused=" + el.Current.HasKeyboardFocus + " value=" + el.GetCurrentPropertyValue(AutomationElement.IsValuePatternAvailableProperty) +
                        " text=" + el.GetCurrentPropertyValue(AutomationElement.IsTextPatternAvailableProperty));
            }
            Assert(result == expected, input.agent + " " + input.command + " expected " + expected + " got " + result);
        };
        run("ready");
        UI(() => Assert(model.Text.EndsWith("轻度") && sent == 0, "apply without sending"));
        input.command = "send";
        string[] levels = { "low", "medium", "high", "low" };
        string[] names = { "轻度", "中", "高", "轻度" };
        for (int i = 0; i < levels.Length; i++)
        {
            input.choice.effort = levels[i];
            input.text = "验证中文 & punctuation " + i;
            run("sent");
            UI(() => Assert(model.Text.EndsWith(names[i]) && last == input.text && sent == i + 1, "exact send and level"));
        }
        UI(() => editor.Text = "unsent draft");
        run("draft");
        UI(() => { Assert(editor.Text == "unsent draft", "preserve draft"); editor.Clear(); });
        input.anchors[0] = "a different question in a different chat";
        run("anchor");
        input.anchors[0] = Question;
        input.choice.effort = "high";
        input.pending = true;
        run("active");
        input.pending = false;
        UI(() => ignore = true);
        run("model");
        UI(() => { ignore = false; switchOnEdit = true; });
        input.choice.effort = "low";
        run("anchor");
        UI(() => {
            Assert(sent == 4, "no unintended submission");
            switchOnEdit = false;
            question.Text = Question;
            editor.Clear();
        });
        Console.WriteLine(input.agent + ": real UIA controls passed, model switch, four sends and five blocked actions");
    }

    [STAThread]
    static int Main()
    {
        Application.EnableVisualStyles();
        int code = 1;
        using (var form = new WindowTest())
        {
            form.Shown += async (s, e) => {
                try
                {
                    IntPtr hwnd = form.Handle;
                    form.TopMost = true;
                    for (int i = 0; i < 12; i++)
                    {
                        form.BringToFront();
                        form.Activate();
                        SetForegroundWindow(hwnd);
                        form.editor.Focus();
                        await Task.Delay(350);
                        if (GetForegroundWindow() == hwnd && form.editor.Focused) break;
                    }
                    await Task.Run(() => { form.Test(hwnd, true); form.Test(hwnd, false); });
                    code = 0;
                }
                catch (Exception ex) { Console.Error.WriteLine(ex); }
                finally { form.Close(); }
            };
            Application.Run(form);
        }
        return code;
    }
}
