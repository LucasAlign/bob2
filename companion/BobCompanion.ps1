param(
    [string]$Server = 'http://localhost:3210',
    [string]$Folder,
    # Set by the one-click setup file Bob downloads, so there is nothing to type.
    [string]$Code,
    [switch]$Defaults,
    # -Install (used by the setup file) connects, then hands over to a copy that runs in the background.
    [switch]$Install,
    # -Background is that copy: no window, an icon by the clock, started again at each Windows sign-in.
    [switch]$Background
)

$ErrorActionPreference = 'Stop'
# Keep this file plain ASCII: Windows PowerShell misreads other characters in a downloaded script.
$helperVersion = 9
$arrow = ' ' + [char]0x203A + ' '
$Server = $Server.TrimEnd('/')
$uri = [Uri]$Server
if (!$uri.IsAbsoluteUri -or $uri.AbsolutePath -ne '/' -or $uri.Query -or $uri.Fragment -or $uri.UserInfo -or
    ($uri.Scheme -ne 'https' -and ($uri.Scheme -ne 'http' -or !$uri.IsLoopback))) {
    throw 'Use an HTTPS Bob address or a localhost HTTP address.'
}
# OneDrive marks the person's own files the same way Windows marks links, so look at what kind of link it is.
function Test-Link($Item) {
    if (!($Item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    try { return @('SymbolicLink', 'Junction') -contains [string]$Item.LinkType } catch { return $true }
}

function Get-SafeFolder([string]$Path) {
    $item = Get-Item -LiteralPath $Path
    if (!$item.PSIsContainer -or $item.PSProvider.Name -ne 'FileSystem' -or (Test-Link $item)) {
        throw ('Choose an existing local folder that is not a shortcut or junction: ' + $Path)
    }
    return $item
}

# By default Bob looks in the places people usually keep things: Documents, Desktop, Downloads, and Pictures.
if (!$Folder -and !$Defaults) {
    $Folder = (Read-Host 'Press Enter to let Bob search your Documents, Desktop, Downloads, and Pictures, or type one folder path').Trim('"')
}
$roots = [Collections.Generic.List[object]]::new()
if ($Folder) {
    $roots.Add((Get-SafeFolder $Folder))
} else {
    foreach ($known in @('MyDocuments', 'Desktop', 'MyPictures')) {
        $path = [Environment]::GetFolderPath($known)
        if ($path -and (Test-Path -LiteralPath $path)) { try { $roots.Add((Get-SafeFolder $path)) } catch { Write-Warning $_.Exception.Message } }
    }
    $downloads = Join-Path $env:USERPROFILE 'Downloads'
    if (Test-Path -LiteralPath $downloads) { try { $roots.Add((Get-SafeFolder $downloads)) } catch { Write-Warning $_.Exception.Message } }
    if ($roots.Count -eq 0) { throw 'Bob could not find your Documents or Desktop folders. Run the script again and type a folder path.' }
}
$root = $roots[0]

function Invoke-Bob([string]$Path, [hashtable]$Data, [hashtable]$Headers = @{}, [int]$Seconds = 8) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($Data | ConvertTo-Json -Compress -Depth 8))
    Invoke-RestMethod -Uri ($Server + $Path) -Method Post -Headers $Headers -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec $Seconds -MaximumRedirection 0
}

$extensions = @('.pdf', '.docx', '.doc', '.txt', '.md', '.rtf', '.pptx', '.odt', '.xlsx', '.xls', '.csv', '.ods', '.png', '.jpg', '.jpeg', '.webp')
$categories = @{
    spreadsheet = @('.xlsx', '.xls', '.csv', '.ods')
    photo = @('.png', '.jpg', '.jpeg', '.webp')
    document = @('.pdf', '.docx', '.doc', '.txt', '.md', '.rtf', '.odt')
    presentation = @('.pptx')
}
$selections = @{}

