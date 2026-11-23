param(
  [Parameter(Mandatory = $true)][string]$Payload
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Payload)) | ConvertFrom-Json

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class GatitaInput {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, IntPtr dwExtraInfo);
    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public INPUTUNION u;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    public const uint INPUT_KEYBOARD = 1;
    public const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    public const uint LEFTDOWN = 0x0002;
    public const uint LEFTUP = 0x0004;
    public const uint RIGHTDOWN = 0x0008;
    public const uint RIGHTUP = 0x0010;
    public const uint MIDDLEDOWN = 0x0020;
    public const uint MIDDLEUP = 0x0040;
    public const uint WHEEL = 0x0800;
    public const uint HWHEEL = 0x1000;

    public static void EnableDpiAwareness() {
        try {
            // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (IntPtr)(-4)
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        } catch {
            // Older Windows builds fall back to SetProcessDPIAware.
        }
        try {
            SetProcessDPIAware();
        } catch {
            // Ignore.
        }
    }

    public static void Move(int x, int y) {
        SetCursorPos(x, y);
    }

    public static void MouseButton(string button, bool down) {
        uint flag;
        string b = (button ?? "left").ToLowerInvariant();
        if (b == "right") flag = down ? RIGHTDOWN : RIGHTUP;
        else if (b == "middle") flag = down ? MIDDLEDOWN : MIDDLEUP;
        else flag = down ? LEFTDOWN : LEFTUP;
        mouse_event(flag, 0, 0, 0, IntPtr.Zero);
    }

    public static void Click(string button, int count) {
        int times = Math.Max(1, Math.Min(3, count));
        for (int i = 0; i < times; i++) {
            MouseButton(button, true);
            Thread.Sleep(35);
            MouseButton(button, false);
            if (i + 1 < times) Thread.Sleep(55);
        }
    }

    public static void Drag(int fromX, int fromY, int toX, int toY, int durationMs) {
        SetCursorPos(fromX, fromY);
        Thread.Sleep(60);
        mouse_event(LEFTDOWN, 0, 0, 0, IntPtr.Zero);
        Thread.Sleep(60);
        int dur = Math.Max(80, Math.Min(3000, durationMs));
        int steps = Math.Max(10, Math.Min(60, dur / 15));
        int stepSleep = Math.Max(5, dur / steps);
        for (int i = 1; i <= steps; i++) {
            int x = fromX + (toX - fromX) * i / steps;
            int y = fromY + (toY - fromY) * i / steps;
            SetCursorPos(x, y);
            Thread.Sleep(stepSleep);
        }
        Thread.Sleep(60);
        mouse_event(LEFTUP, 0, 0, 0, IntPtr.Zero);
    }

    public static void Scroll(int clicks, bool horizontal) {
        uint flag = horizontal ? HWHEEL : WHEEL;
        mouse_event(flag, 0, 0, clicks * 120, IntPtr.Zero);
    }

    private static void SendKeyInput(ushort vk, ushort scan, uint flags) {
        var inp = new INPUT {
            type = INPUT_KEYBOARD,
            u = new INPUTUNION {
                ki = new KEYBDINPUT {
                    wVk = vk,
                    wScan = scan,
                    dwFlags = flags,
                    time = 0,
                    dwExtraInfo = IntPtr.Zero,
                }
            }
        };
        SendInput(1, new[] { inp }, Marshal.SizeOf(typeof(INPUT)));
    }

    private static bool IsExtendedKey(ushort vk) {
        return vk == 0xA3 || vk == 0xA5 // RControl, RMenu
            || vk == 0x5B || vk == 0x5C || vk == 0x5D // LWin, RWin, Apps
            || (vk >= 0x21 && vk <= 0x28) // PgUp, PgDn, End, Home, Left, Up, Right, Down
            || vk == 0x2C || vk == 0x2D || vk == 0x2E // PrintScreen, Insert, Delete
            || vk == 0x6F || vk == 0x90; // NumpadDivide, NumLock
    }

    public static void TypeText(string text, int charDelayMs) {
        if (string.IsNullOrEmpty(text)) return;
        int delay = Math.Max(0, Math.Min(50, charDelayMs));
        foreach (char ch in text) {
            if (ch == '\r') continue;
            if (ch == '\n') {
                SendKeyInput(0x0D, 0, 0);
                Thread.Sleep(8);
                SendKeyInput(0x0D, 0, KEYEVENTF_KEYUP);
            } else {
                SendKeyInput(0, (ushort)ch, KEYEVENTF_UNICODE);
                SendKeyInput(0, (ushort)ch, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
            }
            if (delay > 0) Thread.Sleep(delay);
        }
    }

    private static ushort ResolveVk(string raw) {
        string k = (raw ?? "").Trim().ToUpperInvariant();
        switch (k) {
            case "CTRL":
            case "CONTROL":
            case "LCTRL":
                return (ushort)Keys.LControlKey;
            case "RCTRL":
                return (ushort)Keys.RControlKey;
            case "SHIFT":
            case "LSHIFT":
                return (ushort)Keys.LShiftKey;
            case "RSHIFT":
                return (ushort)Keys.RShiftKey;
            case "ALT":
            case "LALT":
            case "OPTION":
                return (ushort)Keys.LMenu;
            case "RALT":
                return (ushort)Keys.RMenu;
            case "WIN":
            case "SUPER":
            case "CMD":
            case "META":
            case "LWIN":
                return (ushort)Keys.LWin;
            case "RWIN":
                return (ushort)Keys.RWin;
            case "ENTER":
            case "RETURN":
                return (ushort)Keys.Return;
            case "ESC":
            case "ESCAPE":
                return (ushort)Keys.Escape;
            case "SPACE":
            case "SPACEBAR":
                return (ushort)Keys.Space;
            case "TAB":
                return (ushort)Keys.Tab;
            case "BACKSPACE":
            case "BS":
            case "BACK":
                return (ushort)Keys.Back;
            case "DEL":
            case "DELETE":
                return (ushort)Keys.Delete;
            case "INS":
            case "INSERT":
                return (ushort)Keys.Insert;
            case "HOME":
                return (ushort)Keys.Home;
            case "END":
                return (ushort)Keys.End;
            case "PGUP":
            case "PAGEUP":
                return (ushort)Keys.PageUp;
            case "PGDN":
            case "PAGEDOWN":
                return (ushort)Keys.PageDown;
            case "UP":
                return (ushort)Keys.Up;
            case "DOWN":
                return (ushort)Keys.Down;
            case "LEFT":
                return (ushort)Keys.Left;
            case "RIGHT":
                return (ushort)Keys.Right;
            case "PRINTSCREEN":
            case "PRTSC":
            case "SNAPSHOT":
                return (ushort)Keys.PrintScreen;
            case "CAPSLOCK":
            case "CAPS":
                return (ushort)Keys.CapsLock;
            case "NUMLOCK":
                return (ushort)Keys.NumLock;
            case "SCROLLLOCK":
                return (ushort)Keys.Scroll;
            case "PAUSE":
            case "BREAK":
                return (ushort)Keys.Pause;
            case "MENU":
            case "APPS":
                return (ushort)Keys.Apps;
            case "-":
            case "MINUS":
            case "SUBTRACT":
                return (ushort)Keys.OemMinus;
            case "=":
            case "EQUALS":
            case "PLUS":
                return (ushort)Keys.Oemplus;
            case "[":
            case "LBRACKET":
                return (ushort)Keys.OemOpenBrackets;
            case "]":
            case "RBRACKET":
                return (ushort)Keys.OemCloseBrackets;
            case "\\":
            case "BACKSLASH":
                return (ushort)Keys.OemPipe;
            case ";":
            case "SEMICOLON":
                return (ushort)Keys.OemSemicolon;
            case "'":
            case "QUOTE":
            case "APOSTROPHE":
                return (ushort)Keys.OemQuotes;
            case ",":
            case "COMMA":
                return (ushort)Keys.Oemcomma;
            case ".":
            case "PERIOD":
                return (ushort)Keys.OemPeriod;
            case "/":
            case "SLASH":
                return (ushort)Keys.OemQuestion;
            case "`":
            case "GRAVE":
            case "BACKTICK":
            case "TILDE":
                return (ushort)Keys.Oemtilde;
            case "VOLUMEUP":
                return (ushort)Keys.VolumeUp;
            case "VOLUMEDOWN":
                return (ushort)Keys.VolumeDown;
            case "MUTE":
            case "VOLUMEMUTE":
                return (ushort)Keys.VolumeMute;
            case "PLAYPAUSE":
                return (ushort)Keys.MediaPlayPause;
            case "NEXTTRACK":
                return (ushort)Keys.MediaNextTrack;
            case "PREVTRACK":
                return (ushort)Keys.MediaPreviousTrack;
        }
        if (k.Length == 1 && k[0] >= '0' && k[0] <= '9') {
            return (ushort)(Keys.D0 + (k[0] - '0'));
        }
        Keys parsed;
        if (Enum.TryParse(k, true, out parsed)) {
            return (ushort)parsed;
        }
        throw new ArgumentException("Unknown key: " + raw);
    }

    public static void KeyCombo(string combo, int holdMs) {
        string[] parts = (combo ?? "").Split('+');
        if (parts.Length == 0) throw new ArgumentException("Empty key combo.");
        var vks = new List<ushort>();
        foreach (string part in parts) {
            string p = part.Trim();
            if (p.Length == 0) continue;
            vks.Add(ResolveVk(p));
        }
        if (vks.Count == 0) throw new ArgumentException("Empty key combo.");

        int hold = Math.Max(20, Math.Min(3000, holdMs));
        for (int i = 0; i < vks.Count - 1; i++) {
            ushort vk = vks[i];
            SendKeyInput(vk, 0, IsExtendedKey(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
            Thread.Sleep(15);
        }
        ushort mainVk = vks[vks.Count - 1];
        uint mainExt = IsExtendedKey(mainVk) ? KEYEVENTF_EXTENDEDKEY : 0;
        SendKeyInput(mainVk, 0, mainExt);
        Thread.Sleep(hold);
        SendKeyInput(mainVk, 0, mainExt | KEYEVENTF_KEYUP);
        for (int i = vks.Count - 2; i >= 0; i--) {
            ushort vk = vks[i];
            uint ext = IsExtendedKey(vk) ? KEYEVENTF_EXTENDEDKEY : 0;
            Thread.Sleep(15);
            SendKeyInput(vk, 0, ext | KEYEVENTF_KEYUP);
        }
    }
}
"@ -ReferencedAssemblies System.Windows.Forms, System.Drawing

[GatitaInput]::EnableDpiAwareness()
$action = [string]$json.action

function Out-Json($obj) {
  $obj | ConvertTo-Json -Compress -Depth 6
}

function Get-MonitorsList() {
  $screens = [System.Windows.Forms.Screen]::AllScreens
  $list = @()
  for ($i = 0; $i -lt $screens.Length; $i++) {
    $s = $screens[$i]
    $list += @{
      index = $i
      primary = [bool]$s.Primary
      left = $s.Bounds.Left
      top = $s.Bounds.Top
      width = $s.Bounds.Width
      height = $s.Bounds.Height
      workWidth = $s.WorkingArea.Width
      workHeight = $s.WorkingArea.Height
    }
  }
  return ,$list
}

function Col-Label([int]$index) {
  $n = $index
  $out = ''
  while ($n -ge 0) {
    $out = [char](65 + ($n % 26)) + $out
    $n = [int][Math]::Floor($n / 26) - 1
  }
  return $out
}

function Invoke-Screenshot($shot) {
  $screens = [System.Windows.Forms.Screen]::AllScreens
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds

  if ($shot.crop) {
    $bounds = New-Object System.Drawing.Rectangle ([int]$shot.crop.left), ([int]$shot.crop.top), ([int]$shot.crop.width), ([int]$shot.crop.height)
  } elseif ($null -ne $shot.monitor -and [int]$shot.monitor -ge 0 -and [int]$shot.monitor -lt $screens.Length) {
    $bounds = $screens[[int]$shot.monitor].Bounds
  } elseif ($shot.fullScreen) {
    $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  }

  if ($bounds.Width -lt 16 -or $bounds.Height -lt 16) {
    throw "Invalid screenshot bounds: $($bounds.Width)x$($bounds.Height)"
  }

  $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $graphics.Dispose()

  $maxWidth = 1440
  if ($bitmap.Width -gt $maxWidth) {
    $ratio = $maxWidth / $bitmap.Width
    $newWidth = [int]$maxWidth
    $newHeight = [Math]::Max(32, [int][Math]::Round($bitmap.Height * $ratio))
    $scaled = New-Object System.Drawing.Bitmap $newWidth, $newHeight
    $scaledGraphics = [System.Drawing.Graphics]::FromImage($scaled)
    $scaledGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $scaledGraphics.DrawImage($bitmap, 0, 0, $newWidth, $newHeight)
    $scaledGraphics.Dispose()
    $bitmap.Dispose()
    $bitmap = $scaled
  }

  $cols = 16
  if ($null -ne $shot.cols -and [int]$shot.cols -ge 4 -and [int]$shot.cols -le 26) { $cols = [int]$shot.cols }
  $rows = 10
  if ($null -ne $shot.rows -and [int]$shot.rows -ge 4 -and [int]$shot.rows -le 20) { $rows = [int]$shot.rows }
  $drawGrid = $true
  if ($null -ne $shot.grid) { $drawGrid = [bool]$shot.grid }
  $showCursor = $true
  if ($null -ne $shot.showCursor) { $showCursor = [bool]$shot.showCursor }

  $cursorPos = [System.Windows.Forms.Cursor]::Position

  if ($drawGrid -or $showCursor) {
    $g = [System.Drawing.Graphics]::FromImage($bitmap)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Drawing2D.TextRenderingHint]::ClearTypeGridFit

    $w = [float]$bitmap.Width
    $h = [float]$bitmap.Height

    if ($drawGrid) {
      $linePen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(78, 255, 102, 0)), 1
      $dotBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(95, 255, 255, 255))
      $pillBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(155, 10, 10, 12))
      $labelBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(230, 255, 160, 90))
      $rulerBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(200, 236, 236, 236))
      $font = New-Object System.Drawing.Font ('Consolas', 8.0, [System.Drawing.FontStyle]::Bold)
      $rulerFont = New-Object System.Drawing.Font ('Consolas', 7.5, [System.Drawing.FontStyle]::Regular)

      $cellW = $w / $cols
      $cellH = $h / $rows

      for ($c = 1; $c -lt $cols; $c++) {
        $cx = $c * $cellW
        $g.DrawLine($linePen, $cx, 0, $cx, $h)
      }
      for ($r = 1; $r -lt $rows; $r++) {
        $ry = $r * $cellH
        $g.DrawLine($linePen, 0, $ry, $w, $ry)
      }

      for ($r = 0; $r -lt $rows; $r++) {
        for ($c = 0; $c -lt $cols; $c++) {
          $x0 = $c * $cellW
          $y0 = $r * $cellH
          $centerX = $x0 + ($cellW * 0.5)
          $centerY = $y0 + ($cellH * 0.5)
          $g.FillEllipse($dotBrush, [float]($centerX - 1.5), [float]($centerY - 1.5), 3.0, 3.0)

          $lbl = (Col-Label $c) + ($r + 1).ToString()
          $sz = $g.MeasureString($lbl, $font)
          if ($cellW -ge ($sz.Width + 4) -and $cellH -ge ($sz.Height + 4)) {
            $g.FillRectangle($pillBrush, [float]($x0 + 2), [float]($y0 + 2), [float]($sz.Width + 2), [float]($sz.Height))
            $g.DrawString($lbl, $font, $labelBrush, [float]($x0 + 3), [float]($y0 + 2))
          }
        }
      }

      # Subtle 0..1000 normalized ruler ticks along top and left edges
      for ($t = 100; $t -le 900; $t += 100) {
        $tx = ($t / 1000.0) * $w
        $ty = ($t / 1000.0) * $h
        $tStr = $t.ToString()
        $tsz = $g.MeasureString($tStr, $rulerFont)
        $g.FillRectangle($pillBrush, [float]($tx - ($tsz.Width / 2)), [float]($h - $tsz.Height - 2), [float]$tsz.Width, [float]$tsz.Height)
        $g.DrawString($tStr, $rulerFont, $rulerBrush, [float]($tx - ($tsz.Width / 2)), [float]($h - $tsz.Height - 2))
        $g.FillRectangle($pillBrush, [float]($w - $tsz.Width - 2), [float]($ty - ($tsz.Height / 2)), [float]$tsz.Width, [float]$tsz.Height)
        $g.DrawString($tStr, $rulerFont, $rulerBrush, [float]($w - $tsz.Width - 2), [float]($ty - ($tsz.Height / 2)))
      }

      $linePen.Dispose(); $dotBrush.Dispose(); $pillBrush.Dispose(); $labelBrush.Dispose(); $rulerBrush.Dispose(); $font.Dispose(); $rulerFont.Dispose()
    }

    if ($showCursor -and $cursorPos.X -ge $bounds.Left -and $cursorPos.X -lt ($bounds.Left + $bounds.Width) -and $cursorPos.Y -ge $bounds.Top -and $cursorPos.Y -lt ($bounds.Top + $bounds.Height)) {
      $sx = (($cursorPos.X - $bounds.Left) / [float]$bounds.Width) * $w
      $sy = (($cursorPos.Y - $bounds.Top) / [float]$bounds.Height) * $h
      $outerPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(220, 0, 0, 0)), 4
      $innerPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(245, 255, 102, 0)), 2
      $g.DrawEllipse($outerPen, [float]($sx - 9), [float]($sy - 9), 18.0, 18.0)
      $g.DrawEllipse($innerPen, [float]($sx - 9), [float]($sy - 9), 18.0, 18.0)
      $outerPen.Dispose(); $innerPen.Dispose()
    }

    $g.Dispose()
  }

  $directory = Split-Path -Parent $shot.outputPath
  if (!(Test-Path $directory)) { New-Item -ItemType Directory -Force -Path $directory | Out-Null }
  $bitmap.Save($shot.outputPath, [System.Drawing.Imaging.ImageFormat]::Png)

  $res = @{
    ok = $true
    path = $shot.outputPath
    width = $bitmap.Width
    height = $bitmap.Height
    boundsLeft = $bounds.Left
    boundsTop = $bounds.Top
    screenWidth = $bounds.Width
    screenHeight = $bounds.Height
    cols = $cols
    rows = $rows
    cursorX = $cursorPos.X
    cursorY = $cursorPos.Y
    monitors = (Get-MonitorsList)
  }
  $bitmap.Dispose()
  return $res
}

