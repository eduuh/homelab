<#
.SYNOPSIS
  Drive an Android phone over adb. Windows PowerShell 5.1, needs only adb:
    winget install --id Google.PlatformTools -e

.EXAMPLE
  scripts\phone.ps1 status                 # device, battery, lock state
  scripts\phone.ps1 health                 # can alerts reach it? exit 1 if not
  scripts\phone.ps1 notifications ntfy     # titles; -Full adds the text
  scripts\phone.ps1 screenshot             # saved to TEMP, prints the path
  scripts\phone.ps1 ui                     # what is on screen, with positions
  scripts\phone.ps1 tap "Send test notification"
  scripts\phone.ps1 tap 720,1500
  scripts\phone.ps1 type "hello"
  scripts\phone.ps1 key HOME
  scripts\phone.ps1 swipe up
  scripts\phone.ps1 open io.heckel.ntfy    # package, or a URL / deep link
  scripts\phone.ps1 stayawake on           # turn off again when finished

.NOTES
  This repo is public: never write a serial number, screenshot or topic here.
  It cannot unlock the phone, and refuses to type into password fields.
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('status', 'health', 'notifications', 'screenshot', 'ui', 'tap', 'type', 'key', 'swipe', 'open', 'stayawake')]
    [string]$Command = 'status',
    [Parameter(Position = 1)][string]$Value,
    [string]$Serial,
    [switch]$Full
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

