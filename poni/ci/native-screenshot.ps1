$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CursorPosition {
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr window, out Rect rect);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool GetClientRect(System.IntPtr window, out Rect rect);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(System.IntPtr window, ref Point point);
    [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(System.IntPtr window, out uint affinity);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(System.IntPtr window);
    [DllImport("user32.dll", EntryPoint="FindWindowW", CharSet=CharSet.Unicode, ExactSpelling=true)] private static extern IntPtr FindWindow(string className, string title);
    public static IntPtr FindWindowByTitle(string title) => FindWindow(null, title);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr window, out uint processId);
    [DllImport("user32.dll", EntryPoint="PostMessageW")] public static extern bool PostMessage(System.IntPtr window, uint message, System.IntPtr wParam, System.IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
}
'@
$outputDir = Join-Path $env:GITHUB_WORKSPACE 'native-observation'
New-Item -ItemType Directory -Force -Path $outputDir | Out-Null
$env:APPDATA = Join-Path $env:RUNNER_TEMP "poni-rebuild-profile-${env:GITHUB_RUN_ID}-${env:GITHUB_RUN_ATTEMPT}"
New-Item -ItemType Directory -Force -Path $env:APPDATA | Out-Null
$exe = Join-Path $env:GITHUB_WORKSPACE 'poni/src-tauri/target/release/poni-rebuild.exe'
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds

