using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

namespace OKHarness
{
    internal sealed class WindowRequest
    {
        public string command { get; set; }
        public string agent { get; set; }
        public string text { get; set; }
        public string title { get; set; }
        public string uuid { get; set; }
        public string threadId { get; set; }
        public string folder { get; set; }
        public string[] anchors { get; set; }
        public bool pending { get; set; }
        public bool draftOnly { get; set; }
        public bool uniqueProjectName { get; set; }
        public ModelChoice choice { get; set; }
    }

    internal sealed class ModelChoice
    {
        public string model { get; set; }
        public string effort { get; set; }
    }

    internal class WindowFocus
    {
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        internal virtual bool Active(IntPtr handle) { return GetForegroundWindow() == handle; }
        internal virtual void Focus(AutomationElement field) { field.SetFocus(); }
        internal virtual bool Focused(AutomationElement field) { return field.Current.HasKeyboardFocus; }
    }

    // UI Automation actions are scoped to the verified window and composer.
    // Never post global input, use the clipboard, click a coordinate, or retry a send.
    internal sealed class WindowActions
    {
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd, int cmd);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr key, IntPtr data);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
        [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GuiThread info);
        [StructLayout(LayoutKind.Sequential)]
        struct GuiThread
        {
            public int size, flags;
            public IntPtr active, focus, capture, menu, move, caret;
            public int left, top, right, bottom;
        }
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr key, string text,
            uint flags, uint timeout, out IntPtr result);
        [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr hwnd, int index);

        static readonly string[][] Levels = {
            new[] { "none", "无" }, new[] { "low", "轻度", "低" }, new[] { "medium", "中", "中等" },
            new[] { "high", "高" }, new[] { "xhigh", "extra", "extrahigh", "超高", "极高" },
            new[] { "max", "maximum", "最大" }, new[] { "ultra", "超级" }, new[] { "persistent", "持续" }
        };
        static readonly string[] Send = { "send", "send message", "send prompt", "send now", "发送", "发送消息" };
        static readonly string[] Queue = { "queue", "queue message", "queue follow-up", "steer", "加入队列", "排队", "排队发送", "引导" };
        static readonly string[] Stop = { "stop", "stop task", "stop generating", "stop response", "stop generation",
            "cancel generation", "cancel current step", "stop current turn", "停止", "停止任务", "停止生成", "停止回复" };
        static readonly string[] NewChat = { "new chat", "new conversation", "new thread", "新聊天", "新对话", "新建聊天", "新建对话", "新会话", "新建会话" };
        static readonly string[] NoProject = { "select project", "choose project", "no project", "work outside a project", "选择项目", "不在项目中工作" };
        static readonly ControlType[] Actions = { ControlType.Button, ControlType.MenuItem, ControlType.ListItem,
            ControlType.RadioButton, ControlType.ComboBox, ControlType.Slider, ControlType.SplitButton };
        readonly WindowRequest request;
        readonly WindowFocus focus;
        readonly IntPtr hwnd;
        readonly int pid;
        readonly AutomationElement root;
        AutomationElement editor, area;
        readonly bool codex, creating;
        bool submitted;

        sealed class Refused : Exception { internal Refused(string code) : base(code) {} }
        static void Require(bool ok, string reason) { if (!ok) throw new Refused(reason); }
        static string Plain(string s) { return Regex.Replace(s ?? "", @"\s+", " ").Trim(); }
        static string Fold(string s) { return Regex.Replace(Plain(s).ToLowerInvariant(), @"[\s._\-‐‑–—]", ""); }
        static string Label(AutomationElement el)
        {
            string raw = Plain(el.Current.Name).ToLowerInvariant();
            return Regex.Replace(raw, @"\s*\(?(ctrl\+|alt\+|shift\+|enter\b|回车).*?$", "").Trim();
        }
        static string ModelName(string s)
        {
            string name = Regex.Replace(Plain(s).ToLowerInvariant(),
                @"^(select model, current:|选择模型，当前[：为]|model:|模型：)\s*", "");
            return Fold(Regex.Split(name, @"\. applies to ")[0]);
        }
        static int Level(string raw) { return Array.FindIndex(Levels, list => list.Contains(raw)); }
        static bool Wait(Func<bool> check, int times = 12)
        {
            for (int i = 0; i < times; i++) { if (check()) return true; Thread.Sleep(100); }
            return false;
        }
        static bool Visible(AutomationElement e)
        {
            return !e.Current.IsOffscreen && !e.Current.BoundingRectangle.IsEmpty;
        }
        static IEnumerable<AutomationElement> Find(AutomationElement scope, params ControlType[] types)
        {
            var filters = types.Select(type => (Condition)new PropertyCondition(AutomationElement.ControlTypeProperty, type)).ToArray();
            return scope.FindAll(TreeScope.Descendants, filters.Length == 1 ? filters[0] : new OrCondition(filters))
                .Cast<AutomationElement>().Where(Visible);
        }
        static AutomationElement Unique(IEnumerable<AutomationElement> elements, string reason)
        {
            var items = elements.Take(2).ToList();
            Require(items.Count == 1, reason);
            return items[0];
        }
        static T Pattern<T>(AutomationElement el, AutomationPattern pattern) where T : class
        {
            object value;
            return el.TryGetCurrentPattern(pattern, out value) ? value as T : null;
        }

        WindowActions(IntPtr handle, WindowRequest input, WindowFocus focus)
        {
            request = input;
            this.focus = focus;
            codex = input.agent == "codex";
            creating = input.command == "new";
            hwnd = handle;
            root = AutomationElement.FromHandle(hwnd);
            pid = root.Current.ProcessId;
        }
        internal static string Execute(IntPtr handle, WindowRequest request, WindowFocus focus = null)
        {
            WindowActions action = null;
            try
            {
                action = new WindowActions(handle, request, focus ?? new WindowFocus());
                return action.Run();
            }
            catch (Refused ex) { return action != null && action.submitted ? "uncertain" : ex.Message; }
            catch { return "uncertain"; }
        }
        bool Foreground()
        {
            int current;
            return focus.Active(hwnd) && GetWindowThreadProcessId(hwnd, out current) != 0 && current == pid;
        }
        // Multiline native EDIT controls can expose only TextPattern. Never
        // target an enclosing HWND (e.g. an entire Chromium document).
        IntPtr NativeEdit(AutomationElement el)
        {
            var child = new IntPtr(el.Current.NativeWindowHandle);
            int owner;
            if (child == IntPtr.Zero || !IsChild(hwnd, child) ||
                GetWindowThreadProcessId(child, out owner) == 0 || owner != pid ||
                !Regex.IsMatch(el.Current.ClassName, @"^(?:Edit$|WindowsForms\d+\.EDIT\.)", RegexOptions.IgnoreCase) ||
                (GetWindowLong(child, -16) & 0x800) != 0) return IntPtr.Zero; // ES_READONLY
            return child;
        }
        bool Editor(AutomationElement el)
        {
            if (!el.Current.IsEnabled || el.Current.IsPassword || !el.Current.IsKeyboardFocusable) return false;
            var value = Pattern<ValuePattern>(el, ValuePattern.Pattern);
            if (value != null) return !value.Current.IsReadOnly;
            return NativeEdit(el) != IntPtr.Zero && Pattern<TextPattern>(el, TextPattern.Pattern) != null;
        }
        string Draft()
        {
            var pattern = Pattern<ValuePattern>(editor, ValuePattern.Pattern);
            Require(Editor(editor), "editor");
            return (pattern != null ? pattern.Current.Value :
                Pattern<TextPattern>(editor, TextPattern.Pattern).DocumentRange.GetText(-1)).Replace("\r\n", "\n");
        }
        static string ClassName(IntPtr window)
        {
            var name = new StringBuilder(128);
            return GetClassName(window, name, name.Capacity) > 0 ? name.ToString() : "";
        }
        IntPtr ChromeTarget()
        {
            var ui = new GuiThread { size = Marshal.SizeOf(typeof(GuiThread)) };
            int owner;
            Require(GetGUIThreadInfo(0, ref ui) && ui.active == hwnd && ui.focus != IntPtr.Zero &&
                (ui.focus == hwnd || (IsChild(hwnd, ui.focus) && ClassName(ui.focus) == "Chrome_RenderWidgetHostHWND")) &&
                GetWindowThreadProcessId(ui.focus, out owner) != 0 && owner == pid, "focus");
            return ui.focus;
        }
        void WriteDraft(string text)
        {
            // ValuePattern.SetValue can leave contenteditable displaying a
            // string without an input event. Route printable characters only
            // to the focused Chromium widget. Never send Enter or shortcuts.
            if (ClassName(hwnd).StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal) && !text.Any(char.IsControl))
            {
                var widget = ChromeTarget();
                for (int i = 0; i < text.Length; i += 64)
                {
                    Require(focus.Focused(editor) && Foreground(), "focus");
                    int end = Math.Min(text.Length, i + 64);
                    for (int j = i; j < end; j++)
                        Require(ChromeTarget() == widget && PostMessage(widget, 0x102, (IntPtr)text[j], (IntPtr)1), "partial");
                    Require(Wait(() => Draft() == text.Substring(0, end)), "partial");
                }
                return;
            }
            var value = Pattern<ValuePattern>(editor, ValuePattern.Pattern);
            if (value != null)
            {
                Require(!value.Current.IsReadOnly, "editor");
                value.SetValue(text);
                return;
            }
            IntPtr child = NativeEdit(editor), result;
            Require(child != IntPtr.Zero && focus.Focused(editor) && Foreground(), "focus");
            Require(SendMessageTimeout(child, 0x000c, IntPtr.Zero, text.Replace("\n", "\r\n"),
                2, 1500, out result) != IntPtr.Zero && result != IntPtr.Zero, "write");
        }
        AutomationElement Composer(AutomationElement field)
        {
            var ancestor = field;
            for (int i = 0; i < 14; i++)
            {
                ancestor = TreeWalker.RawViewWalker.GetParent(ancestor);
                if (ancestor == null || Automation.Compare(ancestor, root) || ancestor.Current.ControlType == ControlType.Document) break;
                // An editor in a sidebar or search bar must never inherit a
                // sibling composer's buttons from the enclosing application.
                if (Find(ancestor, ControlType.Edit, ControlType.Document).Where(Editor).Take(2).Count() > 1) break;
                var controls = Find(ancestor, Actions).ToArray();
                if (controls.Any(IsModel) || controls.Any(el => Send.Concat(Stop).Concat(Queue).Contains(Label(el))))
                    return ancestor;
            }
            return null;
        }
        void Bind()
        {
            foreach (var field in Find(root, ControlType.Edit, ControlType.Document).Where(Editor))
            {
                var group = Composer(field);
                if (group == null) continue;
                Require(editor == null, "editor");
                editor = field;
                area = group;
            }
            Require(editor != null, "editor");
        }
        bool Project()
        {
            if (!creating) return true;
            var folder = request.folder ?? "";
            var controls = Find(root, ControlType.Button, ControlType.ComboBox).Where(el => {
                var rect = el.Current.BoundingRectangle;
                var box = area.Current.BoundingRectangle;
                return rect.Left >= box.Left - 25 && rect.Right <= box.Right + 25 &&
                    rect.Bottom >= box.Top - 95 && rect.Top <= box.Bottom + 20;
            });
            return controls.Count(el => {
                if (folder.Length == 0) return NoProject.Contains(Label(el));
                return string.Equals(el.Current.HelpText, folder, StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(el.Current.Name, folder, StringComparison.OrdinalIgnoreCase) ||
                    (request.uniqueProjectName && string.Equals(el.Current.Name, Path.GetFileName(folder), StringComparison.OrdinalIgnoreCase));
            }) == 1;
        }
        bool Fresh()
        {
            return Find(root, ControlType.Text).Any(el => Regex.IsMatch(Plain(el.Current.Name),
                @"^(我们要构建什么|你想让我们在.{1,150}中构建什么|what (?:shall|should|would you like to|do you want to|can we|will we) (?:we )?build(?: in .{1,150})?|start a new conversation|开始新对话)[?？]?$",
                RegexOptions.IgnoreCase)) && !Find(root, ControlType.Button).Any(el => Stop.Contains(Label(el)) ||
                    new[] { "copy response", "复制回复", "good response", "bad response", "重新生成" }.Contains(Label(el)));
        }
        void Verify()
        {
            Require(Foreground(), "inactive");
            Require(Visible(editor) && Visible(area) && editor.Current.IsEnabled, "editor");
            if (creating)
            {
                Require(Fresh(), "newPage");
                Require(Project(), "project");
                return;
            }
            var documents = Find(root, ControlType.Document).Where(el => !Automation.Compare(editor, el)).ToList();
            Require(documents.Count <= 1, "window");
            var page = documents.SingleOrDefault() ?? root;
            var uri = Pattern<ValuePattern>(page, ValuePattern.Pattern)?.Current.Value;
            Uri url;
            if (Uri.TryCreate(uri, UriKind.Absolute, out url))
            {
                if (!codex && url.Host == "127.0.0.1" && url.AbsolutePath.StartsWith("/c/"))
                {
                    Require(url.AbsolutePath == "/c/" + request.uuid, "wrong");
                    return;
                }
                if (codex && url.AbsolutePath.StartsWith("/thread/") && !string.IsNullOrEmpty(request.threadId))
                    Require(url.AbsolutePath == "/thread/" + request.threadId, "wrong");
            }
            var anchors = (request.anchors ?? new string[0]).Select(Plain).Where(s => s.Length > 0).Distinct().ToArray();
            if (codex)
            {
                string title = Plain(request.title);
                Require(title.Length != 0 && new[] { page.Current.Name, root.Current.Name }.Select(Plain)
                    .Any(n => n == title || n == title + " - Codex" || n == title + " — Codex"), "wrong");
                Require(anchors.Any(a => a.Length >= 12) || anchors.Length >= 2, "anchor");
            }
            else Require(anchors.Length >= 2 && anchors.Any(a => a.Length >= 12), "anchor");
            var texts = new HashSet<string>(Find(page, ControlType.Text).Select(el => Plain(el.Current.Name)));
            Require(anchors.All(texts.Contains), "anchor");
        }

        static bool IsModel(AutomationElement el)
        {
            var value = ModelName(el.Current.Name);
            return Regex.IsMatch(value, @"^(gpt\d|gemini[a-z0-9])") && el.Current.ControlType != ControlType.MenuItem;
        }
        AutomationElement Selector()
        {
            return Unique(Find(area, Actions).Where(IsModel), "selector");
        }
        int CurrentLevel(string name)
        {
            var current = ModelName(name);
            var model = request.choice.model.ToLowerInvariant();
            foreach (var key in new[] { Fold(model), Fold(model.Replace("gemini-4-", "gemini-")) })
            {
                if (current == key) return -1;
                if (current.StartsWith(key, StringComparison.Ordinal))
                {
                    int level = Level(current.Substring(key.Length));
                    if (level >= 0) return level;
                }
            }
            return -2; // different model
        }
        bool Ready()
        {
            if (request.choice == null) return true;
            int level = CurrentLevel(Selector().Current.Name);
            return level != -2 && (string.IsNullOrEmpty(request.choice.effort) || level == Level(request.choice.effort));
        }
        static void Invoke(AutomationElement el)
        {
            Require(el.Current.IsEnabled && Visible(el), "option");
            var invoke = Pattern<InvokePattern>(el, InvokePattern.Pattern);
            if (invoke != null) { invoke.Invoke(); return; }
            var item = Pattern<SelectionItemPattern>(el, SelectionItemPattern.Pattern);
            if (item != null) { item.Select(); return; }
            var expand = Pattern<ExpandCollapsePattern>(el, ExpandCollapsePattern.Pattern);
            Require(expand != null, "option");
            expand.Expand();
        }
        void CanChange()
        {
            Verify();
            Require(Draft() == "", "draft");
            Require(!request.pending && !Buttons(Stop).Any(), "active");
        }
        void Select(AutomationElement el)
        {
            CanChange();
            Invoke(el);
            Thread.Sleep(175);
        }
        static string Key(AutomationElement el) { return string.Join(".", el.GetRuntimeId()); }
        readonly HashSet<string> prior = new HashSet<string>();
        IEnumerable<AutomationElement> Options()
        {
            return Find(root, Actions).Where(e => !prior.Contains(Key(e)) && e.Current.IsEnabled);
        }
        AutomationElement Option(Func<string, bool> match)
        {
            var found = Options().Where(el => match(Label(el))).Take(2).ToArray();
            Require(found.Length < 2, "row");
            return found.SingleOrDefault();
        }
        void Open()
        {
            prior.Clear();
            foreach (var el in Find(root, Actions)) prior.Add(Key(el));
            Select(Selector());
            Require(Wait(() => Options().Any()), "picker");
        }
        // Target only the verified HWND and focused menu control. Never inject
        // global keyboard events. Each movement must update the model label.
        void Arrow(AutomationElement el, int key)
        {
            el.SetFocus();
            Thread.Sleep(80);
            CanChange();
            Require(Automation.Compare(AutomationElement.FocusedElement, el) && Foreground(), "focus");
            Require(PostMessage(hwnd, 0x100, (IntPtr)key, (IntPtr)1), "option");
            PostMessage(hwnd, 0x101, (IntPtr)key, (IntPtr)unchecked((int)0xc0000001));
        }
        void Choose()
        {
            if (request.choice == null) return;
            string effort = request.choice.effort;
            int wanted = Level(effort);
            Require(!string.IsNullOrEmpty(request.choice.model) && (string.IsNullOrEmpty(effort) || wanted >= 0), "model");
            if (Ready()) return;
            CanChange();
            bool different = CurrentLevel(Selector().Current.Name) == -2;
            Open();
            if (different || (!codex && Option(name => Level(Fold(name)) == wanted) == null))
            {
                var submenu = Option(name => new[] { "select model", "choose model", "选择模型" }.Contains(name));
                if (submenu != null) Select(submenu);
                var row = Option(name => CurrentLevel(name) != -2);
                if (row == null && codex)
                {
                    var current = ModelName(Selector().Current.Name);
                    var nested = Option(name => current.StartsWith(ModelName(name), StringComparison.Ordinal) &&
                        Regex.IsMatch(ModelName(name), @"^gpt\d"));
                    if (nested != null) Select(nested);
                    row = Option(name => CurrentLevel(name) != -2);
                }
                if (row != null)
                {
                    if (!codex && wanted >= 0 && CurrentLevel(row.Current.Name) != wanted)
                    {
                        var expand = Pattern<ExpandCollapsePattern>(row, ExpandCollapsePattern.Pattern);
                        if (expand != null && expand.Current.ExpandCollapseState == ExpandCollapseState.Collapsed)
                        { CanChange(); expand.Expand(); Thread.Sleep(200); }
                        else if (row.Current.ControlType == ControlType.MenuItem)
                        { Arrow(row, 0x27); Thread.Sleep(250); }
                        else Select(row);
                    }
                    else Select(row);
                }
                else Require(!different, "row");
            }
            if (!Ready() && wanted >= 0)
            {
                if (!Options().Any()) Open();
                var level = Option(name => Level(Fold(name)) == wanted);
                if (level != null) Select(level);
                else if (codex)
                {
                    for (int i = 0; i < Levels.Length && !Ready(); i++)
                    {
                        int index = CurrentLevel(Selector().Current.Name);
                        Require(index >= 0, "strength");
                        var slider = Unique(Options().Where(e => e.Current.ControlType == ControlType.Slider ||
                            new[] { "强度", "推理强度", "reasoning effort", "effort" }.Contains(Label(e))), "strength");
                        var range = Pattern<RangeValuePattern>(slider, RangeValuePattern.Pattern);
                        if (range != null && !range.Current.IsReadOnly && range.Current.SmallChange > 0)
                        {
                            CanChange();
                            double next = range.Current.Value + Math.Sign(wanted - index) * range.Current.SmallChange;
                            Require(next >= range.Current.Minimum && next <= range.Current.Maximum, "strength");
                            range.SetValue(next);
                        }
                        else Arrow(slider, index < wanted ? 0x27 : 0x25);
                        Require(Wait(() => CurrentLevel(Selector().Current.Name) != index), "strength");
                        int now = CurrentLevel(Selector().Current.Name);
                        Require(now >= 0 && Math.Abs(now - wanted) < Math.Abs(index - wanted), "strength");
                    }
                }
            }
            Require(Wait(Ready), "model");
            if (Options().Any())
            {
                var expanded = Pattern<ExpandCollapsePattern>(Selector(), ExpandCollapsePattern.Pattern);
                if (expanded?.Current.ExpandCollapseState == ExpandCollapseState.Expanded) expanded.Collapse();
                else
                {
                    var focused = AutomationElement.FocusedElement;
                    if (focused != null && Options().Any(el => Automation.Compare(el, focused))) Arrow(focused, 0x1b);
                }
            }
            CanChange();
            Require(Ready(), "model");
        }
        IEnumerable<AutomationElement> Buttons(IEnumerable<string> labels)
        {
            return Find(area, ControlType.Button).Where(b => b.Current.IsEnabled && labels.Contains(Label(b)));
        }
        string Run()
        {
            Require(new[] { "new", "probe", "send", "applyModel", "stop" }.Contains(request.command), "wrong");
            if (IsIconic(hwnd)) ShowWindowAsync(hwnd, 9);
            if (!Foreground() && !SetForegroundWindow(hwnd))
            {
                try { root.SetFocus(); } catch (InvalidOperationException) { }
            }
            Require(Wait(Foreground, 20), "inactive");
            if (creating && !Fresh())
            {
                Require(!request.draftOnly, "newPage");
                var button = Unique(Find(root, ControlType.Button, ControlType.Hyperlink).Where(el => NewChat.Contains(Label(el))), "new");
                Require(Foreground(), "inactive");
                Invoke(button);
                Require(Wait(Fresh, 24), "newPage");
            }
            Bind();
            Verify();
            if (request.command == "probe") return Buttons(Stop).Count() == 1 ? "running" : "ready";
            if (request.command == "stop")
            {
                var stop = Unique(Buttons(Stop), "idle");
                Verify();
                submitted = true;
                Invoke(stop);
                return Wait(() => !Buttons(Stop).Any()) ? "stopped" : "uncertain";
            }

            string text = (request.text ?? "").Replace("\r\n", "\n");
            Require(!request.draftOnly || (creating && codex), "draft");
            string expected = request.draftOnly ? text : "";
            Require(Draft() == expected, "draft");
            if (!request.draftOnly) Choose();
            Verify();
            Require(Ready(), "model");
            if (request.command == "applyModel")
            {
                Require(request.choice != null && Draft() == "" && text == "", "model");
                return "ready";
            }
            Require(text.Length > 0 && text.IndexOf('\0') < 0, "empty");
            focus.Focus(editor);
            Require(Wait(() => focus.Focused(editor)), "focus");
            Verify();
            Require(Draft() == expected && Ready(), "draft");
            if (!request.draftOnly) WriteDraft(text);
            Require(Wait(() => Draft() == text), "partial");
            var labels = Send.Concat(Queue).ToArray();
            Require(Wait(() => Buttons(labels).Any()), "write");
            var buttonToPress = Unique(Buttons(labels), "write");
            bool queue = Queue.Contains(Label(buttonToPress));
            Verify();
            Require(focus.Focused(editor) && Draft() == text && Ready(), "write");
            Require(queue || !Buttons(Stop).Any(), "write");
            Require(Foreground() && Automation.Compare(buttonToPress, Unique(Buttons(labels), "write")), "write");
            submitted = true;
            Invoke(buttonToPress);
            if (Wait(() => Draft() == "", 25)) return queue ? "queued" : "sent";
            return Draft() == text ? "unconfirmed" : "uncertain";
        }
    }
}