# winget changes PATH only for shells started after the install.
if (-not (Get-Command adb -ErrorAction SilentlyContinue)) {
    $env:Path += ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
if (-not (Get-Command adb -ErrorAction SilentlyContinue)) { throw 'adb not found: winget install --id Google.PlatformTools -e' }

function Select-Phone {
    $rows = @(adb devices | Select-Object -Skip 1 | Where-Object { $_ -match "\t" })
    if ($Serial) { $rows = @($rows | Where-Object { $_.StartsWith("$Serial`t") }) }
    if ($rows.Count -eq 0) { throw 'No phone found. Check the cable and that USB debugging is on.' }
    if ($rows.Count -gt 1) { throw 'More than one device is connected: pass -Serial.' }
    $id, $state = $rows[0] -split "\t"
    if ($state -ne 'device') { throw "Phone is '$state'. Unlock it and accept the USB debugging prompt." }
    $env:ANDROID_SERIAL = $id
}

# Double quotes do not survive PowerShell 5.1 -> adb, so none are used below.
function Invoke-Phone([string]$Line) { adb shell $Line }

# The ntfy.sh topic name is a secret: whoever knows it can read the alerts.
function Hide-Secret([string]$Text) { $Text -replace '(ntfy\.sh/)[^\s)]+', '$1<hidden>' }

function Test-Locked { ((Invoke-Phone 'dumpsys window | grep isKeyguardShowing') -join '') -match '=true' }
function Assert-Usable {
    if (((Invoke-Phone 'dumpsys power | grep mWakefulness=') -join '') -notmatch 'Awake') { throw 'Screen is off. Unlock the phone first.' }
    if (Test-Locked) { throw 'Phone is locked. Unlock it first.' }
}

function Get-Ui {
    Invoke-Phone 'uiautomator dump /data/local/tmp/ui.xml >/dev/null 2>&1' | Out-Null
    $raw = (adb exec-out cat /data/local/tmp/ui.xml) -join ''
    Invoke-Phone 'rm -f /data/local/tmp/ui.xml' | Out-Null
    if ($raw -notmatch '<hierarchy') { throw 'Could not read the screen (it may be animating or protected).' }
    foreach ($n in ([xml]$raw).SelectNodes('//node')) {
        $b = @([regex]::Matches($n.bounds, '-?\d+') | ForEach-Object { [int]$_.Value })
        $label = if ($n.password -eq 'true') { '<password field>' } elseif ($n.text) { $n.text } else { $n.'content-desc' }
        [pscustomobject]@{
            Label = $label; X = [int](($b[0] + $b[2]) / 2); Y = [int](($b[1] + $b[3]) / 2)
            Enabled = $n.enabled -eq 'true'; Focused = $n.focused -eq 'true'; Password = $n.password -eq 'true'
            Checked = if ($n.checkable -eq 'true') { $n.checked -eq 'true' } else { $null }
        }
    }
}

function Get-PhoneNotification {
    $pkg = $null; $title = ''; $text = ''
    foreach ($l in (Invoke-Phone 'dumpsys notification --noredact') + 'NotificationRecord(end') {
        if ($l -match 'NotificationRecord\(') {
            if ($pkg -and ($title -or $text)) { [pscustomobject]@{ App = $pkg; Title = $title; Text = $text } }
            $pkg = if ($l -match 'pkg=(\S+)') { $Matches[1] } else { $null }; $title = ''; $text = ''
        }
        elseif ($l -match 'android\.title=\w+ \((.*)\)\s*$') { $title = Hide-Secret $Matches[1] }
        elseif ($l -match 'android\.text=\w+ \((.*)\)\s*$') { $text = Hide-Secret $Matches[1] }
    }
}

function Get-Health {
    foreach ($a in @(@('Home Assistant', 'io.homeassistant.companion.android'), @('ntfy', 'io.heckel.ntfy'))) {
        $dump = (Invoke-Phone "dumpsys package $($a[1])") -join "`n"
        $white = (Invoke-Phone 'dumpsys deviceidle whitelist') -join "`n"
        $installed = $dump -match 'versionName='
        [pscustomobject]@{ Check = "$($a[0]): installed"; OK = $installed }
        if (-not $installed) { continue }
        [pscustomobject]@{ Check = "$($a[0]): notifications allowed"; OK = $dump -match 'POST_NOTIFICATIONS: granted=true' }
        [pscustomobject]@{ Check = "$($a[0]): exempt from battery limits"; OK = $white -match [regex]::Escape(",$($a[1]),") }
        [pscustomobject]@{ Check = "$($a[0]): running"; OK = [bool]((Invoke-Phone "pidof $($a[1])") -join '') }
    }
}

Select-Phone
switch ($Command) {
    'status' {
        $battery = (Invoke-Phone 'dumpsys battery') -join "`n"
        [pscustomobject]@{
            Model     = (Invoke-Phone 'getprop ro.product.model') -join ''
            Android   = (Invoke-Phone 'getprop ro.build.version.release') -join ''
            Battery   = [regex]::Match($battery, '(?m)^\s*level: (\d+)').Groups[1].Value + '%'
            Locked    = Test-Locked
            StayAwake = ((Invoke-Phone 'settings get global stay_on_while_plugged_in') -join '') -notin '0', 'null'
        } | Format-List
    }
    'health' {
        $r = @(Get-Health)
        $r | Format-Table -AutoSize
        if ($r | Where-Object { -not $_.OK }) { exit 1 }
    }
    'notifications' {
        $n = Get-PhoneNotification | Where-Object { -not $Value -or $_.App -like "*$Value*" }
        if ($Full) { $n | Format-List } else { $n | Select-Object App, Title | Format-Table -AutoSize }
    }
    'screenshot' {
        Assert-Usable
        $path = Join-Path $env:TEMP ('phone-{0:yyyyMMdd-HHmmss}.png' -f (Get-Date))
        # cmd, because PowerShell 5.1 corrupts binary output when redirecting.
        cmd /c "adb exec-out screencap -p > `"$path`""
        $path
    }
    'ui' {
        Assert-Usable
        Get-Ui | Where-Object { $_.Label -or $null -ne $_.Checked } |
            Select-Object X, Y, Enabled, Checked, @{ n = 'Label'; e = { Hide-Secret $_.Label } } | Format-Table -AutoSize -Wrap
    }
    'tap' {
        Assert-Usable
        if ($Value -match '^(\d+),(\d+)$') { Invoke-Phone "input tap $($Matches[1]) $($Matches[2])"; break }
        if (-not $Value) { throw 'tap needs a label or x,y' }
        $all = @(Get-Ui)
        $hit = @($all | Where-Object { $_.Label -eq $Value })
        if (-not $hit) { $hit = @($all | Where-Object { $_.Label -and $_.Label.IndexOf($Value, [StringComparison]::OrdinalIgnoreCase) -ge 0 }) }
        if ($hit.Count -eq 0) { throw "Nothing on screen matches '$Value'." }
        # A row and its own label often repeat the same text: that is one target.
        if (@($hit | Where-Object { [Math]::Abs($_.Y - $hit[0].Y) -gt 60 }).Count) { throw "'$Value' matches several places: use tap x,y from 'ui'." }
        if (-not $hit[0].Enabled) { throw "'$Value' is disabled." }
        Invoke-Phone "input tap $($hit[0].X) $($hit[0].Y)"
    }
    'type' {
        Assert-Usable
        if ($Value -notmatch '^[\x20-\x7E]+$' -or $Value.Contains('"')) { throw 'type takes plain ASCII without double quotes.' }
        $field = @(Get-Ui | Where-Object Focused)
        if ($field | Where-Object Password) { throw 'Refusing to type into a password field: enter it on the phone.' }
        Invoke-Phone ("input text '" + $Value.Replace("'", "'\''").Replace(' ', '%s') + "'")
    }
    'key' {
        if ($Value -notmatch '^[A-Za-z0-9_]+$') { throw 'key needs a name such as HOME, BACK, ENTER.' }
        Invoke-Phone ('input keyevent KEYCODE_' + ($Value.ToUpper() -replace '^KEYCODE_', ''))
    }
    'swipe' {
        Assert-Usable
        $size = [regex]::Match(((Invoke-Phone 'wm size') -join ' '), '(\d+)x(\d+)\s*$')
        $w = [int]$size.Groups[1].Value; $h = [int]$size.Groups[2].Value
        $m = [int]($w / 2); $c = [int]($h / 2)
        $path = switch ($Value) {
            'up' { "$m $([int]($h * .75)) $m $([int]($h * .35))" }
            'down' { "$m $([int]($h * .35)) $m $([int]($h * .75))" }
            'left' { "$([int]($w * .8)) $c $([int]($w * .2)) $c" }
            'right' { "$([int]($w * .2)) $c $([int]($w * .8)) $c" }
            default { throw 'swipe takes up, down, left or right.' }
        }
        Invoke-Phone "input swipe $path 300"
    }
    'open' {
        Assert-Usable
        if ($Value -match '^[A-Za-z][\w+.-]*://[^\s''"]+$') { $out = Invoke-Phone "am start -W -a android.intent.action.VIEW -d '$Value'" }
        elseif ($Value -match '^[\w.]+$') {
            $act = @(Invoke-Phone "cmd package resolve-activity --brief -c android.intent.category.LAUNCHER $Value")[-1]
            if ($act -notmatch '/') { throw "'$Value' is not installed or has no launcher screen." }
            $out = Invoke-Phone "am start -W -n '$act'"
        }
        else { throw 'open needs a package name or a URL.' }
        if (($out -join ' ') -notmatch 'Status: ok') { throw "Could not open '$Value'." }
    }
    'stayawake' {
        if ($Value -notin 'on', 'off') { throw 'stayawake takes on or off.' }
        Invoke-Phone ('settings put global stay_on_while_plugged_in ' + $(if ($Value -eq 'on') { 15 } else { 0 }))
        "stay awake while plugged in: $Value"
    }
}
