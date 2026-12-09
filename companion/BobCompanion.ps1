param(
    [string]$Server = 'http://localhost:3210',
    [string]$Folder,
    # Set by the one-click setup file Bob downloads, so there is nothing to type.
    [string]$Code,
    [switch]$Defaults
)

$ErrorActionPreference = 'Stop'
$Server = $Server.TrimEnd('/')
$uri = [Uri]$Server
if (!$uri.IsAbsoluteUri -or $uri.AbsolutePath -ne '/' -or $uri.Query -or $uri.Fragment -or $uri.UserInfo -or
    ($uri.Scheme -ne 'https' -and ($uri.Scheme -ne 'http' -or !$uri.IsLoopback))) {
    throw 'Use an HTTPS Bob address or a localhost HTTP address.'
}
function Get-SafeFolder([string]$Path) {
    $item = Get-Item -LiteralPath $Path
    if (!$item.PSIsContainer -or $item.PSProvider.Name -ne 'FileSystem' -or
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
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

function Invoke-Bob([string]$Path, [hashtable]$Data, [hashtable]$Headers = @{}) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($Data | ConvertTo-Json -Compress))
    Invoke-RestMethod -Uri ($Server + $Path) -Method Post -Headers $Headers -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 8 -MaximumRedirection 0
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
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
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

function Get-RootFor([IO.FileSystemInfo]$Item) {
    foreach ($candidate in $roots) {
        if ($Item.FullName.StartsWith($candidate.FullName.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { return $candidate }
    }
    return $null
}

function Get-Preview([IO.FileInfo]$File) {
    try {
        if ($File.Length -gt 5MB) { return '' }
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
function Search-LocalFiles([string[]]$Terms, [string[]]$Kinds, [string]$Since, [string]$Until) {
    $allowed = $extensions
    if ($Kinds -and $Kinds.Count -gt 0) {
        $allowed = @(foreach ($kind in $Kinds) { if ($categories.ContainsKey($kind)) { $categories[$kind] } })
    }
    $after = if ($Since) { [DateTime]::Parse($Since).ToUniversalTime() } else { [DateTime]::MinValue }
    $before = if ($Until) { [DateTime]::Parse($Until).ToUniversalTime() } else { [DateTime]::MaxValue }
    $words = @($Terms | Where-Object { $_ })
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $found = [Collections.Generic.List[object]]::new()
    $reads = 0
    foreach ($start in $roots) {
        $folders = [Collections.Generic.Stack[string]]::new()
        $folders.Push($start.FullName)
        while ($folders.Count -gt 0) {
            if ($clock.Elapsed.TotalSeconds -gt 40) { break }
            $items = @()
            try { $items = Get-ChildItem -LiteralPath ($folders.Pop()) -Force:$false -ErrorAction Stop } catch { continue }
            foreach ($item in $items) {
                if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
                if ($item.Attributes -band [IO.FileAttributes]::Hidden) { continue }
                if ($item.PSIsContainer) {
                    if (@('node_modules', '.git', 'AppData') -notcontains $item.Name) { $folders.Push($item.FullName) }
                    continue
                }
                if ($allowed -notcontains $item.Extension.ToLowerInvariant() -or $item.Name.StartsWith('~$')) { continue }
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
    return @($found | Sort-Object @{ Expression = 'Score'; Descending = $true }, @{ Expression = { $_.File.LastWriteTimeUtc }; Descending = $true } | Select-Object -First 12)
}

function Open-SelectedFile([string]$Id) {
    $entry = $selections[$Id]
    if (!$entry -or $entry.expires -lt [DateTime]::UtcNow) { throw 'Search for that file again.' }
    $current = Get-Item -LiteralPath $entry.path
    if ($current.PSIsContainer -or $extensions -notcontains $current.Extension) { throw 'File is no longer supported.' }
    $target = $current.FullName
    $allowedRoot = Get-RootFor $current
    if (!$allowedRoot) { throw 'File is outside the folders Bob can search.' }
    while ($current) {
        if ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Folder links cannot be opened.' }
        if ($current.FullName -eq $allowedRoot.FullName) {
            Invoke-Item -LiteralPath $target
            return
        }
        $parent = Split-Path -LiteralPath $current.FullName
        if (!$parent -or $parent -eq $current.FullName) { break }
        $current = Get-Item -LiteralPath $parent
    }
    throw 'File is outside the folders Bob can search.'
}

# Remember the connection (encrypted for this Windows user) so reopening the helper reconnects without a new code.
$saveDir = Join-Path $env:LOCALAPPDATA 'Bob'
$savePath = Join-Path $saveDir ('connection-' + ([uri]$Server).Host + '-' + ([uri]$Server).Port + '.txt')
$token = $null
if (Test-Path -LiteralPath $savePath) {
    try {
        $secure = ConvertTo-SecureString (Get-Content -LiteralPath $savePath -Raw).Trim()
        $saved = [Net.NetworkCredential]::new('', $secure).Password
        Invoke-Bob '/device/poll' @{} @{ Authorization = 'Bearer ' + $saved } | Out-Null
        $token = $saved
        Write-Host 'Reconnected to Bob.'
    } catch {
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) {
            Remove-Item -LiteralPath $savePath -ErrorAction SilentlyContinue
        }
    }
}
if (!$token) {
    if (!$Code) { $Code = Read-Host 'Paste the pairing code from Bob' }
    try {
        $pair = Invoke-Bob '/device/pair' @{ code = $Code; name = $env:COMPUTERNAME; version = 4 }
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
Write-Host 'Leave this window open. Press Ctrl+C to stop.'
$lastResult = $null
while ($true) {
    try {
        $response = Invoke-Bob '/device/poll' @{} $headers
        if ($response.job) {
            $job = $response.job
            if (!$lastResult -or $lastResult.id -ne $job.id) {
                $lastResult = @{ id = $job.id }
                try {
                    if ($job.action -eq 'open-folder') {
                        $sharedFolder = Get-Item -LiteralPath $root.FullName
                        if (!$sharedFolder.PSIsContainer -or ($sharedFolder.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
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
                        $lastResult.files = @(foreach ($row in Search-LocalFiles @($job.terms) @($job.kinds) $job.since $job.until) {
                            $file = $row.File
                            $id = [Guid]::NewGuid().ToString()
                            $selections[$id] = @{ path = $file.FullName; expires = [DateTime]::UtcNow.AddMinutes(30) }
                            $baseFolder = Get-RootFor $file
                            $relative = $file.DirectoryName.Substring($baseFolder.FullName.Length).TrimStart('\')
                            $place = $baseFolder.Name + $(if ($relative) { ' › ' + ($relative -replace '\\', ' › ') } else { '' })
                            $preview = $row.Preview
                            if (!$preview -and @('.txt', '.md', '.docx') -contains $file.Extension.ToLowerInvariant()) { $preview = Get-Preview $file }
                            $preview = ($preview -replace '\s+', ' ').Trim()
                            if ($preview.Length -gt 300) { $preview = $preview.Substring(0, 300) }
                            @{ id = $id; name = $file.Name; folder = $place; modified = $file.LastWriteTimeUtc.ToString('o'); preview = $preview; size = [int64]$file.Length }
                        })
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
                    Write-Warning $_.Exception.Message
                    $lastResult.error = $true
                }
            }
            Invoke-Bob '/device/result' $lastResult $headers | Out-Null
        }
    } catch {
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) {
            Remove-Item -LiteralPath $savePath -ErrorAction SilentlyContinue
            Write-Warning 'Bob disconnected this companion. Run the script again to pair it.'
            break
        }
        Write-Warning ('Could not reach Bob or submit a search result: ' + $_.Exception.Message)
    }
    Start-Sleep -Seconds 2
}
