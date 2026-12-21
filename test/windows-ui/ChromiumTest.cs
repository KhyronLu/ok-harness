// Real Chromium accessibility controls, no provider process, credentials,
// remote debugging, profile reuse or access to an existing browser window.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Automation;
using OKHarness;

internal static class ChromiumTest
{
    const string Html = @"<!doctype html><meta charset='utf-8'>
<title>Harness fixture TITLE</title>
<input aria-label='Search' value='keep search text'>
<p>Fixture question about a project</p><p>Earlier answer in this project</p>
<section role='group' aria-label='Compose'>
  <div id='box' contenteditable='true' role='textbox' aria-multiline='true'
       style='width:480px;height:60px;border:1px solid'></div>
  <button id='picker' onclick='levels.hidden=false'>GPT-6.3 Astra 中</button>
  <button id='send' disabled>发送</button>
</section>
<div id='levels' hidden>
  <button id='nested' onclick='models.hidden=false'>GPT-6.3 Astra</button>
  <input type='range' min='1' max='3' step='1' value='2' id='effort' aria-label='推理强度'>
</div>
<div id='models' hidden><button id='selectModel'>GPT-6.2 Astra</button></div>
<p id='result'>No message yet</p>
<script>
function update() {
  picker.textContent=nested.textContent+' '+['','轻度','中','高'][effort.value]
}
selectModel.onclick=()=>{
  nested.textContent=selectModel.textContent
  models.hidden=levels.hidden=true
  update()
}
effort.oninput=update
box.oninput=()=>{send.disabled=!box.innerText.trim()}
send.onclick=()=>{
  const search=document.querySelector('input').value
  result.textContent=search+' '+picker.textContent+' '+box.innerText
  box.textContent=''
  send.disabled=true
}
</script>";
    internal static void Run()
    {
        string key = Guid.NewGuid().ToString("N");
        string dir = Directory.CreateDirectory(Path.Combine(Path.GetTempPath(), "harness-ui-" + key)).FullName;
        string file = Path.Combine(dir, "chat.html");
        File.WriteAllText(file, Html.Replace("TITLE", key));
        string exe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            @"Google\Chrome\Application\chrome.exe");
        var start = new ProcessStartInfo(exe,
            "--no-first-run --no-default-browser-check --disable-background-networking --force-renderer-accessibility " +
            "--user-data-dir=\"" + Path.Combine(dir, "profile") + "\" --app=\"" + new Uri(file).AbsoluteUri + "\"")
            { UseShellExecute = false };
        try
        {
            using (var chrome = Process.Start(start))
            try
            {
                for (int i = 0; i < 80 && !chrome.HasExited; i++)
                {
                    chrome.Refresh();
                    if (chrome.MainWindowHandle != IntPtr.Zero && chrome.MainWindowTitle.Contains(key)) break;
                    Thread.Sleep(150);
                }
                if (chrome.HasExited || !chrome.MainWindowTitle.Contains(key)) throw new Exception("Missing isolated Chromium page");
                var handle = chrome.MainWindowHandle;
                var root = AutomationElement.FromHandle(handle);
                if (root.Current.ProcessId != chrome.Id) throw new Exception("Unexpected Chromium host");
                Thread.Sleep(700);
                var input = new WindowRequest {
                    command = "send", agent = "codex", text = "窗口发送测试", title = "Harness fixture " + key,
                    anchors = new[] { "Fixture question about a project", "Earlier answer in this project" },
                    choice = new ModelChoice { model = "gpt-6.2-astra", effort = "high" }
                };
                string status = WindowActions.Execute(handle, input);
                if (status != "sent")
                {
                    foreach (AutomationElement el in root.FindAll(TreeScope.Descendants, Condition.TrueCondition))
                    {
                        var type = el.Current.ControlType;
                        if (type == ControlType.Edit || type == ControlType.Document || type == ControlType.Slider || type == ControlType.Button)
                            Console.WriteLine("Chromium " + type.ProgrammaticName +
                                " visible=" + !el.Current.IsOffscreen + " focused=" + el.Current.HasKeyboardFocus +
                                " send=" + (el.Current.Name == "发送") + " enabled=" + el.Current.IsEnabled +
                                " value=" + el.GetCurrentPropertyValue(AutomationElement.IsValuePatternAvailableProperty) +
                                " text=" + el.GetCurrentPropertyValue(AutomationElement.IsTextPatternAvailableProperty));
                    }
                    throw new Exception("Chromium expected sent got " + status);
                }
                string expected = "keep search text GPT-6.2 Astra 高 " + input.text;
                if (!root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text))
                    .Cast<AutomationElement>().Any(el => el.Current.Name == expected))
                    throw new Exception("Missing exact Chromium receipt");
                Console.WriteLine("Chromium nested selector, effort slider, search isolation and editable send passed");
            }
            finally
            {
                if (!chrome.HasExited) { chrome.CloseMainWindow(); chrome.WaitForExit(5000); }
            }
        }
        finally
        {
            for (int i = 0; i < 15; i++)
                try { Directory.Delete(dir, true); break; } catch (IOException) { Thread.Sleep(200); }
        }
    }
}