function Invoke-SingleStep($step) {
  if ($null -ne $step.delayMs -and [int]$step.delayMs -gt 0) {
    Start-Sleep -Milliseconds ([Math]::Min(15000, [int]$step.delayMs))
  }
  $act = [string]$step.action
  switch ($act) {
    'move' {
      [GatitaInput]::Move([int]$step.x, [int]$step.y)
    }
    'click' {
      if ($null -ne $step.x -and $null -ne $step.y) {
        [GatitaInput]::Move([int]$step.x, [int]$step.y)
        Start-Sleep -Milliseconds 60
      }
      $btn = if ($step.button) { [string]$step.button } else { 'left' }
      $cnt = if ($null -ne $step.count) { [int]$step.count } elseif ($step.doubleClick) { 2 } else { 1 }
      [GatitaInput]::Click($btn, $cnt)
    }
    'mouse_down' {
      if ($null -ne $step.x -and $null -ne $step.y) {
        [GatitaInput]::Move([int]$step.x, [int]$step.y)
        Start-Sleep -Milliseconds 40
      }
      $btn = if ($step.button) { [string]$step.button } else { 'left' }
      [GatitaInput]::MouseButton($btn, $true)
    }
    'mouse_up' {
      if ($null -ne $step.x -and $null -ne $step.y) {
        [GatitaInput]::Move([int]$step.x, [int]$step.y)
        Start-Sleep -Milliseconds 40
      }
      $btn = if ($step.button) { [string]$step.button } else { 'left' }
      [GatitaInput]::MouseButton($btn, $false)
    }
    'drag' {
      $dur = if ($null -ne $step.durationMs) { [int]$step.durationMs } else { 320 }
      [GatitaInput]::Drag([int]$step.fromX, [int]$step.fromY, [int]$step.toX, [int]$step.toY, $dur)
    }
    'scroll' {
      if ($null -ne $step.x -and $null -ne $step.y) {
        [GatitaInput]::Move([int]$step.x, [int]$step.y)
        Start-Sleep -Milliseconds 40
      }
      [GatitaInput]::Scroll([int]$step.clicks, [bool]$step.horizontal)
    }
    'type' {
      $cd = if ($null -ne $step.charDelayMs) { [int]$step.charDelayMs } else { 6 }
      [GatitaInput]::TypeText([string]$step.text, $cd)
    }
    'key' {
      $hold = if ($null -ne $step.holdMs) { [int]$step.holdMs } else { 35 }
      [GatitaInput]::KeyCombo([string]$step.keys, $hold)
    }
    'wait' {
      $ms = [Math]::Max(10, [Math]::Min(15000, [int]$step.ms))
      Start-Sleep -Milliseconds $ms
    }
    default {
      throw "Unknown sequence step action: $act"
    }
  }
  if ($null -ne $step.afterMs -and [int]$step.afterMs -gt 0) {
    Start-Sleep -Milliseconds ([Math]::Min(15000, [int]$step.afterMs))
  }
}