function Find-LocalFiles([string]$Keyword, [string]$Recent, [bool]$Proposal) {
    $folders = [Collections.Generic.Stack[string]]::new()
    foreach ($start in $roots) { $folders.Push($start.FullName) }
    $allowed = $extensions
    if ($Proposal) { $allowed = @('.pdf', '.docx', '.doc', '.txt', '.md', '.rtf', '.pptx', '.odt') }
    if (!$Proposal -and $categories.ContainsKey($Keyword)) {
        $allowed = $categories[$Keyword]
        $Keyword = ''
    }
    $today = [DateTime]::Today
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $newest = [Collections.Generic.List[IO.FileInfo]]::new()
    while ($folders.Count -gt 0) {
        foreach ($item in Get-ChildItem -LiteralPath ($folders.Pop()) -ErrorAction Stop) {
            if ($clock.Elapsed.TotalSeconds -gt 35) { throw 'Search exceeded 35 seconds.' }
            if (Test-Link $item) { continue }
            if ($item.PSIsContainer) {
                $folders.Push($item.FullName)
                continue
            }
            if ($allowed -notcontains $item.Extension -or $item.Name.StartsWith('~$')) { continue }
            if ($Recent -eq 'yesterday' -and ($item.LastWriteTime -lt $today.AddDays(-1) -or $item.LastWriteTime -ge $today)) { continue }
            if ($item.Name.IndexOf($Keyword, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
            $newest.Add($item)
            if ($newest.Count -gt 100) {
                $keep = @($newest | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 8)
                $newest.Clear()
                $newest.AddRange([IO.FileInfo[]]$keep)
            }
        }
    }
    return $newest | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 8
}

# ---------- Which folders Bob may use ----------
# The usual folders ($roots) are for searching. After the person at this computer answers Yes in Connect-Files,
# Bob may use every drive in it, except the places left out in Test-Searchable.

$slash = [string][IO.Path]::DirectorySeparatorChar

function Test-FileAccess {
    if (!$token -or !(Test-Path -LiteralPath $filesConsentPath)) { return $false }
    $saved = @(Get-Content -LiteralPath $filesConsentPath)
    return $saved.Count -eq 2 -and $saved[0] -eq $token.Split('.')[0] -and $saved[1] -eq 'files=all'
}

# Drives inside the computer. Not USB sticks, discs, or network drives.
function Get-FixedDrives {
    return @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' -and $_.IsReady } | ForEach-Object { $_.RootDirectory.FullName })
}

# In the order Bob looks: the usual folders, the rest of the person's own folder, then everything else.
function Get-SearchRoots {
    $roots
    if (!(Test-FileAccess)) { return }
    foreach ($path in @($env:USERPROFILE, $env:PUBLIC) + @(Get-FixedDrives)) {
        if ($path -and (Test-Path -LiteralPath $path)) { try { Get-SafeFolder $path } catch { } }
    }
}

function Get-PlainPath([string]$Path) { return $Path.TrimEnd($slash) }

# Left out everywhere: links, hidden folders, and where programs and browsers keep their own data and passwords.
# Left out on each drive: Windows itself, installed programs, and other people's folders.
function Test-Searchable([IO.DirectoryInfo]$Folder, [string[]]$Drives) {
    if ($Folder.Name -match '^[.$]' -or @('AppData', 'node_modules') -contains $Folder.Name) { return $false }
    if (($Folder.Attributes -band [IO.FileAttributes]::Hidden) -or (Test-Link $Folder)) { return $false }
    $parent = $Folder.Parent
    if (!$parent) { return $true }
    $drivePaths = @($Drives | ForEach-Object { Get-PlainPath $_ })
    $own = @('Public')
    $people = ''
    if ($env:USERPROFILE) { $own += Split-Path -Leaf $env:USERPROFILE; $people = Get-PlainPath (Split-Path -Parent $env:USERPROFILE) }
    if ($drivePaths -contains (Get-PlainPath $parent.FullName) -and
        @('Windows', 'Windows.old', 'Program Files', 'Program Files (x86)', 'ProgramData', 'PerfLogs', 'Recovery', 'MSOCache', 'System Volume Information') -contains $Folder.Name) { return $false }
    $isPeople = (Get-PlainPath $parent.FullName) -eq $people -or
        ($parent.Name -eq 'Users' -and $parent.Parent -and $drivePaths -contains (Get-PlainPath $parent.Parent.FullName))
    return !$isPeople -or $own -contains $Folder.Name
}

function Get-RootFor([IO.FileSystemInfo]$Item) {
    foreach ($candidate in Get-SearchRoots) {
        if (($Item.FullName + $slash).StartsWith((Get-PlainPath $candidate.FullName) + $slash, [StringComparison]::OrdinalIgnoreCase)) { return $candidate }
    }
    return $null
}

# Checked again right before Bob opens, reads, moves, or deletes something, because folders can change after a search.
function Test-InReach([IO.FileSystemInfo]$Item) {
    $allowedRoot = Get-RootFor $Item
    if (!$allowedRoot -or (Test-Link $Item)) { return $false }
    $drives = @(Get-FixedDrives)
    $folder = if ($Item -is [IO.DirectoryInfo]) { $Item } else { $Item.Directory }
    while ($folder) {
        if ((Get-PlainPath $folder.FullName) -eq (Get-PlainPath $allowedRoot.FullName)) { return $true }
        if (!(Test-Searchable $folder $drives)) { return $false }
        $folder = $folder.Parent
    }
    return $false
}

# Where something is, in words: "Documents > Money" or "D: drive > Photos".
function Get-Place([IO.DirectoryInfo]$Folder) {
    $base = Get-RootFor $Folder
    $name = if ($base.Parent) { $base.Name } else { (Get-PlainPath $base.FullName) + ' drive' }
    $relative = $Folder.FullName.Substring((Get-PlainPath $base.FullName).Length).Trim($slash)
    return $name + $(if ($relative) { $arrow + $relative.Replace($slash, $arrow) } else { '' })
}

# Bob can find these by name, but never looks inside or sends any of what they say.
function Test-PrivateName([string]$Name) {
    return $Name -match 'passwor|passcode|passphrase|passkey|recovery.?(?:key|code)|seed.?phrase|private.?key|\bpins?\b'
}

function Get-Preview([IO.FileInfo]$File) {
    try {
        if ($File.Length -gt 5MB -or (Test-PrivateName $File.Name)) { return '' }
        # Looking inside a file that is only in OneDrive's cloud would download it.
        if ([int]$File.Attributes -band 0x441000) { return '' }
        if (@('.txt', '.md', '.csv') -contains $File.Extension) {
            $reader = [IO.StreamReader]::new($File.FullName)
            try {
                $buffer = [char[]]::new(4000)
                $count = $reader.Read($buffer, 0, 4000)
                if ($count -le 0) { return '' }
                return [string]::new($buffer, 0, $count)
            } finally { $reader.Dispose() }
        }
        if ($File.Extension -eq '.docx') {
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            $zip = [IO.Compression.ZipFile]::OpenRead($File.FullName)
            try {
                $entry = $zip.GetEntry('word/document.xml')
                if (!$entry) { return '' }
                $reader = [IO.StreamReader]::new($entry.Open())
                try { $xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
                $text = [Text.RegularExpressions.Regex]::Replace($xml, '</w:p>', "`n")
                $text = [Text.RegularExpressions.Regex]::Replace($text, '<[^>]+>', '')
                $text = [Net.WebUtility]::HtmlDecode($text)
                if ($text.Length -gt 20000) { $text = $text.Substring(0, 20000) }
                return $text
            } finally { $zip.Dispose() }
        }
    } catch { }
    return ''
}

# Searches every folder Bob may use. Matches words in the name, then in the text of documents.
function Search-LocalFiles([string[]]$Terms, [string[]]$Kinds, [string]$Since, [string]$Until, [int]$Seconds = 40) {
    $allowed = $extensions
    if ($Kinds -and $Kinds.Count -gt 0) {
        $allowed = @(foreach ($kind in $Kinds) { if ($categories.ContainsKey($kind)) { $categories[$kind] } })
    }
    $after = if ($Since) { [DateTime]::Parse($Since).ToUniversalTime() } else { [DateTime]::MinValue }
    $before = if ($Until) { [DateTime]::Parse($Until).ToUniversalTime() } else { [DateTime]::MaxValue }
    $words = @($Terms | Where-Object { $_ })
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $found = [Collections.Generic.List[object]]::new()
    $partial = $false
    $drives = @(Get-FixedDrives)
    $starts = @(Get-SearchRoots)
    # A folder that is also a starting point of its own is searched once.
    $done = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($start in $starts) {
        if (!$done.Add((Get-PlainPath $start.FullName))) { continue }
        $reads = 0
        $folders = [Collections.Generic.Queue[IO.DirectoryInfo]]::new()
        $folders.Enqueue($start)
        while ($folders.Count -gt 0) {
            if ($clock.Elapsed.TotalSeconds -gt $Seconds) { $partial = $true; break }
            $items = @()
            # Folders this person can't open are passed over.
            try { $items = $folders.Dequeue().GetFileSystemInfos() } catch { continue }
            foreach ($item in $items) {
                if ($clock.Elapsed.TotalSeconds -gt $Seconds) { $partial = $true; break }
                if ($item -is [IO.DirectoryInfo]) {
                    if ((Test-Searchable $item $drives) -and !($starts | Where-Object { (Get-PlainPath $_.FullName) -eq $item.FullName })) { $folders.Enqueue($item) }
                    continue
                }
                if ($item.Attributes -band [IO.FileAttributes]::Hidden) { continue }
                if ($allowed -notcontains $item.Extension.ToLowerInvariant() -or $item.Name.StartsWith('~$')) { continue }
                if (Test-Link $item) { continue }
                $modified = $item.LastWriteTimeUtc
                if ($modified -lt $after -or $modified -ge $before) { continue }
                $score = 0
                $preview = ''
                $missing = 0
                foreach ($word in $words) {
                    if ($item.Name.IndexOf($word, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $score += 3 } else { $missing++ }
                }
                if ($missing -gt 0 -and $reads -lt 400 -and @('.txt', '.md', '.docx') -contains $item.Extension.ToLowerInvariant()) {
                    $reads++
                    $preview = Get-Preview $item
                    foreach ($word in $words) {
                        if ($item.Name.IndexOf($word, [StringComparison]::OrdinalIgnoreCase) -lt 0 -and
                            $preview.IndexOf($word, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $score += 1; $missing-- }
                    }
                }
                if ($words.Count -gt 0 -and $missing -eq $words.Count) { continue }
                $found.Add([pscustomobject]@{ File = $item; Score = $score - $missing; Preview = $preview })
                if ($found.Count -gt 200) {
                    $keep = @($found | Sort-Object @{ Expression = 'Score'; Descending = $true }, @{ Expression = { $_.File.LastWriteTimeUtc }; Descending = $true } | Select-Object -First 40)
                    $found.Clear()
                    foreach ($row in $keep) { $found.Add($row) }
                }
            }
        }
    }
    $best = @($found | Sort-Object @{ Expression = 'Score'; Descending = $true }, @{ Expression = { $_.File.LastWriteTimeUtc }; Descending = $true } | Select-Object -First 12)
    return [pscustomobject]@{ Rows = $best; Partial = $partial }
}

function Get-SelectedFile([string]$Id) {
    $entry = $selections[$Id]
    if (!$entry -or $entry.expires -lt [DateTime]::UtcNow -or !(Test-Path -LiteralPath $entry.path -PathType Leaf)) { throw 'files-gone' }
    $file = Get-Item -LiteralPath $entry.path
    if ($extensions -notcontains $file.Extension -or !(Test-InReach $file)) { throw 'files-gone' }
    return $file
}

function Open-SelectedFile([string]$Id) { Invoke-Item -LiteralPath (Get-SelectedFile $Id).FullName }

# ---------- Reading, moving, and deleting files ----------
# Only files that came up in a search, and only after Connect-Files. Nothing is ever replaced or erased for good.

# The answer is saved for this Windows user and this Bob account only.
function Connect-Files([string]$Person) {
    $question = "Let Bob use the files on this computer?`n`n" +
        "This is for the Bob account: $Person`n`n" +
        "Bob can search every drive in this computer, read documents, and move files to other folders. " +
        "Bob asks for your OK, in Bob, before it deletes anything, and deleted files go to the Recycle Bin.`n`n" +
        "Bob stays out of Windows and program folders, passwords saved in your browser, and other people's folders.`n`n" +
        "What Bob finds is sent to Bob over the internet, and to the AI service it uses to answer you.`n`n" +
        "You can stop this any time in Bob, under Connections."
    Write-Host 'Bob is asking to use your files. A small window called "Bob" should be on this screen. Press Yes in it.' -ForegroundColor Yellow
    # The same Yes/No window as for Outlook.
    if (!(Confirm-Outlook $question)) { throw 'files-declined' }
    New-Item -ItemType Directory -Force -Path $saveDir | Out-Null
    Set-Content -LiteralPath $filesConsentPath -Value @($token.Split('.')[0], 'files=all')
}

function Remove-FileAccess { Remove-Item -LiteralPath $filesConsentPath -ErrorAction SilentlyContinue }

function Get-FileReason($Failure) {
    if ($Failure.Exception.Message -match '^files-[a-z]+$') { return $Failure.Exception.Message }
    $cause = $Failure.Exception.GetBaseException()
    if ($cause -is [UnauthorizedAccessException]) { return 'files-blocked' }
    if ($cause -is [IO.IOException]) { return 'files-busy' }
    return 'files-error'
}

function Get-FileData([string]$Id) {
    $file = Get-SelectedFile $Id
    if (Test-PrivateName $file.Name) { throw 'files-private' }
    if ($file.Length -gt 6MB) { throw 'files-big' }
    # Works while the file is open in Word or Excel too.
    $stream = [IO.File]::Open($file.FullName, 'Open', 'Read', 'ReadWrite')
    try {
        $copy = [IO.MemoryStream]::new()
        $stream.CopyTo($copy)
        return [Convert]::ToBase64String($copy.ToArray())
    } finally { $stream.Dispose() }
}

# Folders the person can choose from when moving a file.
$folderChoices = @{}
function Get-FolderChoices {
    $folderChoices.Clear()
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $drives = @(Get-FixedDrives)
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $waiting = [Collections.Generic.Queue[object]]::new()
    foreach ($start in Get-SearchRoots) { $waiting.Enqueue(@($start, 0)) }
    while ($waiting.Count -gt 0 -and $folderChoices.Count -lt 400 -and $clock.Elapsed.TotalSeconds -lt 15) {
        $folder, $depth = $waiting.Dequeue()
        if (!$seen.Add((Get-PlainPath $folder.FullName))) { continue }
        # Windows doesn't let normal programs save straight onto the main drive or into its Users folder.
        if ($folder.Parent -and !($folder.Name -eq 'Users' -and @($drives | ForEach-Object { Get-PlainPath $_ }) -contains (Get-PlainPath $folder.Parent.FullName))) {
            $ref = [Guid]::NewGuid().ToString()
            $folderChoices[$ref] = $folder.FullName
            @{ ref = $ref; name = (Get-Place $folder) }
        }
        if ($depth -ge 3) { continue }
        try { $inside = $folder.GetDirectories() } catch { continue }
        foreach ($next in $inside) { if (Test-Searchable $next $drives) { $waiting.Enqueue(@($next, ($depth + 1))) } }
    }
}

# Never replaces a file: a second "Letter.docx" becomes "Letter (2).docx".
function Move-FileTo([IO.FileInfo]$File, [string]$Folder, [string]$Name) {
    $target = [IO.Path]::Combine($Folder, $Name)
    for ($number = 2; Test-Path -LiteralPath $target; $number++) {
        $target = [IO.Path]::Combine($Folder, [IO.Path]::GetFileNameWithoutExtension($Name) + " ($number)" + [IO.Path]::GetExtension($Name))
    }
    # If a file with that name turns up right now, this stops with an error instead of replacing it.
    [IO.File]::Move($File.FullName, $target)
    return $target
}

# Where each moved file was, so Undo can put it back. Forgotten when the helper restarts.
$filesMovedFrom = @{}

function Get-MovedFile([string]$Id, [string]$Path) {
    $selections[$Id] = @{ path = $Path; expires = [DateTime]::UtcNow.AddMinutes(30) }
    $file = Get-Item -LiteralPath $Path
    return @{ id = $Id; name = $file.Name; folder = (Get-Place $file.Directory); modified = $file.LastWriteTimeUtc.ToString('o'); size = [int64]$file.Length }
}

function Move-SelectedFile([string]$Id, [string]$FolderRef) {
    $file = Get-SelectedFile $Id
    $path = $folderChoices[$FolderRef]
    if (!$path -or !(Test-Path -LiteralPath $path -PathType Container)) { throw 'files-folder' }
    $folder = Get-Item -LiteralPath $path
    if (!(Test-InReach $folder)) { throw 'files-folder' }
    if ((Get-PlainPath $folder.FullName) -eq (Get-PlainPath $file.DirectoryName)) { throw 'files-same' }
    $from = $file.FullName
    $target = Move-FileTo $file $folder.FullName $file.Name
    $filesMovedFrom[$Id] = $from
    return Get-MovedFile $Id $target
}

function Undo-FileMove([string]$Id) {
    $from = $filesMovedFrom[$Id]
    if (!$from) { throw 'files-undo' }
    # Undo works for as long as the helper runs, not just as long as a search result does.
    if ($selections[$Id]) { $selections[$Id].expires = [DateTime]::UtcNow.AddMinutes(30) }
    $file = Get-SelectedFile $Id
    $folder = Split-Path -Parent $from
    if (!(Test-Path -LiteralPath $folder -PathType Container) -or !(Test-InReach (Get-Item -LiteralPath $folder))) { throw 'files-undo' }
    $target = Move-FileTo $file $folder (Split-Path -Leaf $from)
    $filesMovedFrom.Remove($Id)
    return Get-MovedFile $Id $target
}

# Windows erases a file for good when the Recycle Bin is turned off, missing on that drive, or too small for it.
function Test-RecycleBin([IO.FileInfo]$File) {
    try {
        if ([IO.DriveInfo]::new($File.Directory.Root.FullName).DriveType -ne 'Fixed') { return $false }
        foreach ($hive in 'HKCU:', 'HKLM:') {
            $policy = Get-ItemProperty -LiteralPath "$hive\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer" -ErrorAction SilentlyContinue
            if ($policy -and $policy.NoRecycleFiles -eq 1) { return $false }
        }
        foreach ($bin in @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume' -ErrorAction SilentlyContinue)) {
            $setting = Get-ItemProperty -LiteralPath $bin.PSPath
            if ($setting.NukeOnDelete -eq 1 -or ($null -ne $setting.MaxCapacity -and $File.Length -ge [int64]$setting.MaxCapacity * 1MB)) { return $false }
        }
        return $true
    } catch { return $false }
}

function Send-ToRecycleBin([IO.FileInfo]$File) {
    if (!(Test-RecycleBin $File)) { throw 'files-bin' }
    Add-Type -AssemblyName Microsoft.VisualBasic
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($File.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin')
}

# Bob's server asks the person first and sends this only after their Yes, with the file exactly as they saw it.
function Remove-SelectedFile($Request) {
    $file = Get-SelectedFile ([string]$Request.id)
    if ([DateTimeOffset]::new($file.LastWriteTimeUtc).ToUnixTimeMilliseconds() -ne [int64]$Request.modified -or $file.Length -ne [int64]$Request.size -or
        $file.Name -cne [string]$Request.name -or (Get-Place $file.Directory) -cne [string]$Request.folder) { throw 'files-changed' }
    # A file that is open somewhere stops here.
    [IO.File]::Open($file.FullName, 'Open', 'ReadWrite', 'None').Dispose()
    Send-ToRecycleBin $file
    if (Test-Path -LiteralPath $file.FullName) { throw 'files-error' }
    $selections.Remove([string]$Request.id)
}

function Invoke-FileJob($Job, [hashtable]$Result) {
    if ($Job.action -eq 'files-connect') { Connect-Files ([string]$Job.file.person); $Result.allowed = $true; return }
    if ($Job.action -eq 'files-forget') { Remove-FileAccess; return }
    if (!(Test-FileAccess)) { throw 'files-consent' }
    switch ($Job.action) {
        'file-read' { $Result.data = Get-FileData ([string]$Job.file.id) }
        'file-folders' { $Result.folders = @(Get-FolderChoices) }
        'file-move' { $Result.file = Move-SelectedFile ([string]$Job.file.id) ([string]$Job.file.folder) }
        'file-undo' { $Result.file = Undo-FileMove ([string]$Job.file.id) }
        'file-delete' { Remove-SelectedFile $Job.file; $Result.deleted = $true }
        default { throw 'files-error' }
    }
}

# ---------- Outlook on this computer (the classic desktop program) ----------
# Nothing is read or changed until the person at this computer answers Yes to the question in Connect-Outlook,
# and then only in the mailboxes named in it. A Yes to the older question, which was only about reading email,
# still covers only that. Bob's server asks the person to approve each change before it sends the job here.

function New-OutlookApp {
    if (![Type]::GetTypeFromProgID('Outlook.Application')) { throw 'outlook-missing' }
    # Prefer the Outlook that is already open: that also works when Windows can't start a new one for Bob.
    try { return [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') } catch { }
    return New-Object -ComObject Outlook.Application
}

function Open-OutlookSession {
    $app = New-OutlookApp
    $session = $app.GetNamespace('MAPI')
    # Uses the normal Outlook profile and never shows a sign-in window.
    try { $session.Logon('', '', $false, $false) }
    catch { if (Test-OutlookBusy $_) { throw } else { throw 'outlook-closed' } }
    return $session
}

# The Windows error number behind a failed Outlook call, such as 80080005.
function Get-ErrorNumber($Failure) { return '{0:X8}' -f $Failure.Exception.GetBaseException().HResult }

function Test-Administrator {
    try { return ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }
    catch { return $false }
}

function Test-OutlookBusy($Failure) { return @('80010001', '8001010A') -contains (Get-ErrorNumber $Failure) }

# Outlook turns other programs away for a moment while it is busy, so try a few times.
function Invoke-Outlook([scriptblock]$Work) {
    for ($try = 1; ; $try++) {
        try { return & $Work }
        catch {
            if ($try -ge 4 -or !(Test-OutlookBusy $_)) { throw }
            Start-Sleep -Seconds 1
        }
    }
}

# What went wrong, as one of the reasons Bob can explain. Only a refusal by Outlook itself is "blocked".
function Get-OutlookReason($Failure) {
    if ($Failure.Exception.Message -match '^(?:mail|outlook)-[a-z]+$') { return $Failure.Exception.Message }
    switch (Get-ErrorNumber $Failure) {
        '80004004' { return 'outlook-blocked' }
        '80040154' { return 'outlook-repair' }
        { @('80080005', '80070005') -contains $_ } {
            if (Test-Administrator) { return 'outlook-admin' }
            # Windows hides the program's location from normal programs when it runs as administrator.
            if (@(Get-Process -Name OUTLOOK -ErrorAction SilentlyContinue | Where-Object { !$_.Path }).Count) { return 'outlook-elevated' }
            return 'outlook-unreachable'
        }
        { @('80010001', '8001010A') -contains $_ } { return 'outlook-busy' }
    }
    return 'outlook-error'
}

function Get-ShortHash([string]$Value) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value))) -replace '-', '').Substring(0, 12).ToLowerInvariant() }
    finally { $sha.Dispose() }
}

# The person's own accounts. Shared mailboxes and other people's folders are left out.
function Get-OutlookMailboxes($Session) {
    $seen = @{}
    foreach ($account in $Session.Accounts) {
        $store = $null
        try { $store = $account.DeliveryStore } catch { }
        if (!$store) { continue }
        $key = Get-ShortHash $store.StoreID
        if ($seen[$key]) { continue }
        $seen[$key] = $true
        [pscustomobject]@{ Key = $key; Address = [string]$account.SmtpAddress; Store = $store }
    }
}

function Confirm-Outlook([string]$Message) {
    # Yes/No, "No" preselected, on top of other windows. Closes by itself after two minutes, which counts as No.
    try { [Media.SystemSounds]::Exclamation.Play() } catch { }
    return (New-Object -ComObject WScript.Shell).Popup($Message, 120, 'Bob', 4 + 32 + 256 + 4096 + 65536) -eq 6
}

# The answer is saved for this Windows user, this Bob account, and these mailboxes only.
function Connect-Outlook([string]$Person) {
    $mailboxes = @(Invoke-Outlook { Get-OutlookMailboxes (Open-OutlookSession) })
    if ($mailboxes.Count -eq 0) { throw 'outlook-empty' }
    $names = ($mailboxes | ForEach-Object { '    ' + $_.Address }) -join "`n"
    $question = "Let Bob use the email and calendar in Outlook on this computer?`n`n$names`n`n" +
        "This is for the Bob account: $Person`n`n" +
        "Bob can read, send, change, and delete these emails and calendar events. " +
        "Bob asks for your OK, in Bob, before it sends or deletes anything, or changes an event with guests. " +
        "Smaller changes, like starring an email, happen when you ask for them.`n`n" +
        "What Bob finds is sent to Bob over the internet, and to the AI service it uses to answer you.`n`n" +
        "You can stop this any time in Bob, under Connections."
    Write-Host 'Bob is asking to use Outlook. A small window called "Bob" should be on this screen. Press Yes in it.' -ForegroundColor Yellow
    if (!(Confirm-Outlook $question)) { throw 'mail-declined' }
    New-Item -ItemType Directory -Force -Path $saveDir | Out-Null
    Set-Content -LiteralPath $consentPath -Value (@($token.Split('.')[0], 'access=full') + @($mailboxes | ForEach-Object { $_.Key }))
    return @($mailboxes | ForEach-Object { $_.Address })
}

# -Full is needed for the calendar and for any change.
function Get-AllowedMailboxes($Session, [switch]$Full) {
    $saved = @()
    if (Test-Path -LiteralPath $consentPath) { $saved = @(Get-Content -LiteralPath $consentPath) }
    if ($saved.Count -lt 2 -or $saved[0] -ne $token.Split('.')[0]) { throw 'mail-consent' }
    if ($Full -and $saved -notcontains 'access=full') { throw 'mail-readonly' }
    $allowed = @(Get-OutlookMailboxes $Session | Where-Object { $saved -contains $_.Key })
    if ($allowed.Count -eq 0) { throw 'mail-consent' }
    return $allowed
}

function Get-MailFilter([string[]]$Words, [string]$Person, [bool]$Sent, [string]$Since, [string]$Until, [bool]$Body, [string]$Mode) {
    $mail = 'urn:schemas:httpmail:'
    $parts = @()
    if ($Mode -eq 'new') {
        # Unread, or flagged for follow-up.
        $parts += '("' + $mail + 'read" = 0 OR "http://schemas.microsoft.com/mapi/proptag/0x10900003" = 2)'
    }
    $any = @()
    foreach ($word in $Words) {
        foreach ($field in @('subject', 'fromname', 'fromemail', 'displayto')) { $any += '"' + $mail + $field + "`" LIKE '%$word%'" }
        if ($Body) { $any += '"' + $mail + "textdescription`" ci_phrasematch '$word'" }
    }
    if ($Person) {
        foreach ($field in $(if ($Sent) { @('displayto') } else { @('fromname', 'fromemail') })) { $any += '"' + $mail + $field + "`" LIKE '%$Person%'" }
    }
    if ($any.Count -gt 0) { $parts += '(' + ($any -join ' OR ') + ')' }
    # Outlook compares these dates in UTC and without seconds, so allow a minute; the exact time is checked afterwards.
    if ($Since) { $parts += '"' + $mail + "datereceived`" >= '" + [DateTime]::Parse($Since).ToUniversalTime().AddMinutes(-1).ToString('g') + "'" }
    if ($Until) { $parts += '"' + $mail + "datereceived`" <= '" + [DateTime]::Parse($Until).ToUniversalTime().AddMinutes(1).ToString('g') + "'" }
    if ($parts.Count -eq 0) { return '' }
    return '@SQL=' + ($parts -join ' AND ')
}

# Inbox first, then every other mail folder except Deleted, Junk, Drafts, Outbox, Sync Issues, and RSS.
function Get-MailFolders($Store) {
    $inbox = $Store.GetDefaultFolder(6)
    $inbox
    $skip = @($inbox.EntryID)
    $hidden = @(foreach ($kind in 3, 23, 16, 4, 20, 25) { try { $Store.GetDefaultFolder($kind).EntryID } catch { } })
    $waiting = [Collections.Generic.Stack[object]]::new()
    $waiting.Push($Store.GetRootFolder())
    while ($waiting.Count -gt 0) {
        foreach ($folder in $waiting.Pop().Folders) {
            if ($hidden -contains $folder.EntryID) { continue }
            $waiting.Push($folder)
            if ($folder.DefaultItemType -eq 0 -and $skip -notcontains $folder.EntryID) { $folder }
        }
    }
}

function Get-SenderText($Item) {
    $address = [string]$Item.SenderEmailAddress
    if ($Item.SenderEmailType -eq 'EX') {
        # People in the same company have an internal address; ask for the normal one.
        $address = ''
        try { $address = [string]$Item.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x5D01001F') } catch { }
    }
    if (!$address) { return [string]$Item.SenderName }
    return ([string]$Item.SenderName + ' <' + $address + '>').Trim()
}

function Get-UtcText([DateTime]$Local) {
    return [DateTime]::SpecifyKind($Local, [DateTimeKind]::Local).ToUniversalTime().ToString('o')
}

function Find-OutlookMail($Request) {
    $words = @($Request.terms | ForEach-Object { ([string]$_ -replace '[''"%_\[\]]', ' ').Trim() } | Where-Object { $_ } | Select-Object -First 4)
    $person = ([string]$Request.person -replace '[''"%_\[\]]', ' ').Trim()
    $sent = [bool]$Request.sentByMe
    $after = if ($Request.since) { [DateTime]::Parse($Request.since).ToUniversalTime() } else { [DateTime]::MinValue }
    $before = if ($Request.until) { [DateTime]::Parse($Request.until).ToUniversalTime() } else { [DateTime]::MaxValue }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $found = [Collections.Generic.List[object]]::new()
    $partial = $false
    $failed = $null
    foreach ($mailbox in Get-AllowedMailboxes (Open-OutlookSession)) {
        $store = $mailbox.Store
        $folders = if ($sent) { @($store.GetDefaultFolder(5)) } elseif ($Request.mode -ne 'search') { @($store.GetDefaultFolder(6)) } else { @(Get-MailFolders $store) }
        $indexed = $false
        try { $indexed = [bool]$store.IsInstantSearchEnabled } catch { }
        foreach ($folder in $folders) {
            if ($clock.Elapsed.TotalSeconds -gt 20) { $partial = $true; break }
            try {
                $items = $folder.Items
                $filter = Get-MailFilter $words $person $sent $Request.since $Request.until $indexed $Request.mode
                if ($filter) {
                    try { $items = $items.Restrict($filter) }
                    catch {
                        if (!$indexed) { throw }
                        # This folder is not in the Windows search index, so look at subjects and names only.
                        $items = $items.Restrict((Get-MailFilter $words $person $sent $Request.since $Request.until $false $Request.mode))
                    }
                }
                $items.Sort('[ReceivedTime]', $true)
                $count = 0
                foreach ($item in $items) {
                    if ($count -ge 25) { break }
                    if ($clock.Elapsed.TotalSeconds -gt 20) { $partial = $true; break }
                    if ($item.Class -ne 43) { continue }
                    $date = [DateTime]::SpecifyKind($item.ReceivedTime, [DateTimeKind]::Local).ToUniversalTime()
                    if ($date -lt $after -or $date -ge $before) { continue }
                    $count++
                    $from = Get-SenderText $item
                    $score = 0
                    foreach ($word in $words) {
                        if ((([string]$item.Subject) + ' ' + $from).IndexOf($word, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $score += 3 }
                    }
                    $who = if ($sent) { [string]$item.To } else { $from }
                    if ($person -and $who.IndexOf($person, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $score += 3 }
                    $found.Add([pscustomobject]@{ Item = $item; Date = $date; Score = $score; From = $from; Mailbox = $mailbox })
                }
            } catch { if (Test-OutlookBusy $_) { throw }; $failed = $_ }
        }
    }
    if ($failed -and $found.Count -eq 0) { throw $failed }
    $best = @($found | Sort-Object @{ Expression = 'Score'; Descending = $true }, @{ Expression = 'Date'; Descending = $true } | Select-Object -First 10)
    return @{
        partial = ($partial -or [bool]$failed)
        items = @(foreach ($row in $best) {
            $snippet = ([string]$row.Item.Body -replace '\s+', ' ').Trim()
            if ($snippet.Length -gt 300) { $snippet = $snippet.Substring(0, 300) }
            @{ ref = [string]$row.Item.EntryID + '-' + $row.Mailbox.Key; mailbox = $row.Mailbox.Address; subject = [string]$row.Item.Subject; from = $row.From
                date = $row.Date.ToString('o'); snippet = $snippet; unread = [bool]$row.Item.UnRead; starred = ($row.Item.FlagStatus -eq 2) }
        })
    }
}

function Get-OutlookItem([string]$Ref, [switch]$Full, [int]$Class = 43) {
    $entry, $key = $Ref.Split('-')
    $session = Open-OutlookSession
    $mailbox = Get-AllowedMailboxes $session -Full:$Full | Where-Object { $_.Key -eq $key } | Select-Object -First 1
    if (!$mailbox) { throw 'mail-consent' }
    $item = $null
    try { $item = $session.GetItemFromID($entry, $mailbox.Store.StoreID) } catch { }
    # Only an email (or a calendar event, when asked for), and only from the mailboxes the person agreed to.
    if (!$item -or $item.Class -ne $Class -or (Get-ShortHash $item.Parent.StoreID) -ne $key) { throw 'mail-gone' }
    return [pscustomobject]@{ Item = $item; Mailbox = $mailbox }
}

function Read-OutlookMail([string]$Ref) {
    $found = Get-OutlookItem $Ref
    $item = $found.Item
    $body = [string]$item.Body
    if ($body.Length -gt 20000) { $body = $body.Substring(0, 20000) }
    return @{ mailbox = $found.Mailbox.Address; subject = [string]$item.Subject; from = (Get-SenderText $item); to = [string]$item.To; cc = [string]$item.CC
        date = (Get-UtcText $item.ReceivedTime); body = $body; unread = [bool]$item.UnRead; starred = ($item.FlagStatus -eq 2)
        inInbox = ($item.Parent.EntryID -eq $found.Mailbox.Store.GetDefaultFolder(6).EntryID) }
}

# Just enough of each email to ask the person about it. One that is gone is left out.
function Get-MailTitles([string[]]$Refs) {
    return @{ items = @(foreach ($ref in $Refs) {
        try { $item = (Get-OutlookItem $ref).Item } catch { if ("$_" -eq 'mail-gone') { continue }; throw }
        @{ ref = $ref; subject = [string]$item.Subject; from = (Get-SenderText $item); date = (Get-UtcText $item.ReceivedTime) }
    }) }
}

function Show-OutlookMail([string]$Ref) {
    $item = (Get-OutlookItem $Ref).Item
    $item.Display($false)
    try { $item.GetInspector.Activate() } catch { }
}

# Where an email was before it was moved, so Undo can put it back.
$movedFrom = @{}

function Get-MailState($Item, $Mailbox) {
    return @{ ref = [string]$Item.EntryID + '-' + $Mailbox.Key; unread = [bool]$Item.UnRead; starred = ($Item.FlagStatus -eq 2)
        inInbox = ($Item.Parent.EntryID -eq $Mailbox.Store.GetDefaultFolder(6).EntryID) }
}

function Move-OutlookMail($Item, $Folder) {
    $from = [string]$Item.Parent.EntryID
    $moved = $Item.Move($Folder)
    $movedFrom[[string]$moved.EntryID] = $from
    return $moved
}

function Set-OutlookMail([string]$Ref, [string[]]$Add, [string[]]$Remove) {
    $found = Get-OutlookItem $Ref -Full
    $item = $found.Item
    $store = $found.Mailbox.Store
    $target = $null
    if ($Add -contains 'INBOX') { $target = $store.GetDefaultFolder(6) }
    elseif ($Remove -contains 'INBOX') {
        $target = $store.GetRootFolder().Folders | Where-Object { $_.Name -eq 'Archive' } | Select-Object -First 1
        if (!$target) { throw 'mail-noarchive' }
    }
    if ($Add -contains 'STARRED') { $item.MarkAsTask(4) }
    if ($Remove -contains 'STARRED') { $item.ClearTaskFlag() }
    if ($Add -contains 'UNREAD') { $item.UnRead = $true }
    if ($Remove -contains 'UNREAD') { $item.UnRead = $false }
    $item.Save()
    if ($target -and $target.EntryID -ne $item.Parent.EntryID) { $item = Move-OutlookMail $item $target }
    return Get-MailState $item $found.Mailbox
}

# "Delete" moves to Deleted Items, where the person can still get it back. Nothing is erased for good.
function Remove-OutlookMail([string]$Ref) {
    $found = Get-OutlookItem $Ref -Full
    return Get-MailState (Move-OutlookMail $found.Item $found.Mailbox.Store.GetDefaultFolder(3)) $found.Mailbox
}

function Restore-OutlookMail([string]$Ref) {
    $found = Get-OutlookItem $Ref -Full
    $folder = $null
    $before = $movedFrom[[string]$found.Item.EntryID]
    if ($before) { try { $folder = $found.Item.Session.GetFolderFromID($before, $found.Mailbox.Store.StoreID) } catch { } }
    if (!$folder) { $folder = $found.Mailbox.Store.GetDefaultFolder(6) }
    return Get-MailState (Move-OutlookMail $found.Item $folder) $found.Mailbox
}

# Mail folders the person can move an email to, with where they are, such as "Inbox / Projects".
function Get-OutlookFolders {
    $rows = [Collections.Generic.List[object]]::new()
    $mailboxes = @(Get-AllowedMailboxes (Open-OutlookSession) -Full)
    foreach ($mailbox in $mailboxes) {
        $prefix = if ($mailboxes.Count -gt 1) { $mailbox.Address + ' / ' } else { '' }
        $root = $mailbox.Store.GetRootFolder().EntryID
        foreach ($folder in Get-MailFolders $mailbox.Store) {
            if ($rows.Count -ge 200) { break }
            $name = [string]$folder.Name
            $above = $folder.Parent
            while ($above -and $above.EntryID -and $above.EntryID -ne $root) { $name = [string]$above.Name + ' / ' + $name; $above = $above.Parent }
            $rows.Add(@{ ref = [string]$folder.EntryID + '-' + $mailbox.Key; name = $prefix + $name })
        }
    }
    return @{ folders = @($rows) }
}

function Move-OutlookMailTo([string]$Ref, [string]$FolderRef) {
    $found = Get-OutlookItem $Ref -Full
    $store = $found.Mailbox.Store
    $folder = $null
    if ($FolderRef -eq 'inbox') { $folder = $store.GetDefaultFolder(6) }
    elseif ($FolderRef -eq 'spam') { $folder = $store.GetDefaultFolder(23) }
    else {
        $entry, $key = $FolderRef.Split('-')
        if ($key -ne $found.Mailbox.Key) { throw 'mail-folder' }
        try { $folder = $found.Item.Session.GetFolderFromID($entry, $store.StoreID) } catch { }
    }
    if (!$folder -or $folder.DefaultItemType -ne 0) { throw 'mail-folder' }
    $back = [string]$found.Item.Parent.EntryID + '-' + $found.Mailbox.Key
    $state = Get-MailState (Move-OutlookMail $found.Item $folder) $found.Mailbox
    $state.back = $back
    return $state
}

function Select-OutlookMailbox($Session, [string]$Address) {
    $allowed = @(Get-AllowedMailboxes $Session -Full)
    $chosen = $allowed | Where-Object { $_.Address -eq $Address } | Select-Object -First 1
    if ($chosen) { return $chosen }
    return $allowed[0]
}

# Writes exactly the message the person approved. An answer to an email stays in its conversation.
function New-OutlookMail($Request) {
    $cc = @($Request.cc | Where-Object { $_ })
    $bcc = @($Request.bcc | Where-Object { $_ })
    $people = @([string]$Request.recipient) + $cc + $bcc
    # One plain address each, so nobody the person didn't approve can slip in.
    if (@($people | Where-Object { [string]$_ -notmatch '^[^\s;,<>"]+@[^\s;,<>"]+$' }).Count) { throw 'mail-recipient' }
    if ($Request.draft) {
        $found = Get-OutlookItem ([string]$Request.draft) -Full
        $mailbox = $found.Mailbox
        $mail = $found.Item
    } elseif ($Request.replyTo) {
        $found = Get-OutlookItem ([string]$Request.replyTo) -Full
        $mailbox = $found.Mailbox
        $mail = $found.Item.Reply()
    } else {
        $mailbox = Select-OutlookMailbox (Open-OutlookSession) ([string]$Request.mailbox)
        $mail = $mailbox.Store.GetDefaultFolder(16).Items.Add(0)
    }
    $mail.BodyFormat = 1
    $mail.To = [string]$Request.recipient
    $mail.CC = $cc -join '; '
    $mail.BCC = $bcc -join '; '
    $mail.Subject = [string]$Request.subject
    $mail.Body = [string]$Request.body -replace '\r?\n', "`r`n"
    Set-SendingAccount $mail $mailbox
    if (!$mail.Recipients.ResolveAll() -or $mail.Recipients.Count -ne $people.Count) { throw 'mail-recipient' }
    return [pscustomobject]@{ Mail = $mail; Mailbox = $mailbox }
}

# PowerShell can't assign this one property the normal way.
function Set-SendingAccount($Mail, $Mailbox) {
    foreach ($account in $Mail.Session.Accounts) {
        if ($account.SmtpAddress -eq $Mailbox.Address) {
            [void]$Mail.GetType().InvokeMember('SendUsingAccount', [Reflection.BindingFlags]::SetProperty, $null, $Mail, @($account))
            return
        }
    }
}

function Save-OutlookDraft($Request) {
    $new = New-OutlookMail $Request
    $new.Mail.Save()
    return @{ ref = [string]$new.Mail.EntryID + '-' + (Get-ShortHash $new.Mail.Parent.StoreID) }
}

function Send-OutlookMail($Request) {
    $new = New-OutlookMail $Request
    $session = $new.Mail.Session
    $outbox = $new.Mailbox.Store.GetDefaultFolder(4)
    $new.Mail.Send()
    # From here on the email has been handed to Outlook, so nothing below may report a failure.
    $waiting = $false
    try {
        $session.SendAndReceive($false)
        for ($try = 0; $try -lt 10 -and $outbox.Items.Count -gt 0; $try++) { Start-Sleep -Seconds 1 }
        $waiting = $outbox.Items.Count -gt 0
    } catch { }
    return @{ sent = $true; waiting = $waiting }
}

# ---------- Outlook calendar ----------

function ConvertTo-LocalTime($Value) {
    if ($Value -is [DateTime]) { return $Value.ToLocalTime() }
    return [DateTimeOffset]::Parse([string]$Value, [Globalization.CultureInfo]::InvariantCulture).LocalDateTime
}

function ConvertTo-Day($Value) {
    if ($Value -is [DateTime]) { return $Value.Date }
    return [DateTime]::ParseExact([string]$Value, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
}

function Get-EventVersion($Item) { return [string]([DateTime]$Item.LastModificationTime).Ticks }

function Get-PersonAddress($Recipient) {
    $address = [string]$Recipient.Address
    if ($address -match '^[^@\s]+@[^@\s]+$') { return $address }
    # People in the same company have an internal address; ask for the normal one.
    try { return [string]$Recipient.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x39FE001F') } catch { return '' }
}

function Get-EventGuests($Item) {
    if ($Item.MeetingStatus -eq 0) { return }
    $answers = @{ 2 = 'tentative'; 3 = 'accepted'; 4 = 'declined' }
    foreach ($person in $Item.Recipients) {
        if ($person.MeetingResponseStatus -eq 1) { continue }
        $answer = $answers[[int]$person.MeetingResponseStatus]
        @{ email = (Get-PersonAddress $person); name = [string]$person.Name; response = $(if ($answer) { $answer } else { 'needsAction' }) }
    }
}

function Get-EventData($Item, $Mailbox, [switch]$Every) {
    $ref = [string]$Item.EntryID + '-' + $Mailbox.Key
    $series = ''
    # Every day of a repeating event has the same id in Outlook, so its start time tells them apart.
    # -Every is the whole series, which has no day of its own.
    if ($Item.IsRecurring -and !$Every) { $series = $ref; $ref += '-' + ([DateTime]$Item.Start).ToString('yyyyMMddHHmm') }
    $notes = [string]$Item.Body
    if ($notes.Length -gt 4000) { $notes = $notes.Substring(0, 4000) }
    # 0 is the person's own event, 1 a meeting they organize, and anything else somebody else's or a cancelled one.
    $status = [int]$Item.MeetingStatus
    $data = @{ ref = $ref; version = (Get-EventVersion $Item); mailbox = $Mailbox.Address; title = [string]$Item.Subject; location = [string]$Item.Location
        notes = $notes.Trim(); repeats = [bool]$Item.IsRecurring; guests = @(Get-EventGuests $Item)
        invited = ($status -gt 1); editable = (!$Every -and ($status -eq 0 -or ($status -eq 1 -and !$Item.IsRecurring)))
        removable = ($status -ne 1 -or !$Item.IsRecurring); series = $series; free = ([int]$Item.BusyStatus -eq 0) }
    if ($status -gt 1) {
        $data.organizer = [string]$Item.Organizer
        $data.response = [string]@{ 2 = 'tentative'; 3 = 'accepted'; 4 = 'declined' }[[int]$Item.ResponseStatus]
    }
    if ($Item.AllDayEvent) {
        $data.date = ([DateTime]$Item.Start).ToString('yyyy-MM-dd')
        $data.endDate = ([DateTime]$Item.End).ToString('yyyy-MM-dd')
    } else {
        $data.dateTime = Get-UtcText $Item.Start
        $data.endDateTime = Get-UtcText $Item.End
    }
    return $data
}

function Get-OutlookEvents($Request) {
    $from = ConvertTo-LocalTime $Request.start
    $until = ConvertTo-LocalTime $Request.end
    $events = [Collections.Generic.List[object]]::new()
    $partial = $false
    foreach ($mailbox in Get-AllowedMailboxes (Open-OutlookSession) -Full) {
        $items = $mailbox.Store.GetDefaultFolder(9).Items
        # Outlook only lists each day of a repeating event when it is sorted by start first.
        $items.Sort('[Start]')
        $items.IncludeRecurrences = $true
        $count = 0
        foreach ($item in $items.Restrict("[Start] < '" + $until.ToString('g') + "' AND [End] > '" + $from.ToString('g') + "'")) {
            if ($item.Class -ne 26) { continue }
            if (++$count -gt 150) { $partial = $true; break }
            $events.Add((Get-EventData $item $mailbox))
        }
    }
    return @{ events = @($events); partial = $partial }
}

# Finds the event, or the one day of a repeating event, and checks that it is still as the person saw it.
function Get-OutlookEvent([string]$Ref, [string]$Version, [switch]$Any) {
    $parts = $Ref.Split('-')
    $found = Get-OutlookItem ($parts[0] + '-' + $parts[1]) -Full -Class 26
    $item = $found.Item
    $every = $false
    if ($parts.Count -gt 2) {
        $start = [DateTime]::ParseExact($parts[2], 'yyyyMMddHHmm', [Globalization.CultureInfo]::InvariantCulture)
        try { $item = $item.GetRecurrencePattern().GetOccurrence($start) } catch { throw 'mail-repeats' }
    } else { $every = [bool]$item.IsRecurring }
    if (!$Any -and (Get-EventVersion $item) -ne $Version) { throw 'mail-changed' }
    return [pscustomobject]@{ Item = $item; Mailbox = $found.Mailbox; Every = $every }
}

function Save-OutlookEvent($Request) {
    $event = $Request.event
    if ($event.ref) {
        $found = Get-OutlookEvent ([string]$event.ref) ([string]$event.version)
        $item = $found.Item
        $mailbox = $found.Mailbox
        if ($found.Every) { throw 'mail-repeats' }
        if ($item.MeetingStatus -gt 1) { throw 'mail-invited' }
        if ($item.MeetingStatus -eq 1 -and $item.IsRecurring) { throw 'mail-meeting' }
    } else {
        $mailbox = Select-OutlookMailbox (Open-OutlookSession) ([string]$Request.mailbox)
        $item = $mailbox.Store.GetDefaultFolder(9).Items.Add(1)
    }
    if (!$Request.move) {
        $item.Subject = [string]$event.title
        $item.Location = [string]$event.location
        # Writing the notes drops their formatting, so leave them alone unless they changed.
        $notes = [string]$event.notes -replace '\r?\n', "`r`n"
        if (([string]$item.Body).Trim() -ne $notes.Trim()) { $item.Body = $notes }
    }
    if ($event.date) {
        $item.AllDayEvent = $true
        $item.Start = ConvertTo-Day $event.date
        $item.End = ConvertTo-Day $event.endDate
    } else {
        $item.AllDayEvent = $false
        $item.Start = ConvertTo-LocalTime $event.dateTime
        $item.End = ConvertTo-LocalTime $event.endDateTime
    }
    # Left out means "leave the guests as they are".
    if ($null -ne $event.guests) { Set-EventGuests $item @($event.guests | Where-Object { $_ }) $mailbox }
    # Guests get the invitation or the update, but only when the person approved that in Bob.
    $guests = $item.MeetingStatus -eq 1 -and @(Get-EventGuests $item).Count -gt 0
    if ($guests -and !$event.notify) { throw 'mail-guests' }
    $item.Save()
    $data = Get-EventData $item $mailbox
    if ($guests) { $item.Send() }
    return @{ event = $data }
}

function Set-EventGuests($Item, [string[]]$Guests, $Mailbox) {
    if (@($Guests | Where-Object { $_ -notmatch '^[^\s;,<>"]+@[^\s;,<>"]+$' }).Count) { throw 'mail-recipient' }
    if ($Item.MeetingStatus -eq 0 -and !$Guests.Count) { return }
    if ($Item.IsRecurring) { throw 'mail-meeting' }
    $before = @(Get-EventGuests $Item | ForEach-Object { $_.email })
    # Taking someone off needs a cancellation just for them, which only Outlook's own window sends.
    if (@($before | Where-Object { $Guests -notcontains $_ }).Count) { throw 'mail-meeting' }
    $Item.MeetingStatus = 1
    foreach ($guest in $Guests) { if ($before -notcontains $guest) { [void]$Item.Recipients.Add($guest) } }
    if (!$Item.Recipients.ResolveAll()) { throw 'mail-recipient' }
    Set-SendingAccount $Item $Mailbox
}

function Remove-OutlookEvent([string]$Ref, [string]$Version, [bool]$Notify) {
    $item = (Get-OutlookEvent $Ref $Version).Item
    if ($item.MeetingStatus -eq 1 -and $item.IsRecurring) { throw 'mail-meeting' }
    if ($item.MeetingStatus -eq 1 -and @(Get-EventGuests $item).Count -gt 0) {
        if (!$Notify) { throw 'mail-guests' }
        # Tells the guests it is cancelled.
        $item.MeetingStatus = 5
        $item.Send()
    }
    $item.Delete()
    return @{ deleted = $true }
}

function Send-EventAnswer([string]$Ref, [string]$Answer) {
    $found = Get-OutlookEvent $Ref '' -Any
    if ($found.Item.MeetingStatus -ne 3) { throw 'mail-notinvited' }
    $reply = $found.Item.Respond(@{ tentative = 2; accepted = 3; declined = 4 }[$Answer], $true, $false)
    if ($reply) { $reply.Send() }
    return @{ sent = $true }
}

# A change is only ever tried once. If the helper stopped halfway through, Bob says so instead of doing it twice.
function Invoke-Change([string]$JobId, [scriptblock]$Work) {
    if ((Test-Path -LiteralPath $changePath) -and @(Get-Content -LiteralPath $changePath) -contains $JobId) { throw 'mail-unsure' }
    Set-Content -LiteralPath $changePath -Value $JobId
    return & $Work
}

# Remember the connection (encrypted for this Windows user) so reopening the helper reconnects without a new code.
$saveDir = Join-Path $env:LOCALAPPDATA 'Bob'
$savePath = Join-Path $saveDir ('connection-' + ([uri]$Server).Host + '-' + ([uri]$Server).Port + '.txt')
$filesConsentPath = Join-Path $saveDir ('files-' + ([uri]$Server).Host + '-' + ([uri]$Server).Port + '.txt')
$consentPath = Join-Path $saveDir ('outlook-' + ([uri]$Server).Host + '-' + ([uri]$Server).Port + '.txt')
$changePath = Join-Path $saveDir ('last-change-' + ([uri]$Server).Host + '-' + ([uri]$Server).Port + '.txt')

# ---------- Running in the background ----------
# Always at the normal permission level, never as administrator: Outlook refuses programs that run at another level.

$scriptPath = Join-Path $saveDir 'BobCompanion.ps1'
$logPath = Join-Path $saveDir 'helper-log.txt'
$tray = [hashtable]::Synchronized(@{ text = 'Bob helper: starting'; server = $Server; log = $logPath; shortcut = $null })
$lastProblem = ''

# What went wrong, for the person or whoever helps them. Never what is in a file or an email.
function Write-Problem([string]$Message) {
    Write-Warning $Message
    if (!$Background -or $Message -eq $script:lastProblem) { return }
    $script:lastProblem = $Message
    try {
        if ((Test-Path -LiteralPath $logPath) -and (Get-Item -LiteralPath $logPath).Length -gt 100KB) { Remove-Item -LiteralPath $logPath }
        Add-Content -LiteralPath $logPath -Value ((Get-Date).ToString('g') + '  ' + $Message)
    } catch { }
}

function Get-StartupShortcut { return Join-Path ([Environment]::GetFolderPath('Startup')) ('Bob helper (' + ([uri]$Server).Host + ').lnk') }

# A shortcut in the person's own Startup folder. It shows up in Task Manager, under Startup apps.
function Install-Startup {
    $path = Get-StartupShortcut
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
    $shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\conhost.exe'
    $shortcut.Arguments = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $scriptPath + '" -Server ' + $Server + ' -Defaults -Background'
    $shortcut.WindowStyle = 7
    $shortcut.Description = 'Lets Bob find files and Outlook email on this computer'
    $shortcut.Save()
    return $path
}

function Remove-Startup { Remove-Item -LiteralPath (Get-StartupShortcut) -ErrorAction SilentlyContinue }

# Opened through Windows Explorer, so it runs with normal permissions even if this window is an administrator's.
function Start-BackgroundCopy([string]$Shortcut) { Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $Shortcut + '"') }

# Two helpers at once would both answer Bob, so an earlier one for this Bob is stopped.
function Stop-EarlierHelpers {
    try {
        $me = Get-CimInstance Win32_Process -Filter "ProcessId = $PID"
        Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" | Where-Object {
            $_.ProcessId -ne $PID -and $_.SessionId -eq $me.SessionId -and $_.CreationDate -lt $me.CreationDate -and
            $_.CommandLine -like '*BobCompanion.ps1*' -and $_.CommandLine -like ('*' + $Server + '*') -and $_.CommandLine -notlike '*-Install*'
        } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    } catch { Write-Problem ('Could not check for an earlier helper: ' + $_.Exception.Message) }
}

# Gets the current helper from the person's own Bob, as the setup file does. Says whether it changed.
function Update-Helper {
    $new = $scriptPath + '.new'
    try {
        Invoke-WebRequest -UseBasicParsing -Uri ($Server + '/BobCompanion.ps1') -OutFile $new -TimeoutSec 20 -MaximumRedirection 0
        $problems = $null
        [Management.Automation.Language.Parser]::ParseFile($new, [ref]$null, [ref]$problems) | Out-Null
        if ($problems.Count -or (Get-Content -LiteralPath $new -Raw) -notlike '*$helperVersion = *') { return $false }
        if ((Get-FileHash -LiteralPath $new).Hash -eq (Get-FileHash -LiteralPath $scriptPath).Hash) { return $false }
        Move-Item -LiteralPath $new -Destination $scriptPath -Force
        return $true
    } catch { return $false }
    finally { Remove-Item -LiteralPath $new -ErrorAction SilentlyContinue }
}

function Show-Notice([string]$Message) {
    [void](New-Object -ComObject WScript.Shell).Popup($Message, 60, 'Bob', 64 + 4096)
}

# The icon by the clock runs on its own thread, so Stop works even while the helper is busy.
function Start-TrayIcon {
    $space = [RunspaceFactory]::CreateRunspace()
    $space.ApartmentState = 'STA'
    $space.ThreadOptions = 'ReuseThread'
    $space.Open()
    $space.SessionStateProxy.SetVariable('tray', $tray)
    $shell = [PowerShell]::Create()
    $shell.Runspace = $space
    [void]$shell.AddScript({
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        # Bob's app icon, a 32 by 32 PNG (public/favicon.svg at that size).
        $png = [Convert]::FromBase64String('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAD8klEQVR4AcRWWUxTWxRd50IvzxYKSp/Svvj0QfPy8h7J++iHE0iC/vgniSb6ocY4E7/UGiNqTCSEhGriFw4/jnGIA/jlB46J0RCNJpIYhxKN0lYoiFApvR2O+xwFOtwSVFpO7r7n9Ax7rb3P3rtXQVLTZtnnh632HZq17LRmtd+dFLGVnZI6SXcSHEYJcMsca8hadh05eMgZDoOxtWComhQBWyd1km6BwW02ywgRSYCs3RxWc18wxpaPLGSqFxhhbnwRspWtEhgKB3mBYR3ACpGtxmBhwHYBp0Rs9t0AW4isN7ZIs5ZuFR6Qrsg6vgBkylaKAT5XjKdEOC8hApm5+4daEOeHBvCI+hjn+vYxVkQEMCnteTiE0wS4qs+LGV43qvxdWN/fjcXUL+ntQlc0ooeT99MEhmIx3AgGsJ1A/vn4Fo6e99hE42vDXxBIsviBNoy9A349ApSCutP6k09I0ZHAJywlq4p8nVjxyYcTZHWnvnUJSq4S2WgSMbFhXA90k+KzBLCWgGwEuMD/AXsGenGf7lUc/hHRaPPwRAm4I2Gs7vPh7+532EBuvUjs/eRy0vFTz5ycXKw3mmFSUu1NmfGR1VVk6dXhAIZ0GE+EwWJ1GvblT8fl6SXoKfkLr2fNxfGimbpHUwg00R13x6K6m/Um/81VsYGsc5ktaP99NjSbHW2WP3DAXIzl0/JRqOToHRudSyFwOxSEyWRCXV0dqqurRzeKQTG5cFmeEfsLZuBmsQ0D1lI8m/knmsk6hzEfVwpNMkBFkAop8Lihet5I2fN5glnQT9ZXVFSgvr4ejY2NAhe78ovwlKzzlpSilYAFgWoi8hsb4+/SvmDlhbP4f8tGGaQiUEMYK0DBNNc5pkFCASpjaGtrQ3NzMxoaGuTsQrrT/wx5cpzuFQwEUFNTA5fLhfLy8nTbUuZTCCj0BRKNRlFbW4uWlhZ5IJSGvVz8/jKazWhtbUVlZSU6OjrQ1NQETueEaJoG1VzwfWdip8T/FJt5nNtG1q5QGh4a7MN48qTPD4fDgfb2dnnM6XSCMSZFVVU86O3B0UA/ko1JILCDyqVeVRMpOR64WPNS7EjkNK/H9F/hJP3bqK7Eb0kg8Coi6lX88uSPAzyWoDSBwDFKJxHhmZKDlL6HCy3pCczOMcgczxSBvURAYMQzSPBA/EK2xvRNyF9mCywZhzLupcKAZ5iiJrAVFuUnpwgfLIbjiuFj5y2AX8o+CX7J4HPfkUFoAJxUAAezRoJjUGISoCTAPO73BjZUSqX4W/GnhYw9HOcElsAUGJKAGDCPx5/nddewCF/EYlx45Bx55d6vyrfz/Azj2IlYdJ7qfbNGYAlMIV8BAAD//5qFtisAAAAGSURBVAMASiUFmYjpiJkAAAAASUVORK5CYII=')
        $picture = New-Object Drawing.Bitmap (New-Object IO.MemoryStream (, $png))
        $icon = New-Object Windows.Forms.NotifyIcon
        $icon.Icon = [Drawing.Icon]::FromHandle($picture.GetHicon())
        $icon.Text = $tray.text
        $menu = New-Object Windows.Forms.ContextMenuStrip
        $open = $menu.Items.Add('Open Bob')
        $open.add_Click({ Start-Process $tray.server })
        $problems = $menu.Items.Add('Show recent problems')
        $problems.add_Click({
            if (Test-Path -LiteralPath $tray.log) { Start-Process notepad.exe -ArgumentList ('"' + $tray.log + '"') }
            else { [void][Windows.Forms.MessageBox]::Show('No problems so far.', 'Bob') }
        })
        [void]$menu.Items.Add('-')
        $stop = $menu.Items.Add('Stop until I next sign in to Windows')
        $stop.add_Click({ $icon.Visible = $false; [Environment]::Exit(0) })
        $off = $menu.Items.Add('Stop and don''t start by itself again')
        $off.add_Click({
            if ($tray.shortcut) { Remove-Item -LiteralPath $tray.shortcut -ErrorAction SilentlyContinue }
            $icon.Visible = $false
            [Environment]::Exit(0)
        })
        $icon.ContextMenuStrip = $menu
        $icon.Visible = $true
        $icon.ShowBalloonTip(8000, 'Bob is running', 'Bob can now find things on this computer. Right-click the red stapler by the clock to stop it.', 'Info')
        $timer = New-Object Windows.Forms.Timer
        $timer.Interval = 2000
        $timer.add_Tick({ if ($icon.Text -ne $tray.text) { $icon.Text = $tray.text } })
        $timer.Start()
        [Windows.Forms.Application]::Run()
    })
    [void]$shell.BeginInvoke()
}

if ($Background) {
    $tray.shortcut = Get-StartupShortcut
    if (Update-Helper) {
        Start-BackgroundCopy $tray.shortcut
        exit 0
    }
    Stop-EarlierHelpers
    Start-TrayIcon
}

$token = $null
if (Test-Path -LiteralPath $savePath) {
    try {
        $secure = ConvertTo-SecureString (Get-Content -LiteralPath $savePath -Raw).Trim()
        $saved = [Net.NetworkCredential]::new('', $secure).Password
        # No internet yet (as right after Windows starts) is fine: keep the connection and try again below.
        $token = $saved
        Invoke-Bob '/device/poll' @{ version = $helperVersion } @{ Authorization = 'Bearer ' + $saved } | Out-Null
        Write-Host 'Reconnected to Bob.'
    } catch {
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) {
            Remove-Item -LiteralPath $savePath -ErrorAction SilentlyContinue
            Remove-FileAccess
            $token = $null
        }
    }
}
if (!$token -and $Background) {
    Remove-Startup
    Show-Notice 'Bob is no longer connected to this computer. To connect it again, open Bob, then Tools, Connections, Set up my computer.'
    [Environment]::Exit(0)
}
if (!$token) {
    if (!$Code) { $Code = Read-Host 'Paste the pairing code from Bob' }
    try {
        $pair = Invoke-Bob '/device/pair' @{ code = $Code; name = $env:COMPUTERNAME; version = $helperVersion }
    } catch {
        Write-Host ''
        Write-Host 'This setup file is too old to use.' -ForegroundColor Yellow
        Write-Host 'Go back to Bob, click "Download the helper" again, and open the new file.' -ForegroundColor Yellow
        Write-Host ''
        throw
    }
    $token = $pair.token
    try {
        New-Item -ItemType Directory -Force -Path $saveDir | Out-Null
        ConvertTo-SecureString $token -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $savePath
    } catch { Write-Warning 'Bob could not remember this connection, so you may need a new setup file next time.' }
}
$headers = @{ Authorization = 'Bearer ' + $token }
Write-Host ''
Write-Host 'All set! Bob is connected to this computer.' -ForegroundColor Green
Write-Host ('Connected. Bob can search: ' + (($roots | ForEach-Object { $_.FullName }) -join ', '))
if ($Install) {
    try {
        # Also here, because only an administrator's window can stop a helper that was started as administrator.
        Stop-EarlierHelpers
        Start-BackgroundCopy (Install-Startup)
        Write-Host ''
        Write-Host 'Bob now runs in the background and starts by itself when you sign in to Windows.' -ForegroundColor Green
        Write-Host 'Look for the red stapler by the clock. Right-click it to stop Bob. You can close this window.'
        Start-Sleep -Seconds 6
        exit 0
    } catch { Write-Warning ('Bob could not set itself up to run in the background, so it runs in this window instead. ' + $_.Exception.Message) }
}
Write-Host 'Leave this window open. Press Ctrl+C to stop.'
$lastResult = $null
while ($true) {
    try {
        $response = Invoke-Bob '/device/poll' @{ version = $helperVersion; files = $(if (Test-FileAccess) { 'all' } else { 'usual' }) } $headers
        $tray.text = 'Bob helper: connected'
        if ($response.job) {
            $job = $response.job
            if (!$lastResult -or $lastResult.id -ne $job.id) {
                $lastResult = @{ id = $job.id }
                try {
                    if ($job.action -eq 'open-folder') {
                        $sharedFolder = Get-Item -LiteralPath $root.FullName
                        if (!$sharedFolder.PSIsContainer -or (Test-Link $sharedFolder)) {
                            throw 'The shared folder no longer exists or is now a folder link.'
                        }
                        Invoke-Item -LiteralPath $sharedFolder.FullName
                        $lastResult.opened = $true
                    } elseif ($job.action -eq 'open') {
                        Open-SelectedFile $job.fileId
                        $lastResult.opened = $true
                    } elseif ($job.action -eq 'search') {
                        foreach ($id in @($selections.Keys)) {
                            if ($selections[$id].expires -lt [DateTime]::UtcNow) { $selections.Remove($id) }
                        }
                        $seconds = if ($job.seconds) { [int]$job.seconds } else { 40 }
                        $search = Search-LocalFiles @($job.terms) @($job.kinds) $job.since $job.until $seconds
                        $lastResult.partial = $search.Partial
                        $lastResult.files = @(foreach ($row in $search.Rows) {
                            $file = $row.File
                            $id = [Guid]::NewGuid().ToString()
                            $selections[$id] = @{ path = $file.FullName; expires = [DateTime]::UtcNow.AddMinutes(30) }
                            $preview = $row.Preview
                            if (!$preview -and @('.txt', '.md', '.docx') -contains $file.Extension.ToLowerInvariant()) { $preview = Get-Preview $file }
                            $preview = ($preview -replace '\s+', ' ').Trim()
                            if ($preview.Length -gt 300) { $preview = $preview.Substring(0, 300) }
                            @{ id = $id; name = $file.Name; folder = (Get-Place $file.Directory); modified = $file.LastWriteTimeUtc.ToString('o'); preview = $preview; size = [int64]$file.Length }
                        })
                    } elseif ($job.action -match '^files?-') {
                        Invoke-FileJob $job $lastResult
                    } elseif ($job.action -eq 'mail-connect') {
                        $lastResult.addresses = @(Connect-Outlook ([string]$job.mail.person))
                    } elseif ($job.action -eq 'mail-search') {
                        $lastResult.mail = Invoke-Outlook { Find-OutlookMail $job.mail }
                    } elseif ($job.action -eq 'mail-read') {
                        $lastResult.mail = Invoke-Outlook { Read-OutlookMail ([string]$job.mail.ref) }
                    } elseif ($job.action -eq 'mail-peek') {
                        $lastResult.mail = Invoke-Outlook { Get-MailTitles @($job.mail.refs) }
                    } elseif ($job.action -eq 'mail-open') {
                        Invoke-Outlook { Show-OutlookMail ([string]$job.mail.ref) }
                        $lastResult.opened = $true
                    } elseif ($job.action -eq 'mail-calendar') {
                        $lastResult.mail = Invoke-Outlook { Get-OutlookEvents $job.mail }
                    } elseif ($job.action -eq 'mail-event-get') {
                        $lastResult.mail = Invoke-Outlook {
                            $found = Get-OutlookEvent ([string]$job.mail.ref) '' -Any
                            @{ event = (Get-EventData $found.Item $found.Mailbox -Every:$found.Every) }
                        }
                    } elseif ($job.action -eq 'mail-folders') {
                        $lastResult.mail = Invoke-Outlook { Get-OutlookFolders }
                    } elseif (@('mail-modify', 'mail-trash', 'mail-restore', 'mail-draft', 'mail-send', 'mail-event-save', 'mail-event-delete', 'mail-move', 'mail-event-answer') -contains $job.action) {
                        # Make sure Outlook answers before starting, because the change itself is not repeated.
                        [void](Invoke-Outlook { Get-AllowedMailboxes (Open-OutlookSession) -Full })
                        $lastResult.mail = Invoke-Change $job.id {
                            switch ($job.action) {
                                'mail-modify' { Set-OutlookMail ([string]$job.mail.ref) @($job.mail.add) @($job.mail.remove) }
                                'mail-trash' { Remove-OutlookMail ([string]$job.mail.ref) }
                                'mail-restore' { Restore-OutlookMail ([string]$job.mail.ref) }
                                'mail-move' { Move-OutlookMailTo ([string]$job.mail.ref) ([string]$job.mail.folder) }
                                'mail-event-answer' { Send-EventAnswer ([string]$job.mail.ref) ([string]$job.mail.answer) }
                                'mail-draft' { Save-OutlookDraft $job.mail }
                                'mail-send' { Send-OutlookMail $job.mail }
                                'mail-event-save' { Save-OutlookEvent $job.mail }
                                'mail-event-delete' { Remove-OutlookEvent ([string]$job.mail.ref) ([string]$job.mail.version) ([bool]$job.mail.notify) }
                            }
                        }
                    } elseif ($job.action -eq 'mail-forget') {
                        Remove-Item -LiteralPath $consentPath -ErrorAction SilentlyContinue
                    } elseif ($job.action -eq 'find') {
                        foreach ($id in @($selections.Keys)) {
                            if ($selections[$id].expires -lt [DateTime]::UtcNow) { $selections.Remove($id) }
                        }
                        $lastResult.files = @(foreach ($file in Find-LocalFiles $job.keyword $job.recent $false) {
                            $id = [Guid]::NewGuid().ToString()
                            $selections[$id] = @{ path = $file.FullName; expires = [DateTime]::UtcNow.AddMinutes(30) }
                            $folder = $file.DirectoryName.Substring((Get-RootFor $file).FullName.Length).TrimStart('\')
                            @{ id = $id; name = $file.Name; folder = $folder; modified = $file.LastWriteTimeUtc.ToString('o') }
                        })
                    } else {
                        $file = Find-LocalFiles $job.keyword '' $true | Select-Object -First 1
                        if ($file) {
                            $lastResult.name = $file.Name
                            $lastResult.modified = $file.LastWriteTimeUtc.ToString('o')
                        }
                    }
                } catch {
                    Write-Problem $_.Exception.Message
                    $lastResult.error = $true
                    if ($job.action -match '^files?-') { $lastResult.reason = Get-FileReason $_ }
                    if ($job.action -like 'mail-*') {
                        $lastResult.reason = Get-OutlookReason $_
                        if ($lastResult.reason -ne $_.Exception.Message) {
                            $lastResult.detail = $_.Exception.GetBaseException().Message + ' (' + (Get-ErrorNumber $_) + ', line ' + $_.InvocationInfo.ScriptLineNumber + ')'
                            Write-Problem $lastResult.detail
                        }
                    }
                }
                if ($job.action -like 'mail-*') {
                    # Let go of Outlook so it can close normally.
                    [GC]::Collect()
                    [GC]::WaitForPendingFinalizers()
                }
            }
            Invoke-Bob '/device/result' $lastResult $headers $(if ($lastResult.data) { 60 } else { 8 }) | Out-Null
        }
    } catch {
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) {
            Remove-Item -LiteralPath $savePath -ErrorAction SilentlyContinue
            Remove-FileAccess
            Write-Problem 'Bob disconnected this companion. Run the script again to pair it.'
            if ($Background) {
                Remove-Startup
                [Environment]::Exit(0)
            }
            break
        }
        $tray.text = 'Bob helper: can''t reach Bob, trying again'
        Write-Problem ('Could not reach Bob or submit a search result: ' + $_.Exception.Message)
    }
    Start-Sleep -Seconds 2
}
