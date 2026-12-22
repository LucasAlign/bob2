# Runs the real companion/BobCompanion.ps1 against a pretend Outlook, so its Outlook code can be tested
# without Windows. Usage: pwsh fake-outlook.ps1 -Server <url> -Code <pairing code> -Folder <dir> [-Answer No]
param([string]$Server, [string]$Code, [string]$Folder, [string]$Answer = 'Yes', [string]$Fail = '', [string]$Mode = '')
$ErrorActionPreference = 'Stop'

class FakeMail {
    [int]$Class = 43; [string]$EntryID; [string]$Subject; [string]$SenderName; [string]$SenderEmailAddress; [string]$SenderEmailType = 'SMTP'
    [string]$To = 'Gary'; [string]$Body; [DateTime]$ReceivedTime; [bool]$UnRead; [int]$FlagStatus; $Parent; $PropertyAccessor; $GetInspector
    [void] Display([bool]$modal) { Set-Content -LiteralPath $env:FAKE_OPENED -Value $this.Subject }
}
class FakeAccessor { [string] GetProperty([string]$name) { return 'dana@sbra.example' } }
class FakeItems : Collections.Generic.List[object] {
    [object] Restrict([string]$filter) {
        Add-Content -LiteralPath $env:FAKE_FILTERS -Value $filter
        $kept = [FakeItems]::new()
        foreach ($mail in $this) {
            $words = @([regex]::Matches($filter, "(?:LIKE '%|ci_phrasematch ')([^%']+)") | ForEach-Object { $_.Groups[1].Value })
            $text = $mail.Subject + ' ' + $mail.SenderName + ' ' + $mail.SenderEmailAddress + ' ' + $mail.Body
            if ($filter.Contains('httpmail:read" = 0') -and !$mail.UnRead -and $mail.FlagStatus -ne 2) { continue }
            if ($words.Count -and !@($words | Where-Object { $text.IndexOf($_, [StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count) { continue }
            $kept.Add($mail)
        }
        return $kept
    }
    [void] Sort([string]$by, [bool]$descending) {
        $sorted = @($this | Sort-Object ReceivedTime -Descending)
        $this.Clear()
        foreach ($mail in $sorted) { $this.Add($mail) }
    }
}
class FakeFolder { [string]$EntryID; [string]$StoreID; [int]$DefaultItemType = 0; $Folders = @(); $Items = [FakeItems]::new() }
class FakeStore {
    [string]$StoreID; [bool]$IsInstantSearchEnabled = $true; $Defaults = @{}; $Root
    [object] GetDefaultFolder([int]$kind) { if (!$this.Defaults[$kind]) { throw 'No such folder' }; return $this.Defaults[$kind] }
    [object] GetRootFolder() { return $this.Root }
}
class FakeSession {
    $Accounts = @(); $All = @()
    [void] Logon($a, $b, $c, $d) { }
    [object] GetItemFromID([string]$id, [string]$store) { return $this.All | Where-Object { $_.EntryID -eq $id } | Select-Object -First 1 }
}
class FakeApp { $Session; [object] GetNamespace([string]$name) { return $this.Session } }

$fake = [FakeSession]::new()
function New-Store([string]$Id, [object[]]$Mail) {
    $store = [FakeStore]@{ StoreID = $Id }
    $folders = @{}
    foreach ($row in @(@('Inbox', 6), @('Sent', 5), @('Deleted', 3), @('Junk', 23), @('Projects', 0), @('Calendar', 0))) {
        $made = [FakeFolder]@{ EntryID = "$Id-$($row[0])"; StoreID = $Id; DefaultItemType = [int]($row[0] -eq 'Calendar') }
        $folders[$row[0]] = $made
        if ($row[1]) { $store.Defaults[$row[1]] = $made }
    }
    $folders.Inbox.Folders = @($folders.Projects)
    $store.Root = [FakeFolder]@{ Folders = @($folders.Inbox, $folders.Sent, $folders.Deleted, $folders.Junk, $folders.Calendar) }
    foreach ($row in $Mail) {
        $where = $row.Folder; $row.Remove('Folder')
        $item = [FakeMail]$row
        $item.Parent = $folders[$where]
        $item.PropertyAccessor = [FakeAccessor]::new()
        $folders[$where].Items.Add($item)
        $script:fake.All += $item
    }
    return $store
}
$now = Get-Date
$own = New-Store 'store-gary' @(
    @{ Folder = 'Inbox'; EntryID = 'A' * 40; Subject = 'Roof estimate'; SenderName = 'Dana'; SenderEmailAddress = '/o=Exchange/cn=dana'; SenderEmailType = 'EX'; Body = "The roof will cost `$4,000.`r`nCaf$([char]0xE9) at noon?"; ReceivedTime = $now.AddDays(-2); UnRead = $true },
    @{ Folder = 'Projects'; EntryID = 'B' * 40; Subject = 'Old notes'; SenderName = 'Lee'; SenderEmailAddress = 'lee@x.example'; Body = 'We talked about the roof.'; ReceivedTime = $now.AddDays(-90) },
    @{ Folder = 'Junk'; EntryID = 'C' * 40; Subject = 'Free roof prize'; SenderName = 'Scam'; SenderEmailAddress = 's@s.example'; Body = 'roof'; ReceivedTime = $now },
    @{ Folder = 'Inbox'; EntryID = 'D' * 40; Subject = 'Lunch'; SenderName = 'Lee'; SenderEmailAddress = 'lee@x.example'; Body = 'Sandwiches'; ReceivedTime = $now.AddDays(-1) },
    @{ Folder = 'Inbox'; EntryID = 'F' * 40; Class = 53; Subject = 'Roof meeting invite'; ReceivedTime = $now })
# Someone else's mailbox that is open in Outlook but isn't one of this person's accounts.
$null = New-Store 'store-boss' @(@{ Folder = 'Inbox'; EntryID = 'E' * 40; Subject = 'Secret roof'; SenderName = 'Boss'; SenderEmailAddress = 'b@b.example'; Body = 'roof'; ReceivedTime = $now })
$fake.Accounts = @([pscustomobject]@{ SmtpAddress = 'gary@sbra.example'; DeliveryStore = $own })

# Everything from the real helper, with only the two Windows-only functions swapped out.
$source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../companion/BobCompanion.ps1') -Raw
$swaps = "function New-OutlookApp { if ('$Fail') { `$script:calls++; if ('$Fail' -ne '80010001' -or `$script:calls -lt 3) { throw [Runtime.InteropServices.COMException]::new('Pretend failure', [Convert]::ToInt32('$Fail', 16)) } }; return [FakeApp]@{ Session = `$fake } }`n" +
    "function Confirm-Outlook([string]`$Message) { Set-Content -LiteralPath `$env:FAKE_QUESTION -Value `$Message; return '$Answer' -eq 'Yes' }`n"
# A folder stands in for the C: drive, and another for the Recycle Bin.
if ($env:FAKE_DRIVE) {
    $swaps += "function Get-FixedDrives { return @(`$env:FAKE_DRIVE) }`n" +
        "function Send-ToRecycleBin(`$File) { if (`$env:FAKE_NOBIN -and (Test-Path -LiteralPath `$env:FAKE_NOBIN)) { throw 'files-bin' }; [IO.File]::Move(`$File.FullName, (Join-Path `$env:FAKE_BIN `$File.Name)) }`n" +
        "function Invoke-Item { param(`$LiteralPath) Set-Content -LiteralPath `$env:FAKE_OPENED -Value `$LiteralPath }`n"
}
$source = $source.Replace('# Remember the connection (encrypted', $swaps + '# Remember the connection (encrypted')
if (!$Mode) { . ([scriptblock]::Create($source)) -Server $Server -Code $Code -Folder $Folder; return }

# Setup and background runs, with the parts only Windows has (shortcut, icon, message box, process list) written to a file instead.
$swaps = "function Install-Startup { Add-Content -LiteralPath `$env:FAKE_STEPS -Value 'install'; return 'bob.lnk' }`n" +
    "function Get-StartupShortcut { return 'bob.lnk' }`nfunction Stop-EarlierHelpers { }`n"
foreach ($name in 'Start-BackgroundCopy', 'Remove-Startup', 'Start-TrayIcon', 'Show-Notice') { $swaps += "function $name { Add-Content -LiteralPath `$env:FAKE_STEPS -Value '$name' }`n" }
$source = $source.Replace("if (`$Background) {`n    `$tray.shortcut", $swaps + "if (`$Background) {`n    `$tray.shortcut")
$switch = @{ $Mode = $true }
. ([scriptblock]::Create($source)) -Server $Server -Code $Code -Folder $Folder @switch