function Save-Screen([string]$name) {
    $bitmap = [System.Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
        $bitmap.Save((Join-Path $outputDir $name), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $graphics.Dispose(); $bitmap.Dispose() }
}

function Get-PoniRect([Diagnostics.Process]$child) {
    $child.Refresh()
    if ($child.HasExited) { throw "Application exited with code $($child.ExitCode)" }
    $geometry = [CursorPosition+Rect]::new()
    if ([CursorPosition]::GetWindowRect($child.MainWindowHandle, [ref]$geometry)) { return $geometry }
}

function Press-PoniShortcut {
    [CursorPosition]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    try {
        Start-Sleep -Milliseconds 100
        [CursorPosition]::keybd_event(0x4E, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 100
    } finally {
        [CursorPosition]::keybd_event(0x4E, 0, 2, [UIntPtr]::Zero)
        [CursorPosition]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    }
}

function Press-SnoozeFixtureShortcut {
    [CursorPosition]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    [CursorPosition]::keybd_event(0x10, 0, 0, [UIntPtr]::Zero)
    try {
        Start-Sleep -Milliseconds 100
        [CursorPosition]::keybd_event(0x50, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 100
    } finally {
        [CursorPosition]::keybd_event(0x50, 0, 2, [UIntPtr]::Zero)
        [CursorPosition]::keybd_event(0x10, 0, 2, [UIntPtr]::Zero)
        [CursorPosition]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    }
}

$process = $null
try {
    $ready = $false
    $center = $bounds.Left + $bounds.Width / 2
    for ($launch = 1; $launch -le 2 -and !$ready; $launch++) {
        $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:APPDATA "webview-$launch"
        $process = Start-Process -FilePath $exe -PassThru
        $startupDeadline = [DateTimeOffset]::UtcNow.AddSeconds(40)
        do {
            $position = Get-PoniRect $process
            if ($position -and [Math]::Abs(($position.Left + $position.Right) / 2 - $center) -lt 32 -and
                [Math]::Abs($position.Top - $bounds.Top) -lt 32) {
                $ready = $true
                break
            }
            Start-Sleep -Milliseconds 500
        } while ([DateTimeOffset]::UtcNow -lt $startupDeadline)
        if (!$ready) {
            Save-Screen "startup-attempt-$launch.png"
            Write-Warning "Launch $launch did not place the notch at the top center of the display."
            Stop-Process -Id $process.Id -Force
            $process.WaitForExit(5000) | Out-Null
        }
    }
    if (!$ready) { throw 'Poni did not initialize its notch window after two launches.' }
    [CursorPosition]::SetCursorPos([int]($bounds.X + $bounds.Width / 2), [int]($bounds.Y + 12)) | Out-Null
    Start-Sleep -Seconds 5
    Save-Screen 'home-hover.png'
    [CursorPosition]::SetCursorPos([int]($bounds.X + 10), [int]($bounds.Y + $bounds.Height - 10)) | Out-Null
    Start-Sleep -Seconds 2
    $before = Get-PoniRect $process
    if (!$before) { throw 'Could not inspect the initial Poni window.' }
    $beforeWidth = $before.Right - $before.Left
    if ($beforeWidth -ge 500) { throw 'The notch stayed open after the pointer left it.' }
    # Alt+N should open the compact window even when the pointer is elsewhere.
    $windowWidth = $beforeWidth
    Press-PoniShortcut
    $shortcutDeadline = [DateTimeOffset]::UtcNow.AddSeconds(8)
    do {
        $rect = Get-PoniRect $process
        if ($rect) { $windowWidth = $rect.Right - $rect.Left }
        if ($windowWidth -ge 500) { break }
        Start-Sleep -Milliseconds 250
    } while ([DateTimeOffset]::UtcNow -lt $shortcutDeadline)
    if ($windowWidth -lt 500) {
        Save-Screen 'shortcut-failure.png'
        throw "Alt+N did not open the panel; widths before/after were $beforeWidth/$windowWidth pixels."
    }
    function Click-Point([int]$x, [int]$y) {
        [CursorPosition]::SetCursorPos($x, $y) | Out-Null
        [CursorPosition]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
        [CursorPosition]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
    }
    Save-Screen 'desktop.png'
    # Alt+N opened Home. Left wraps to Currency, a module that needs the taller panel.
    [CursorPosition]::keybd_event(0x25, 0, 0, [UIntPtr]::Zero)
    [CursorPosition]::keybd_event(0x25, 0, 2, [UIntPtr]::Zero)
    Start-Sleep -Seconds 2
    $moduleRect = [CursorPosition+Rect]::new()
    if (![CursorPosition]::GetWindowRect($process.MainWindowHandle, [ref]$moduleRect)) { throw 'Could not inspect the module window.' }
    $moduleHeight = $moduleRect.Bottom - $moduleRect.Top
    $homeHeight = $rect.Bottom - $rect.Top
    Save-Screen 'currency.png'
    if ($moduleHeight -le $homeHeight) { throw "Module did not expand the panel; heights were $homeHeight/$moduleHeight pixels." }
    foreach ($module in @('chat', 'bluetooth', 'ai-usage')) {
        [CursorPosition]::keybd_event(0x25, 0, 0, [UIntPtr]::Zero)
        [CursorPosition]::keybd_event(0x25, 0, 2, [UIntPtr]::Zero)
        Start-Sleep -Seconds 2
        Save-Screen "$module.png"
    }
    for ($i = 0; $i -lt 4; $i++) {
        [CursorPosition]::keybd_event(0x27, 0, 0, [UIntPtr]::Zero)
        [CursorPosition]::keybd_event(0x27, 0, 2, [UIntPtr]::Zero)
    }
    Start-Sleep -Seconds 2
    $homeRect = [CursorPosition+Rect]::new()
    if (![CursorPosition]::GetWindowRect($process.MainWindowHandle, [ref]$homeRect) -or ($homeRect.Bottom - $homeRect.Top) -ne $homeHeight) {
        throw 'Home did not return to the compact height.'
    }
    # The positions correspond to the 1024x768 reference runner; screenshots record outcomes.
    if ($bounds.Width -eq 1024 -and $bounds.Height -eq 768) {
        Click-Point ($rect.Left + 209) ($rect.Top + 32)
        Start-Sleep -Seconds 2
        Click-Point ($rect.Left + 100) ($rect.Top + 65)
        foreach ($character in 'JAKARTA'.ToCharArray()) {
            $key = [byte][int][char]$character
            [CursorPosition]::keybd_event($key, 0, 0, [UIntPtr]::Zero)
            [CursorPosition]::keybd_event($key, 0, 2, [UIntPtr]::Zero)
        }
        [CursorPosition]::keybd_event(0x0D, 0, 0, [UIntPtr]::Zero)
        [CursorPosition]::keybd_event(0x0D, 0, 2, [UIntPtr]::Zero)
        Start-Sleep -Seconds 10
        Save-Screen 'weather-search.png'
        Click-Point ($rect.Left + 100) ($rect.Top + 100)
        Start-Sleep -Seconds 25
        Save-Screen 'weather-result.png'
        try {
            $uri = 'https://api.open-meteo.com/v1/forecast?latitude=-6.2&longitude=106.8&current=temperature_2m%2Crelative_humidity_2m%2Cweather_code%2Cwind_speed_10m%2Capparent_temperature%2Csurface_pressure%2Cuv_index%2Cis_day&daily=temperature_2m_max%2Ctemperature_2m_min%2Cweather_code%2Csunrise%2Csunset&hourly=temperature_2m%2Cweather_code%2Cprecipitation_probability%2Cis_day&timezone=auto&forecast_days=7'
            $forecast = Invoke-RestMethod -Uri $uri -TimeoutSec 20
            @{ ok = $true; days = @($forecast.daily.time).Count; hours = @($forecast.hourly.time).Count
                current_present = ($null -ne $forecast.current); timezone = $forecast.timezone } |
                ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'weather-probe.json') -Encoding UTF8
        } catch {
            @{ ok = $false; error = $_.Exception.Message } |
                ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'weather-probe.json') -Encoding UTF8
        }
        Click-Point ($rect.Left + 290) ($rect.Top + 32)
        Start-Sleep -Seconds 5
        Save-Screen 'system.png'
    }
    $mainHandle = $process.MainWindowHandle
    Click-Point ($rect.Right - 93) ($rect.Top + 25)
    $settingsHandle = [IntPtr]::Zero
    for ($attempt = 0; $attempt -lt 8 -and $settingsHandle -eq [IntPtr]::Zero; $attempt++) {
        Start-Sleep -Milliseconds 750
        $settingsHandle = [CursorPosition]::FindWindowByTitle('Poni Settings')
    }
    Save-Screen 'settings.png'
    if ($settingsHandle -eq [IntPtr]::Zero -or $settingsHandle -eq $mainHandle) {
        throw 'The gear did not open a separate Poni Settings window.'
    }
    $settingsPid = [uint32]0
    [CursorPosition]::GetWindowThreadProcessId($settingsHandle, [ref]$settingsPid) | Out-Null
    if ($settingsPid -ne [uint32]$process.Id) { throw 'Settings window belongs to another process.' }
    $settingsRect = [CursorPosition+Rect]::new()
    if (![CursorPosition]::GetWindowRect($settingsHandle, [ref]$settingsRect)) {
        throw 'Could not inspect the separate Settings window.'
    }
    $settingsWidth = $settingsRect.Right - $settingsRect.Left
    $screenTimeChecked = $false
    $pomodoroChecked = $false
    $geometryChecked = $false
    if ($bounds.Width -eq 1024 -and $bounds.Height -eq 768) {
        $dataPaths = @($env:APPDATA, [Environment]::GetFolderPath('ApplicationData')) |
            ForEach-Object { Join-Path $_ 'id.wfs.ponirebuild/data.json' } |
            Select-Object -Unique

        function Read-PoniProfile {
            $path = $dataPaths | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
            if ($path) { Get-Content -Raw -LiteralPath $path | ConvertFrom-Json }
        }

        function Wait-PoniState([scriptblock]$ready) {
            $deadline = [DateTime]::UtcNow.AddSeconds(8)
            do {
                if (& $ready) { return $true }
                Start-Sleep -Milliseconds 200
            } while ([DateTime]::UtcNow -lt $deadline)
            return $false
        }

        function Find-Setting([string]$text) {
            Click-Point ($settingsRect.Left + 30) ($settingsRect.Top + 98)
            Start-Sleep -Milliseconds 200
            [CursorPosition]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
            [CursorPosition]::keybd_event(0x41, 0, 0, [UIntPtr]::Zero)
            [CursorPosition]::keybd_event(0x41, 0, 2, [UIntPtr]::Zero)
            [CursorPosition]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 200
            [System.Windows.Forms.SendKeys]::SendWait($text)
            Start-Sleep -Milliseconds 400
            [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
            Start-Sleep -Milliseconds 400
        }

        Find-Setting 'show the buddy'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        $buddyHandle = [IntPtr]::Zero
        if (!(Wait-PoniState {
            $candidate = [CursorPosition]::FindWindowByTitle('Poni Buddy')
            $candidate -ne [IntPtr]::Zero -and [CursorPosition]::IsWindowVisible($candidate)
        })) {
            throw 'The Buddy switch did not show its own window.'
        }
        $buddyHandle = [CursorPosition]::FindWindowByTitle('Poni Buddy')
        $buddyClient = [CursorPosition+Rect]::new()
        $buddyOrigin = [CursorPosition+Point]::new()
        $buddyDpi = [CursorPosition]::GetDpiForWindow($buddyHandle)
        $expectedBuddySize = [int][Math]::Round(76 * $buddyDpi / 96, [MidpointRounding]::AwayFromZero)
        if (![CursorPosition]::GetClientRect($buddyHandle, [ref]$buddyClient) -or
            ![CursorPosition]::ClientToScreen($buddyHandle, [ref]$buddyOrigin) -or
            $buddyDpi -eq 0 -or $buddyClient.Right -lt $expectedBuddySize -or $buddyClient.Bottom -lt $expectedBuddySize) {
            Save-Screen 'buddy-size-failure.png'
            throw "Buddy client $($buddyClient.Right)x$($buddyClient.Bottom) at $buddyDpi DPI does not fit a $expectedBuddySize-pixel Buddy."
        }
        Start-Sleep -Seconds 2
        Save-Screen 'buddy-attached.png'

        $buddyCenter = [int]($expectedBuddySize / 2)
        [CursorPosition]::SetCursorPos(($buddyOrigin.X + $buddyCenter), ($buddyOrigin.Y + $buddyCenter)) | Out-Null
        Start-Sleep -Milliseconds 500
        Click-Point ($buddyOrigin.X + $buddyCenter) ($buddyOrigin.Y + $buddyCenter)
        $bubbleHandle = [IntPtr]::Zero
        if (!(Wait-PoniState {
            $candidate = [CursorPosition]::FindWindowByTitle('Ask Buddy')
            $candidate -ne [IntPtr]::Zero -and [CursorPosition]::IsWindowVisible($candidate) -and
                [CursorPosition]::GetForegroundWindow() -eq $candidate
        })) {
            Save-Screen 'buddy-chat-open-failure.png'
            throw 'Clicking Buddy did not open and focus the speech bubble.'
        }
        $bubbleHandle = [CursorPosition]::FindWindowByTitle('Ask Buddy')
        $bubbleRect = [CursorPosition+Rect]::new()
        if (![CursorPosition]::GetWindowRect($bubbleHandle, [ref]$bubbleRect) -or
            $bubbleRect.Left -lt $bounds.Left -or $bubbleRect.Right -gt $bounds.Right -or
            $bubbleRect.Top -lt $bounds.Top -or $bubbleRect.Bottom -gt $bounds.Bottom) {
            throw 'The Buddy speech bubble opened outside the desktop.'
        }
        Start-Sleep -Milliseconds 750
        Save-Screen 'buddy-chat.png'
        [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
        if (!(Wait-PoniState { ![CursorPosition]::IsWindowVisible($bubbleHandle) })) {
            throw 'Escape did not close the Buddy speech bubble.'
        }

        Find-Setting 'where it hangs'
        [System.Windows.Forms.SendKeys]::SendWait('%{DOWN}')
        Start-Sleep -Milliseconds 500
        [System.Windows.Forms.SendKeys]::SendWait('f{ENTER}')
        if (!(Wait-PoniState { (Read-PoniProfile).settings.buddy.side -eq 'free' })) {
            throw 'The Buddy placement did not save Free mode.'
        }
        Start-Sleep -Milliseconds 750
        $beforeDrag = [CursorPosition+Point]::new()
        if (![CursorPosition]::ClientToScreen($buddyHandle, [ref]$beforeDrag)) {
            throw 'Could not read the free Buddy before dragging.'
        }
        $dragX = $beforeDrag.X + $buddyCenter
        $dragY = $beforeDrag.Y + $buddyCenter
        [CursorPosition]::SetCursorPos($dragX, $dragY) | Out-Null
        Start-Sleep -Milliseconds 500
        [CursorPosition]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
        try {
            [CursorPosition]::SetCursorPos(($dragX - 10), ($dragY + 8)) | Out-Null
            Start-Sleep -Milliseconds 350
            [CursorPosition]::SetCursorPos(($dragX - 160), ($dragY + 125)) | Out-Null
            Start-Sleep -Milliseconds 650
        } finally {
            [CursorPosition]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
        }
        if (!(Wait-PoniState { $null -ne (Read-PoniProfile).settings.buddy.position })) {
            throw 'Dragging the free Buddy did not save its position.'
        }
        $free = (Read-PoniProfile).settings.buddy.position
        if ([Math]::Abs($free.x - $beforeDrag.X) -lt 100 -or $free.y - $beforeDrag.Y -lt 65) {
            throw 'The free Buddy did not follow the drag.'
        }
        Save-Screen 'buddy-free.png'
        $picturePath = Join-Path $env:RUNNER_TEMP 'poni-buddy-test.png'
        $pictureBitmap = [System.Drawing.Bitmap]::new(40, 40)
        $pictureGraphics = [System.Drawing.Graphics]::FromImage($pictureBitmap)
        try {
            $pictureGraphics.Clear([System.Drawing.Color]::Lime)
            $pictureBitmap.Save($picturePath, [System.Drawing.Imaging.ImageFormat]::Png)
        } finally {
            $pictureGraphics.Dispose()
            $pictureBitmap.Dispose()
        }
        Find-Setting 'character buddy'
        [System.Windows.Forms.SendKeys]::SendWait('%{DOWN}')
        Start-Sleep -Milliseconds 500
        [System.Windows.Forms.SendKeys]::SendWait('m{ENTER}')
        if (!(Wait-PoniState {
            $dialog = [CursorPosition]::FindWindowByTitle('Choose a Buddy picture')
            $dialog -ne [IntPtr]::Zero -and [CursorPosition]::GetForegroundWindow() -eq $dialog
        })) {
            Save-Screen 'buddy-picker-failure.png'
            throw 'Selecting My own picture did not open the Buddy file picker.'
        }
        [System.Windows.Forms.SendKeys]::SendWait('%n')
        Set-Clipboard -Value $picturePath
        [System.Windows.Forms.SendKeys]::SendWait('^a')
        [System.Windows.Forms.SendKeys]::SendWait('^v')
        Start-Sleep -Milliseconds 250
        [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
        if (!(Wait-PoniState { (Read-PoniProfile).settings.buddy.pictures.idle.name -eq 'poni-buddy-test.png' })) {
            Save-Screen 'buddy-picker-save-failure.png'
            throw 'The Buddy file picker did not save the PNG.'
        }
        $picturePixel = [System.Drawing.Bitmap]::new(1, 1)
        $pictureSampler = [System.Drawing.Graphics]::FromImage($picturePixel)
        try {
            $pictureRendered = Wait-PoniState {
                $inside = $true
                foreach ($offset in @(2, ($expectedBuddySize - 3))) {
                    $pictureSampler.CopyFromScreen(($free.x + $offset), ($free.y + $offset), 0, 0, $picturePixel.Size)
                    $pixel = $picturePixel.GetPixel(0, 0)
                    $inside = $inside -and $pixel.G -ge 200 -and $pixel.R -le 60 -and $pixel.B -le 60
                }
                $pictureSampler.CopyFromScreen(($free.x + $expectedBuddySize + 2), ($free.y + $buddyCenter), 0, 0, $picturePixel.Size)
                $outside = $picturePixel.GetPixel(0, 0)
                $inside -and !($outside.G -ge 200 -and $outside.R -le 60 -and $outside.B -le 60)
            }
        } finally {
            $pictureSampler.Dispose()
            $picturePixel.Dispose()
        }
        Save-Screen 'buddy-picture.png'
        if (!$pictureRendered) { throw 'The imported Buddy PNG did not render at the saved position.' }
        Find-Setting 'show poni in screenshots recordings'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        if (!(Wait-PoniState { (Read-PoniProfile).settings.panel.show_in_screenshots -eq $false })) {
            Save-Screen 'buddy-capture-setting-failure.png'
            throw 'The Settings switch did not save screenshot visibility after the file picker closed.'
        }
        if (!(Wait-PoniState {
            $affinity = [uint32]0
            [CursorPosition]::GetWindowDisplayAffinity($buddyHandle, [ref]$affinity) -and ($affinity -band 1) -ne 0
        })) {
            Save-Screen 'buddy-capture-affinity-failure.png'
            throw 'The screenshot setting did not protect the Buddy window.'
        }
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        if (!(Wait-PoniState {
            $affinity = [uint32]0
            [CursorPosition]::GetWindowDisplayAffinity($buddyHandle, [ref]$affinity) -and $affinity -eq 0
        })) {
            throw 'The screenshot setting did not restore Buddy in captures.'
        }
        Find-Setting 'show the buddy'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        if (!(Wait-PoniState { ![CursorPosition]::IsWindowVisible($buddyHandle) })) {
            throw 'Turning off Buddy did not hide its window.'
        }
        @{ window_width = $buddyClient.Right; window_height = $buddyClient.Bottom; picture_size = $expectedBuddySize
            dpi = $buddyDpi; moved_and_saved = $true; hidden_from_settings = $true
            custom_picture_rendered = $true; screenshot_setting_followed = $true
            chat_opened_and_focused = $true; chat_closed_with_escape = $true } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'buddy-observation.json') -Encoding UTF8

        $afterPicker = [CursorPosition+Rect]::new()
        if ([CursorPosition]::GetClientRect($mainHandle, [ref]$afterPicker) -and $afterPicker.Bottom -gt 100) {
            Press-PoniShortcut
            if (!(Wait-PoniState {
                $client = [CursorPosition+Rect]::new()
                [CursorPosition]::GetClientRect($mainHandle, [ref]$client) -and $client.Bottom -le 100
            })) {
                throw 'Could not close the notch after the Buddy file picker.'
            }
        }
        $closedRect = [CursorPosition+Rect]::new()
        if (![CursorPosition]::GetWindowRect($mainHandle, [ref]$closedRect)) { throw 'Could not inspect the closed notch.' }
        Find-Setting 'closed notch width'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Seconds 2
        Find-Setting 'gap from the top edge'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Seconds 2
        Find-Setting 'position along the top'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Seconds 2
        $newRect = [CursorPosition+Rect]::new()
        $clientRect = [CursorPosition+Rect]::new()
        $clientOrigin = [CursorPosition+Point]::new()
        if (![CursorPosition]::GetWindowRect($mainHandle, [ref]$newRect) -or
            ![CursorPosition]::GetClientRect($mainHandle, [ref]$clientRect) -or
            ![CursorPosition]::ClientToScreen($mainHandle, [ref]$clientOrigin)) {
            throw 'Could not read the resized notch.'
        }
        Save-Screen 'settings-notch-geometry.png'
        $newWidth = $clientRect.Right - $clientRect.Left
        $movedDown = $newRect.Top - $closedRect.Top
        $clientRight = $clientOrigin.X + $newWidth
        if ($newWidth -ne 320 -or $movedDown -ne 120 -or $clientRight -ne $bounds.Right -or $newRect.Left -le $closedRect.Left) {
            throw "Notch geometry did not take effect. Width: $newWidth, moved down: $movedDown, visible right edge: $clientRight of $($bounds.Right)."
        }

        Find-Setting 'show poni in screenshots'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        $affinity = [uint32]0
        $protected = [CursorPosition]::GetWindowDisplayAffinity($mainHandle, [ref]$affinity) -and ($affinity -band 1) -ne 0
        $protectedAffinity = $affinity
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        $restored = [CursorPosition]::GetWindowDisplayAffinity($mainHandle, [ref]$affinity) -and $affinity -eq 0
        @{
            closed_width = $newWidth; moved_down = $movedDown; original_x = $closedRect.Left; new_x = $newRect.Left
            visible_right_edge = $clientRight
            protected_affinity = $protectedAffinity; restored_affinity = $affinity
        } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'notch-geometry.json') -Encoding UTF8
        if (!$protected -or !$restored) {
            throw "Windows did not apply and clear the display affinity. Protected: $protectedAffinity, restored: $affinity."
        }
        $geometryChecked = $true

        Find-Setting 'show poni the notch'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        if ([CursorPosition]::IsWindowVisible($mainHandle) -or ![CursorPosition]::IsWindowVisible($settingsHandle)) {
            throw 'Disabling the notch did not leave the Settings window accessible.'
        }
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        $shown = [CursorPosition]::IsWindowVisible($mainHandle)
        if (!$shown) { throw 'Re-enabling the notch did not restore its window.' }

        Find-Setting 'auto-hide top edge mouse hidden'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        $parked = [CursorPosition+Rect]::new()
        $parkedOrigin = [CursorPosition+Point]::new()
        if (![CursorPosition]::GetClientRect($mainHandle, [ref]$parked) -or
            ![CursorPosition]::ClientToScreen($mainHandle, [ref]$parkedOrigin) -or
            $parked.Bottom -ne 4 -or $parkedOrigin.Y -ne $bounds.Top) {
            throw 'Auto-hide did not leave a four-pixel handle at the top edge.'
        }
        [CursorPosition]::SetCursorPos(($parkedOrigin.X + [int]($parked.Right / 2)), ($bounds.Top + 2)) | Out-Null
        Start-Sleep -Seconds 2
        $revealed = [CursorPosition+Rect]::new()
        if (![CursorPosition]::GetClientRect($mainHandle, [ref]$revealed) -or $revealed.Bottom -lt 22) {
            throw 'The pointer at the top edge did not bring the notch down.'
        }
        [CursorPosition]::SetCursorPos(($bounds.Left + 15), ($bounds.Bottom - 25)) | Out-Null
        Start-Sleep -Seconds 2
        Find-Setting 'auto-hide top edge mouse hidden'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        @{ hidden_with_settings_available = $true; restored_from_settings = $shown
            handle_height = $parked.Bottom; height_after_hover = $revealed.Bottom } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'notch-visibility.json') -Encoding UTF8

        Find-Setting 'step aside for the mouse'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        $stepSize = [CursorPosition+Rect]::new()
        $stepOrigin = [CursorPosition+Point]::new()
        if (![CursorPosition]::GetClientRect($mainHandle, [ref]$stepSize) -or
            ![CursorPosition]::ClientToScreen($mainHandle, [ref]$stepOrigin)) {
            throw 'Could not inspect the notch before Step aside.'
        }
        $stepX = $stepOrigin.X + [int]($stepSize.Right / 2)
        [CursorPosition]::SetCursorPos($stepX, ($stepOrigin.Y + $stepSize.Bottom + 4)) | Out-Null
        Start-Sleep -Seconds 2
        $stepped = [CursorPosition+Rect]::new()
        if (![CursorPosition]::GetClientRect($mainHandle, [ref]$stepped) -or $stepped.Bottom -ne 4) {
            throw 'The notch did not Step aside when the pointer approached from below.'
        }
        [CursorPosition]::SetCursorPos(($bounds.Left + 15), ($bounds.Bottom - 25)) | Out-Null
        Start-Sleep -Seconds 2
        $stepReturned = [CursorPosition+Rect]::new()
        if (![CursorPosition]::GetClientRect($mainHandle, [ref]$stepReturned) -or $stepReturned.Bottom -ne $stepSize.Bottom) {
            throw 'The notch did not return after the pointer left.'
        }
        $stepDisabled = $false
        for ($attempt = 1; $attempt -le 2 -and !$stepDisabled; $attempt++) {
            Find-Setting 'step aside for the mouse'
            if ((Read-PoniProfile).settings.panel.step_aside -eq $true) {
                [System.Windows.Forms.SendKeys]::SendWait(' ')
            }
            $stepDisabled = Wait-PoniState { (Read-PoniProfile).settings.panel.step_aside -eq $false }
        }
        if (!$stepDisabled) {
            Save-Screen 'settings-step-aside-disable-failure.png'
            throw 'The Settings switch did not turn off Step aside before the shortcut test.'
        }
        @{ handle_height = $stepped.Bottom; returned_height = $stepReturned.Bottom } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'notch-step-aside.json') -Encoding UTF8

        Find-Setting 'snooze poni'
        Set-Clipboard -Value 'Alt+Shift+P'
        [System.Windows.Forms.SendKeys]::SendWait('^a')
        [System.Windows.Forms.SendKeys]::SendWait('^v')
        Start-Sleep -Milliseconds 250
        [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
        if (!(Wait-PoniState { (Read-PoniProfile).settings.shortcuts.snooze -eq 'Alt+Shift+P' })) {
            Save-Screen 'settings-snooze-save-failure.png'
            throw 'The Snooze shortcut entered in Settings did not register and save.'
        }
        Press-SnoozeFixtureShortcut
        if (!(Wait-PoniState { ![CursorPosition]::IsWindowVisible($mainHandle) })) {
            throw 'The newly configured Snooze shortcut did not hide the notch.'
        }
        Press-SnoozeFixtureShortcut
        if (!(Wait-PoniState { [CursorPosition]::IsWindowVisible($mainHandle) })) {
            throw 'Pressing the Snooze shortcut again did not wake Poni.'
        }
        @{ bound_from_settings = $true; snoozed = $true; restored = $true } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'snooze-shortcut.json') -Encoding UTF8

        $notepad = Start-Process notepad.exe -PassThru
        try {
            $ruleShell = New-Object -ComObject WScript.Shell
            if (!(Wait-PoniState { $notepad.Refresh(); $notepad.MainWindowHandle -ne [IntPtr]::Zero })) {
                throw 'A Notepad window did not open for the application-rule test.'
            }
            $notepadRect = [CursorPosition+Rect]::new()
            if (![CursorPosition]::GetWindowRect($notepad.MainWindowHandle, [ref]$notepadRect)) {
                throw 'Could not get the Notepad test window rectangle.'
            }
            function Focus-RuleApp {
                $null = $ruleShell.AppActivate($notepad.Id)
                if (!(Wait-PoniState { [CursorPosition]::GetForegroundWindow() -eq $notepad.MainWindowHandle })) {
                    throw 'Could not bring the Notepad test window to the foreground.'
                }
                [CursorPosition]::SetCursorPos(([int](($notepadRect.Left + $notepadRect.Right) / 2)), ($notepadRect.Top + 70)) | Out-Null
            }
            function Focus-RuleSettings {
                $null = $ruleShell.AppActivate('Poni Settings')
                if (!(Wait-PoniState { [CursorPosition]::GetForegroundWindow() -eq $settingsHandle })) {
                    throw 'Could not return to Poni Settings after checking Notepad.'
                }
            }
            function Read-NotchRuleGeometry {
                $size = [CursorPosition+Rect]::new()
                $origin = [CursorPosition+Point]::new()
                if ([CursorPosition]::GetClientRect($mainHandle, [ref]$size) -and
                    [CursorPosition]::ClientToScreen($mainHandle, [ref]$origin)) {
                    @{ top = $origin.Y - $bounds.Top; height = $size.Bottom }
                }
            }
            Focus-RuleApp
            Focus-RuleSettings
            Find-Setting 'different gap for these apps'
            [System.Windows.Forms.SendKeys]::SendWait('%{DOWN}')
            Start-Sleep -Milliseconds 500
            [System.Windows.Forms.SendKeys]::SendWait('n{ENTER}')
            if (!(Wait-PoniState { @((Read-PoniProfile).settings.panel.gap_apps).exe -contains 'notepad.exe' })) {
                Save-Screen 'settings-app-gap-failure.png'
                throw 'Could not add Notepad from the open-app list in Settings.'
            }
            Focus-RuleApp
            if (!(Wait-PoniState { (Read-NotchRuleGeometry).top -eq 0 })) {
                throw 'The application gap did not move the notch to the top edge for Notepad.'
            }
            $appGap = Read-NotchRuleGeometry
            Focus-RuleSettings
            Find-Setting 'auto-hide while these apps are in front'
            if (!(Wait-PoniState { (Read-NotchRuleGeometry).top -eq 120 })) {
                throw 'The global gap was not restored after leaving Notepad.'
            }
            [System.Windows.Forms.SendKeys]::SendWait('%{DOWN}')
            Start-Sleep -Milliseconds 500
            [System.Windows.Forms.SendKeys]::SendWait('n{ENTER}')
            if (!(Wait-PoniState { @((Read-PoniProfile).settings.panel.auto_hide_apps) -contains 'notepad.exe' })) {
                Save-Screen 'settings-app-hide-failure.png'
                throw 'Could not add Notepad to the Auto-hide app list.'
            }
            Focus-RuleApp
            if (!(Wait-PoniState { (Read-NotchRuleGeometry).height -eq 4 })) {
                throw 'The notch did not auto-hide for Notepad.'
            }
            $appHide = Read-NotchRuleGeometry
            Focus-RuleSettings
            Find-Setting 'different gap for these apps'
            if (!(Wait-PoniState { (Read-NotchRuleGeometry).height -eq 32 })) {
                throw 'The notch did not restore its closed height after leaving Notepad.'
            }
            @{ gap_in_notepad = $appGap.top; auto_hide_height_in_notepad = $appHide.height
                restored = $true; saved_from_settings = $true } |
                ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'notch-app-rules.json') -Encoding UTF8
        } finally {
            if (!$notepad.HasExited) { Stop-Process -Id $notepad.Id -Force -ErrorAction SilentlyContinue }
        }

        Find-Setting 'gap from the top edge'
        [System.Windows.Forms.SendKeys]::SendWait('{HOME}')
        Start-Sleep -Seconds 2

        Find-Setting 'launch at login'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        $runKey = 'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run'
        $startupCommand = [Microsoft.Win32.Registry]::GetValue($runKey, 'Poni Rebuild', $null)
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        $startupAfterDisable = [Microsoft.Win32.Registry]::GetValue($runKey, 'Poni Rebuild', $null)
        if ($startupCommand -ne ('"{0}"' -f $exe) -or $null -ne $startupAfterDisable) {
            throw 'Launch at login did not enable and disable the expected Windows startup entry.'
        }
        @{ registered = $true; removed = $true } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'startup-settings.json') -Encoding UTF8

        Find-Setting 'warmer colors at night'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        Find-Setting 'night warmth strength'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Milliseconds 750
        Save-Screen 'settings-notch-warmth.png'

        Find-Setting 'stop counting after idle'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Seconds 2
        Find-Setting 'excluded executable'
        [System.Windows.Forms.SendKeys]::SendWait('notepad.exe{ENTER}')
        Start-Sleep -Seconds 2
        Save-Screen 'settings-screentime.png'

        $dataPath = $dataPaths | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        if (!$dataPath) { throw 'Screen Time changes did not create the application profile.' }
        Find-Setting 'your name'
        [System.Windows.Forms.SendKeys]::SendWait('Ayu Fixture{ENTER}')
        Start-Sleep -Seconds 2
        $savedSettings = Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json
        if ($savedSettings.settings.user_name -ne 'Ayu Fixture') { throw 'Poni did not save the name from General.' }
        @{ user_name_saved = $true; greeting_recorded = [bool]$savedSettings.last_greeting } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'general-name.json') -Encoding UTF8
        Find-Setting 'clock size'
        Save-Screen 'settings-closed-clock.png'
        Find-Setting 'units weather'
        Save-Screen 'settings-weather.png'
        Find-Setting 'keep a mark while caps lock is on'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        if (!(Wait-PoniState { (Read-PoniProfile).settings.keyboard.caps_mark -eq $true })) {
            throw 'The Caps Lock indicator setting did not save.'
        }
        $capsKey = [System.Windows.Forms.Keys]::CapsLock
        $capsBefore = [System.Windows.Forms.Control]::IsKeyLocked($capsKey)
        function Set-CapsLockForObservation([bool]$enabled) {
            if ([System.Windows.Forms.Control]::IsKeyLocked($capsKey) -ne $enabled) {
                [CursorPosition]::keybd_event(0x14, 0, 0, [UIntPtr]::Zero)
                [CursorPosition]::keybd_event(0x14, 0, 2, [UIntPtr]::Zero)
            }
        }
        try {
            Set-CapsLockForObservation $false
            Start-Sleep -Seconds 2
            Find-Setting 'auto-hide top edge mouse hidden'
            [System.Windows.Forms.SendKeys]::SendWait(' ')
            if (!(Wait-PoniState { (Read-NotchRuleGeometry).height -eq 4 })) {
                throw 'Auto-hide did not park the notch before the keyboard HUD test.'
            }
            Set-CapsLockForObservation $true
            if (!(Wait-PoniState { [System.Windows.Forms.Control]::IsKeyLocked($capsKey) })) {
                throw 'Windows did not register Caps Lock for the indicator check.'
            }
            if (!(Wait-PoniState { (Read-NotchRuleGeometry).height -eq 32 })) {
                Save-Screen 'hud-caps-lock-reveal-failure.png'
                throw 'The keyboard HUD did not briefly reveal the closed notch.'
            }
            if (!(Wait-PoniState { (Read-NotchRuleGeometry).height -eq 4 })) {
                throw 'Auto-hide did not resume when the keyboard HUD finished.'
            }
            Set-CapsLockForObservation $false
            Start-Sleep -Seconds 2
            Find-Setting 'auto-hide top edge mouse hidden'
            [System.Windows.Forms.SendKeys]::SendWait(' ')
            if (!(Wait-PoniState { (Read-PoniProfile).settings.panel.auto_hide -eq $false })) {
                throw 'The Settings switch did not turn Auto-hide back off.'
            }
            Set-CapsLockForObservation $true
            Start-Sleep -Seconds 2
            Save-Screen 'hud-caps-lock.png'
            @{ briefly_revealed = $true; returned_to_auto_hide = $true; caps_mark_enabled = $true } |
                ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'hud-keyboard.json') -Encoding UTF8
        } finally {
            Set-CapsLockForObservation $capsBefore
        }
        if (!$savedSettings.settings.panel.warm_night -or $savedSettings.settings.panel.warmth -ne 100) {
            throw 'The night warmth controls did not save the enabled state and strength.'
        }
        $screenTime = $savedSettings.screen_time
        if ($screenTime.idle_seconds -ne 600 -or @($screenTime.excluded_apps) -notcontains 'notepad.exe') {
            throw 'Screen Time did not save the idle limit and excluded executable.'
        }
        $screenTimeChecked = $true

        Find-Setting 'keep deleted tasks in trash'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Seconds 2
        Save-Screen 'settings-todo.png'
        Find-Setting 'remind me at bedtime'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        Find-Setting 'chime even in do not disturb'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        Save-Screen 'settings-day-progress.png'

        Find-Setting 'focus sessions before a long break'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Seconds 2
        Find-Setting 'add remove countdown'
        [System.Windows.Forms.SendKeys]::SendWait('35{ENTER}')
        Start-Sleep -Seconds 2
        Find-Setting 'start a break after the timer'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        Find-Setting 'keep playing in breaks'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        Find-Setting 'completion sound'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        # Open the native select explicitly and commit the choice with Enter.
        Find-Setting 'sound while you focus'
        [System.Windows.Forms.SendKeys]::SendWait('%{DOWN}')
        Start-Sleep -Milliseconds 400
        [System.Windows.Forms.SendKeys]::SendWait('{HOME}{DOWN}{ENTER}')
        Start-Sleep -Seconds 2
        $profile = Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json
        if ($profile.pomodoro.settings.focus_sound -ne 'white') {
            # Chromium's native select also supports typing the first letter when it is focused.
            [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
            Find-Setting 'sound while you focus'
            [System.Windows.Forms.SendKeys]::SendWait('w')
            Start-Sleep -Milliseconds 600
            [System.Windows.Forms.SendKeys]::SendWait('{ENTER}{TAB}')
            Start-Sleep -Seconds 2
        }
        Save-Screen 'settings-pomodoro.png'

        $profile = Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json
        $observed = @{
            cycle_length = $profile.pomodoro.settings.cycle_length
            preset_saved = @($profile.settings.timer_presets) -contains 35
            timer_then_break = $profile.settings.timer_then_break
            focus_sound = $profile.pomodoro.settings.focus_sound
            focus_sound_breaks = $profile.pomodoro.settings.focus_sound_breaks
            completion_sound_off = ($profile.pomodoro.settings.completion_sound -eq $false)
        }
        $observed | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'pomodoro-settings.json') -Encoding UTF8
        if ($observed.cycle_length -ne 8 -or !$observed.preset_saved -or !$observed.timer_then_break -or
            $observed.focus_sound -ne 'white' -or !$observed.focus_sound_breaks -or !$observed.completion_sound_off) {
            throw ('Unexpected Pomodoro settings after native input: ' + ($observed | ConvertTo-Json -Compress))
        }
        if ($profile.settings.todo.trash_days -ne 30) { throw 'Todo Trash retention did not save from Settings.' }
        if (!$profile.settings.bedtime_reminder -or !$profile.settings.bedtime_chime_dnd) {
            throw 'Bedtime reminder and chime settings did not save.'
        }
        $pomodoroChecked = $true

        Find-Setting 'water goal'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Seconds 2
        Find-Setting 'movement breaks daily target'
        [System.Windows.Forms.SendKeys]::SendWait('{HOME}')
        Start-Sleep -Seconds 2
        Find-Setting 'mindful minutes goal'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Seconds 2
        Find-Setting 'eye break length'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Seconds 2
        Find-Setting 'remind me to drink water'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        Find-Setting 'eye break every'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Seconds 2
        Save-Screen 'settings-health.png'
        $health = (Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json).settings.health
        $health | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'health-settings.json') -Encoding UTF8
        if ($health.water_goal -ne 16 -or $health.break_goal -ne 1 -or
            $health.mindful_goal -ne 30 -or $health.eye_duration -ne 60 -or
            !$health.water_reminders -or $health.eye_interval -ne 60) {
            throw ('Unexpected Health settings after native input: ' + ($health | ConvertTo-Json -Compress))
        }
        Find-Setting 'low battery warning at'
        [System.Windows.Forms.SendKeys]::SendWait('{END}')
        Start-Sleep -Seconds 2
        Find-Setting 'battery level persentase'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        Save-Screen 'settings-battery.png'
        $battery = (Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json).settings.battery
        $battery | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'battery-settings.json') -Encoding UTF8
        if ($battery.low_threshold -ne 50 -or $battery.show_percentage -ne $false) {
            throw ('Unexpected Battery settings after native input: ' + ($battery | ConvertTo-Json -Compress))
        }
        Find-Setting 'rotate between activities'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        Save-Screen 'settings-live-activities.png'
        $live = (Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json).settings.live
        $live | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'live-activity-settings.json') -Encoding UTF8
        if ($live.rotate -ne $false -or !$live.enabled -or !$live.timers) {
            throw ('Unexpected Live Activities settings after native input: ' + ($live | ConvertTo-Json -Compress))
        }
        Find-Setting 'remove from shelf after dragging out'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        Find-Setting 'remember what you copy'
        [System.Windows.Forms.SendKeys]::SendWait(' ')
        Start-Sleep -Seconds 2
        $shelf = (Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json).settings.shelf
        if (!$shelf.enabled -or !$shelf.remove_after_drag -or !$shelf.clipboard_enabled) {
            throw ('Unexpected Shelf settings after native input: ' + ($shelf | ConvertTo-Json -Compress))
        }
    }
    [CursorPosition]::PostMessage($settingsHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
    Start-Sleep -Seconds 2
    if ($process.HasExited -or [CursorPosition]::FindWindowByTitle('Poni Settings') -ne [IntPtr]::Zero) {
        throw 'Closing Settings did not leave the notch running independently.'
    }
    $observedPid = $process.Id
    $todoChecked = $false
    if ($bounds.Width -eq 1024 -and $bounds.Height -eq 768) {
        # Reopen the fixture profile with an eligible overdue task, a due task that
        # overrides auto-completion, and an expired Trash entry.
        Stop-Process -Id $process.Id -Force
        if (!$process.WaitForExit(5000)) { throw 'Could not close the application before the Todo restart.' }
        $seed = Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json -AsHashtable
        $seed.settings.panel.top_gap = 0
        $seed.settings.panel.position = 50
        $seed.settings.panel.width = 200
        $seed.settings.default_module = 'health'
        $seed.settings.health.eye_duration = 20
        $seed.settings.todo.late_minutes = 3
        $seed.settings.todo.snooze_minutes = 15
        $localNow = [DateTimeOffset]::Now
        $bedAt = $localNow.AddMinutes(1).AddSeconds(-$localNow.Second).AddMilliseconds(-$localNow.Millisecond)
        if (($bedAt - $localNow).TotalSeconds -lt 45) { $bedAt = $bedAt.AddMinutes(1) }
        $seed.bed_minute = $bedAt.Hour * 60 + $bedAt.Minute
        $seed.bedtime_notified_at_ms = $null
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $seed.timer = @{
            total_ms = 60000; remaining_ms = 60000; ends_at_ms = $now + 18000
            last_started_minutes = 1
        }
        $snoozeId = [Guid]::NewGuid().ToString()
        $lateId = [Guid]::NewGuid().ToString()
        $seed.tasks = @(
            @{ id = $snoozeId; text = 'Snooze this task'; done = $false; due_at_ms = $now - 60000; late_minutes = 0 }
            @{ id = $lateId; text = 'Late task'; done = $false; due_at_ms = $now - 600000 }
        )
        $seed.trashed_tasks = @(
            @{ deleted_at_ms = $now - 3456000000; task = @{ id = [Guid]::NewGuid().ToString(); text = 'Expired'; done = $false } }
        )
        $seed | ConvertTo-Json -Depth 80 | Set-Content -LiteralPath $dataPath -Encoding utf8
        [CursorPosition]::SetCursorPos(10, 740) | Out-Null
        $process = Start-Process -FilePath $exe -PassThru
        Start-Sleep -Seconds 15
        $process.Refresh()
        $todoWindow = $process.MainWindowHandle
        $todoClient = [CursorPosition+Rect]::new()
        $todoOrigin = [CursorPosition+Point]::new()
        if (![CursorPosition]::GetClientRect($todoWindow, [ref]$todoClient) -or
            ![CursorPosition]::ClientToScreen($todoWindow, [ref]$todoOrigin) -or $todoClient.Bottom -lt 76) {
            throw 'Todo reminder did not expand the closed notch.'
        }
        Save-Screen 'todo-due.png'
        Click-Point ($todoOrigin.X + $todoClient.Right - 30) ($todoOrigin.Y + 54)
        Start-Sleep -Seconds 3
        Save-Screen 'todo-snoozed.png'
        $updated = Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json
        $lateTask = $updated.tasks | Where-Object id -eq $lateId
        $snoozed = $updated.tasks | Where-Object id -eq $snoozeId
        $remaining = [int64]$snoozed.due_at_ms - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $todoResult = @{
            auto_completed = [bool]($lateTask.done -and $lateTask.auto_done)
            override_preserved = [bool](!$snoozed.done -and $snoozed.late_minutes -eq 0)
            snoozed_for_fifteen_minutes = [bool]($remaining -gt 885000 -and $remaining -le 900000)
            expired_trash_removed = @($updated.trashed_tasks).Count -eq 0
            retention_days_saved = $updated.settings.todo.trash_days
        }
        $todoResult | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'todo-observation.json') -Encoding UTF8
        if (!$todoResult.auto_completed -or !$todoResult.override_preserved -or
            !$todoResult.snoozed_for_fifteen_minutes -or !$todoResult.expired_trash_removed) {
            throw ('Unexpected Todo state after restart: ' + ($todoResult | ConvertTo-Json -Compress))
        }
        $todoChecked = $true

        $timerUntil = [DateTimeOffset]::UtcNow.AddSeconds(24)
        do {
            $updated = Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json
            $timerVisible = $updated.timer.notice_until_ms -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -and
                [CursorPosition]::GetClientRect($todoWindow, [ref]$todoClient) -and $todoClient.Bottom -ge 76
            if ($timerVisible) { break }
            Start-Sleep -Milliseconds 500
        } while ([DateTimeOffset]::UtcNow -lt $timerUntil)
        if (!$timerVisible) { throw 'The completed Timer did not show its notch actions.' }
        Start-Sleep -Milliseconds 750
        Save-Screen 'timer-completed.png'
        $todoOrigin = [CursorPosition+Point]::new()
        if (![CursorPosition]::ClientToScreen($todoWindow, [ref]$todoOrigin)) { throw 'Could not locate the Timer actions.' }
        Click-Point ($todoOrigin.X + $todoClient.Right - 77) ($todoOrigin.Y + 54)
        Start-Sleep -Seconds 2
        $updated = Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json
        $remaining = [int64]$updated.timer.ends_at_ms - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        Save-Screen 'timer-after-extension.png'
        $timerResult = @{
            remaining_ms = $remaining
            last_started_minutes = $updated.timer.last_started_minutes
            notice_cleared = $null -eq $updated.timer.notice_until_ms
        }
        if ($remaining -lt 290000 -or $remaining -gt 300000 -or $updated.timer.last_started_minutes -ne 1 -or
            $null -ne $updated.timer.notice_until_ms) {
            throw ('Unexpected Timer state after extension: ' + ($timerResult | ConvertTo-Json -Compress))
        }
        @{ extended_five_minutes = $true; last_preset_preserved = $true } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'timer-observation.json') -Encoding UTF8

        $bedCheckUntil = [DateTimeOffset]::UtcNow.AddSeconds(115)
        $bedtimeChecked = $false
        do {
            $updated = Get-Content -Raw -LiteralPath $dataPath | ConvertFrom-Json
            if ($updated.bedtime_notified_at_ms -ge $bedAt.ToUnixTimeMilliseconds() -and
                [CursorPosition]::GetClientRect($todoWindow, [ref]$todoClient) -and $todoClient.Bottom -ge 76) {
                $bedtimeChecked = $true
                break
            }
            Start-Sleep -Seconds 1
        } while ([DateTimeOffset]::UtcNow -lt $bedCheckUntil)
        if (!$bedtimeChecked) { throw 'The scheduled bedtime reminder did not appear on the notch.' }
        Save-Screen 'bedtime-reminder.png'
        $bedOrigin = [CursorPosition+Point]::new()
        if (![CursorPosition]::ClientToScreen($todoWindow, [ref]$bedOrigin)) { throw 'Could not locate the bedtime reminder.' }
        Click-Point ($bedOrigin.X + $todoClient.Right - 90) ($bedOrigin.Y + 54)
        Start-Sleep -Seconds 2
        if (![CursorPosition]::GetClientRect($todoWindow, [ref]$todoClient) -or $todoClient.Bottom -ge 76) {
            throw 'The bedtime reminder did not close after acknowledgement.'
        }
        @{ reminder_appeared = $true; acknowledged = $true } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'bedtime-observation.json') -Encoding UTF8

        [CursorPosition]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
        [CursorPosition]::keybd_event(0x4E, 0, 0, [UIntPtr]::Zero)
        [CursorPosition]::keybd_event(0x4E, 0, 2, [UIntPtr]::Zero)
        [CursorPosition]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
        Start-Sleep -Seconds 3
        $todoOrigin = [CursorPosition+Point]::new()
        if (![CursorPosition]::GetClientRect($todoWindow, [ref]$todoClient) -or
            ![CursorPosition]::ClientToScreen($todoWindow, [ref]$todoOrigin) -or $todoClient.Bottom -lt 220) {
            throw 'The Health panel did not open for the manual eye break.'
        }
        Save-Screen 'health-panel.png'
        Click-Point ($todoOrigin.X + 330) ($todoOrigin.Y + 104)
        $eyeDeadline = [DateTimeOffset]::UtcNow.AddSeconds(8)
        do {
            $eyeWindow = [CursorPosition]::FindWindowByTitle('Poni Eye Break')
            if ($eyeWindow -ne [IntPtr]::Zero) { break }
            Start-Sleep -Milliseconds 300
        } while ([DateTimeOffset]::UtcNow -lt $eyeDeadline)
        $eyeRect = [CursorPosition+Rect]::new()
        $eyeOrigin = [CursorPosition+Point]::new()
        if ($eyeWindow -eq [IntPtr]::Zero -or
            ![CursorPosition]::GetClientRect($eyeWindow, [ref]$eyeRect) -or
            ![CursorPosition]::ClientToScreen($eyeWindow, [ref]$eyeOrigin) -or
            $eyeOrigin.X -ne $bounds.Left -or $eyeOrigin.Y -ne $bounds.Top -or
            $eyeRect.Right -ne $bounds.Width -or $eyeRect.Bottom -ne $bounds.Height) {
            throw 'The manual eye break did not cover the runner display.'
        }
        Start-Sleep -Seconds 2
        Save-Screen 'eye-break-overlay.png'
        [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
        Start-Sleep -Seconds 2
        if ([CursorPosition]::FindWindowByTitle('Poni Eye Break') -ne [IntPtr]::Zero) {
            throw 'Escape did not dismiss the eye break.'
        }
        @{ covered_display = $true; aligned_to_screen_edges = $true; dismissed_with_escape = $true } |
            ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'eye-break-observation.json') -Encoding UTF8
        & (Join-Path $PSScriptRoot 'shelf-native.ps1') -Notch $todoWindow -DataPath $dataPath -OutputDir $outputDir
    }
    @{ process_id = $observedPid; main_window_handle = $mainHandle.ToInt64(); screenshot = 'desktop.png'; width_after_shortcut = $windowWidth; module_height = $moduleHeight; settings_width = $settingsWidth; settings_window_handle = $settingsHandle.ToInt64(); settings_closed_independently = $true; geometry_checked = $geometryChecked; screen_time_saved = $screenTimeChecked; pomodoro_saved = $pomodoroChecked; todo_checked = $todoChecked; weather_attempted = ($bounds.Width -eq 1024 -and $bounds.Height -eq 768) } |
        ConvertTo-Json | Set-Content -LiteralPath (Join-Path $outputDir 'observation.json') -Encoding UTF8
} finally {
    if ($process -and !$process.HasExited) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
}
