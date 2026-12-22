# Runs the real companion/BobCompanion.ps1 against a pretend Outlook, so its Outlook code can be tested
# without Windows. Usage: pwsh fake-outlook.ps1 -Server <url> -Code <pairing code> -Folder <dir> [-Answer No]
param([string]$Server, [string]$Code, [string]$Folder, [string]$Answer = 'Yes', [string]$Fail = '', [string]$Mode = '')
$ErrorActionPreference = 'Stop'

class FakeMail {
    [int]$Class = 43; [string]$EntryID; [string]$Subject; [string]$SenderName; [string]$SenderEmailAddress; [string]$SenderEmailType = 'SMTP'
    [string]$To = 'Gary'; [string]$Body; [DateTime]$ReceivedTime; [bool]$UnRead; [int]$FlagStatus; $Parent; $PropertyAccessor; $GetInspector
    [string]$CC; [string]$BCC; [int]$BodyFormat; $Session; $Folder; $Recipients = [FakeRecipients]::new()
    [string]$Location; [DateTime]$Start; [DateTime]$End; [bool]$AllDayEvent; [bool]$IsRecurring; [int]$MeetingStatus; [int]$BusyStatus = 2; [string]$Organizer; [int]$ResponseStatus; [DateTime]$LastModificationTime = [DateTime]'2026-01-01'
    [void] Note([string]$what) { Add-Content -LiteralPath $env:FAKE_CHANGES -Value ($what + '|' + $this.Subject + '|' + $this.To + '|' + $this.CC + '|' + ($this.Body -replace '\r?\n', '/') + '|' + $this.Parent.EntryID) }
    [void] Save() { $this.LastModificationTime = $this.LastModificationTime.AddMinutes(1); $this.Note('save') }
    [void] Send() { $this.Note('send'); [void]$this.Parent.Items.Remove($this) }
    [void] Delete() { $this.Note('delete'); [void]$this.Parent.Items.Remove($this) }
    [void] MarkAsTask([int]$kind) { $this.FlagStatus = 2 }
    [void] ClearTaskFlag() { $this.FlagStatus = 0 }
    [object] Move($folder) {
        [void]$this.Parent.Items.Remove($this)
        # A moved email gets a new id, as in Outlook.
        $this.EntryID = '{0:X40}' -f ([Convert]::ToInt64($this.EntryID.Substring(30), 16) + 1)
        $this.Parent = $folder; $folder.Items.Insert(0, $this)
        return $this
    }
    [object] Reply() { $new = [FakeMail]@{ Subject = 'RE: ' + $this.Subject; EntryID = '9' * 40; Parent = $this.Parent; Session = $this.Session }; $new.Recipients.Owner = $new; $this.Session.All += $new; return $new }
    [object] Respond([int]$kind, [bool]$a, [bool]$b) { return [FakeMail]@{ Subject = "answer $kind " + $this.Subject; Parent = $this.Parent } }
    [object] GetRecurrencePattern() { return $this }
    [object] GetOccurrence([DateTime]$start) { if ($start -ne $this.Start) { throw 'No such day' }; return [FakeMail]@{ Class = 26; EntryID = $this.EntryID; Subject = $this.Subject + ' (one day)'; IsRecurring = $true; Start = $this.Start; End = $this.End; Parent = $this.Parent; LastModificationTime = $this.LastModificationTime } }
    [void] Display([bool]$modal) { Set-Content -LiteralPath $env:FAKE_OPENED -Value $this.Subject }
}
class FakeAccessor { [string] GetProperty([string]$name) { return 'dana@sbra.example' } }
class FakeRecipients : Collections.Generic.List[object] {
    $Owner
    [bool] ResolveAll() {
        if ($this.Owner.Class -eq 43) { $this.Clear(); foreach ($one in ($this.Owner.To, $this.Owner.CC, $this.Owner.BCC) -split '; ' | Where-Object { $_ }) { ([Collections.Generic.List[object]]$this).Add($one) } }
        return $true
    }
    [void] Add([string]$address) { ([Collections.Generic.List[object]]$this).Add([pscustomobject]@{ Address = $address; Name = $address; MeetingResponseStatus = 0 }) }
}
class FakeItems : Collections.Generic.List[object] {
    $Folder; [bool]$IncludeRecurrences
    [object] Add([int]$kind) {
        $new = [FakeMail]@{ Class = $(if ($kind) { 26 } else { 43 }); EntryID = '{0:X40}' -f (Get-Random -Minimum 1000000 -Maximum 9000000); Parent = $this.Folder; Session = $script:fake }
        $new.Recipients.Owner = $new; ([Collections.Generic.List[object]]$this).Add($new); $script:fake.All += $new
        return $new
    }
    [void] Sort([string]$by) { }
    [object] Restrict([string]$filter) {
        Add-Content -LiteralPath $env:FAKE_FILTERS -Value $filter
        $kept = [FakeItems]::new()
        foreach ($mail in $this) {
            $words = @([regex]::Matches($filter, "(?:LIKE '%|ci_phrasematch ')([^%']+)") | ForEach-Object { $_.Groups[1].Value })
            $text = $mail.Subject + ' ' + $mail.SenderName + ' ' + $mail.SenderEmailAddress + ' ' + $mail.Body
            if ($filter.StartsWith('[Start]')) { $kept.Insert($kept.Count, $mail); continue }
            if ($filter.Contains('httpmail:read" = 0') -and !$mail.UnRead -and $mail.FlagStatus -ne 2) { continue }
            if ($words.Count -and !@($words | Where-Object { $text.IndexOf($_, [StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count) { continue }
            $kept.Insert($kept.Count, $mail)
        }
        return $kept
    }
    [void] Sort([string]$by, [bool]$descending) {
        $sorted = @($this | Sort-Object ReceivedTime -Descending)
        $this.Clear()
        foreach ($mail in $sorted) { $this.Insert($this.Count, $mail) }
    }
}
class FakeFolder { [string]$Name; $Parent; [string]$EntryID; [string]$StoreID; [int]$DefaultItemType = 0; $Folders = @(); $Items = [FakeItems]::new() }
class FakeStore {
    [string]$StoreID; [bool]$IsInstantSearchEnabled = $true; $Defaults = @{}; $Root
    [object] GetDefaultFolder([int]$kind) { if (!$this.Defaults[$kind]) { throw 'No such folder' }; return $this.Defaults[$kind] }
    [object] GetRootFolder() { return $this.Root }
}
class FakeSession {
    $Accounts = @(); $All = @()
    [void] Logon($a, $b, $c, $d) { }
    [void] SendAndReceive([bool]$show) { }
    [object] GetFolderFromID([string]$id, [string]$store) { return $script:folderList | Where-Object { $_.EntryID -eq $id } | Select-Object -First 1 }
    [object] GetItemFromID([string]$id, [string]$store) { return $this.All | Where-Object { $_.EntryID -eq $id } | Select-Object -First 1 }
}
class FakeApp { $Session; [object] GetNamespace([string]$name) { return $this.Session } }

$fake = [FakeSession]::new()
$folderList = @()
function New-Store([string]$Id, [object[]]$Mail) {
    $store = [FakeStore]@{ StoreID = $Id }
    $folders = @{}
    foreach ($row in @(@('Inbox', 6), @('Sent', 5), @('Deleted', 3), @('Junk', 23), @('Projects', 0), @('Archive', 0), @('Drafts', 16), @('Outbox', 4), @('Calendar', 9))) {
        $made = [FakeFolder]@{ Name = $row[0]; EntryID = ([BitConverter]::ToString([Text.Encoding]::UTF8.GetBytes("$Id-$($row[0])")) -replace '-', ''); StoreID = $Id; DefaultItemType = [int]($row[0] -eq 'Calendar') }
        $made.Items.Folder = $made
        $script:folderList += $made
        $folders[$row[0]] = $made
        if ($row[1]) { $store.Defaults[$row[1]] = $made }
    }
    $folders.Inbox.Folders = @($folders.Projects)
    $store.Root = [FakeFolder]@{ Folders = @($folders.Archive, $folders.Inbox, $folders.Sent, $folders.Deleted, $folders.Junk, $folders.Calendar) }
    $store.Root.EntryID = "$Id-root"
    foreach ($made in $store.Root.Folders) { $made.Parent = $store.Root }
    $folders.Projects.Parent = $folders.Inbox
    foreach ($row in $Mail) {
        $where = $row.Folder; $row.Remove('Folder')
        $item = [FakeMail]$row
        $item.Parent = $folders[$where]
        $item.Session = $script:fake
        $item.Recipients.Owner = $item
        if ($row.Class -eq 26 -and $row.MeetingStatus) { $item.Recipients.Add('pat@x.example') }
        $item.PropertyAccessor = [FakeAccessor]::new()
        $folders[$where].Items.Insert(0, $item)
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
    @{ Folder = 'Inbox'; EntryID = 'F' * 40; Class = 53; Subject = 'Roof meeting invite'; ReceivedTime = $now },
    @{ Folder = 'Calendar'; EntryID = '1' * 40; Class = 26; Subject = 'Dentist'; Location = 'Main St'; Body = 'Bring card'; Start = $now.Date.AddDays(1).AddHours(9); End = $now.Date.AddDays(1).AddHours(10) },
    @{ Folder = 'Calendar'; EntryID = '2' * 40; Class = 26; Subject = 'Board meeting'; MeetingStatus = 3; Organizer = 'Pat'; ResponseStatus = 5; Start = $now.Date.AddDays(2).AddHours(9); End = $now.Date.AddDays(2).AddHours(10) },
    @{ Folder = 'Calendar'; EntryID = '3' * 40; Class = 26; Subject = 'Holiday'; AllDayEvent = $true; Start = $now.Date.AddDays(3); End = $now.Date.AddDays(4) },
    @{ Folder = 'Calendar'; EntryID = '4' * 40; Class = 26; Subject = 'Walk'; IsRecurring = $true; BusyStatus = 0; Start = $now.Date.AddDays(1).AddHours(7); End = $now.Date.AddDays(1).AddHours(8) })
# Someone else's mailbox that is open in Outlook but isn't one of this person's accounts.
$null = New-Store 'store-boss' @(@{ Folder = 'Inbox'; EntryID = 'E' * 40; Subject = 'Secret roof'; SenderName = 'Boss'; SenderEmailAddress = 'b@b.example'; Body = 'roof'; ReceivedTime = $now })
$fake.Accounts = @([pscustomobject]@{ SmtpAddress = 'gary@sbra.example'; DeliveryStore = $own })

# Everything from the real helper, with only the two Windows-only functions swapped out.
$source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../companion/BobCompanion.ps1') -Raw
$swaps = "function New-OutlookApp { if ('$Fail') { `$script:calls++; if ('$Fail' -ne '80010001' -or `$script:calls -lt 3) { throw [Runtime.InteropServices.COMException]::new('Pretend failure', [Convert]::ToInt32('$Fail', 16)) } }; return [FakeApp]@{ Session = `$fake } }`n" +
    "function Confirm-Outlook([string]`$Message) { Set-Content -LiteralPath `$env:FAKE_QUESTION -Value `$Message; return '$Answer' -eq 'Yes' }`n" +
    "function Set-SendingAccount { }`n"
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