try {
  switch ($action) {
    'info' {
      $primary = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $virtual = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $pos = [System.Windows.Forms.Cursor]::Position
      Out-Json @{
        ok = $true
        primaryBounds = @{ left = $primary.Left; top = $primary.Top; width = $primary.Width; height = $primary.Height }
        virtualBounds = @{ left = $virtual.Left; top = $virtual.Top; width = $virtual.Width; height = $virtual.Height }
        monitors = (Get-MonitorsList)
        cursorX = $pos.X
        cursorY = $pos.Y
      }
    }
    'screenshot' {
      $res = Invoke-Screenshot $json
      Out-Json $res
    }
    'move' {
      [GatitaInput]::Move([int]$json.x, [int]$json.y)
      Out-Json @{ ok = $true; x = [int]$json.x; y = [int]$json.y }
    }
    'click' {
      if ($null -ne $json.x -and $null -ne $json.y) {
        [GatitaInput]::Move([int]$json.x, [int]$json.y)
        Start-Sleep -Milliseconds 65
      }
      $button = if ($json.button) { [string]$json.button } else { 'left' }
      $count = if ($null -ne $json.count) { [int]$json.count } elseif ($json.doubleClick) { 2 } else { 1 }
      [GatitaInput]::Click($button, $count)
      $position = [System.Windows.Forms.Cursor]::Position
      Out-Json @{ ok = $true; button = $button; count = $count; x = $position.X; y = $position.Y }
    }
    'scroll' {
      if ($null -ne $json.x -and $null -ne $json.y) {
        [GatitaInput]::Move([int]$json.x, [int]$json.y)
        Start-Sleep -Milliseconds 40
      }
      [GatitaInput]::Scroll([int]$json.clicks, [bool]$json.horizontal)
      Out-Json @{ ok = $true; clicks = [int]$json.clicks; horizontal = [bool]$json.horizontal }
    }
    'type' {
      $cd = if ($null -ne $json.charDelayMs) { [int]$json.charDelayMs } else { 6 }
      [GatitaInput]::TypeText([string]$json.text, $cd)
      Out-Json @{ ok = $true; characters = ([string]$json.text).Length }
    }
    'key' {
      $hold = if ($null -ne $json.holdMs) { [int]$json.holdMs } else { 35 }
      [GatitaInput]::KeyCombo([string]$json.keys, $hold)
      Out-Json @{ ok = $true; keys = [string]$json.keys }
    }
    'drag' {
      $dur = if ($null -ne $json.durationMs) { [int]$json.durationMs } else { 320 }
      [GatitaInput]::Drag([int]$json.fromX, [int]$json.fromY, [int]$json.toX, [int]$json.toY, $dur)
      Out-Json @{ ok = $true; fromX = [int]$json.fromX; fromY = [int]$json.fromY; toX = [int]$json.toX; toY = [int]$json.toY }
    }
    'wait' {
      $ms = [Math]::Max(10, [Math]::Min(15000, [int]$json.ms))
      Start-Sleep -Milliseconds $ms
      Out-Json @{ ok = $true; waitedMs = $ms }
    }
    'sequence' {
      $steps = @($json.steps)
      $completed = 0
      foreach ($s in $steps) {
        Invoke-SingleStep $s
        $completed += 1
      }
      $shotOut = $null
      if ($json.screenshotAfter) {
        $delayAfter = if ($null -ne $json.screenshotDelayMs) { [Math]::Max(0, [Math]::Min(5000, [int]$json.screenshotDelayMs)) } else { 250 }
        if ($delayAfter -gt 0) { Start-Sleep -Milliseconds $delayAfter }
        $shotOut = Invoke-Screenshot $json.screenshotAfter
      }
      Out-Json @{
        ok = $true
        completedSteps = $completed
        screenshot = $shotOut
      }
    }
    'cursor' {
      $position = [System.Windows.Forms.Cursor]::Position
      $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      Out-Json @{ ok = $true; x = $position.X; y = $position.Y; screenWidth = $bounds.Width; screenHeight = $bounds.Height }
    }
    default {
      throw "Unknown action: $action"
    }
  }
} catch {
  Out-Json @{ ok = $false; error = $_.Exception.Message }
  exit 1
}
