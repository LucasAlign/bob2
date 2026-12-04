param(
    [string]$Server = 'http://localhost:3210',
    [string]$Folder
)

$ErrorActionPreference = 'Stop'
$Server = $Server.TrimEnd('/')
$uri = [Uri]$Server
if (!$uri.IsAbsoluteUri -or $uri.AbsolutePath -ne '/' -or $uri.Query -or $uri.Fragment -or $uri.UserInfo -or
    ($uri.Scheme -ne 'https' -and ($uri.Scheme -ne 'http' -or !$uri.IsLoopback))) {
    throw 'Use an HTTPS Bob address or a localhost HTTP address.'
}
if (!$Folder) { $Folder = (Read-Host 'Path to the folder Bob can search').Trim('"') }
$root = Get-Item -LiteralPath $Folder
if (!$root.PSIsContainer -or $root.PSProvider.Name -ne 'FileSystem' -or
    ($root.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Choose an existing local folder that is not a shortcut or junction.'
}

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
    $folders.Push($root.FullName)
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

function Open-SelectedFile([string]$Id) {
    $entry = $selections[$Id]
    if (!$entry -or $entry.expires -lt [DateTime]::UtcNow) { throw 'Search for that file again.' }
    $current = Get-Item -LiteralPath $entry.path
    if ($current.PSIsContainer -or $extensions -notcontains $current.Extension) { throw 'File is no longer supported.' }
    $target = $current.FullName
    while ($current) {
        if ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Folder links cannot be opened.' }
        if ($current.FullName -eq $root.FullName) {
            Invoke-Item -LiteralPath $target
            return
        }
        $parent = Split-Path -LiteralPath $current.FullName
        if (!$parent -or $parent -eq $current.FullName) { break }
        $current = Get-Item -LiteralPath $parent
    }
    throw 'File is outside the shared folder.'
}

$code = Read-Host 'Paste the pairing code from Bob'
$pair = Invoke-Bob '/device/pair' @{ code = $code; name = $env:COMPUTERNAME; version = 3 }
$headers = @{ Authorization = 'Bearer ' + $pair.token }
Write-Host ('Connected. Bob can search: ' + $root.FullName)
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
                    } elseif ($job.action -eq 'find') {
                        foreach ($id in @($selections.Keys)) {
                            if ($selections[$id].expires -lt [DateTime]::UtcNow) { $selections.Remove($id) }
                        }
                        $lastResult.files = @(foreach ($file in Find-LocalFiles $job.keyword $job.recent $false) {
                            $id = [Guid]::NewGuid().ToString()
                            $selections[$id] = @{ path = $file.FullName; expires = [DateTime]::UtcNow.AddMinutes(30) }
                            $folder = $file.DirectoryName.Substring($root.FullName.Length).TrimStart('\')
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
            Write-Warning 'Bob disconnected this companion. Run the script again to pair it.'
            break
        }
        Write-Warning ('Could not reach Bob or submit a search result: ' + $_.Exception.Message)
    }
    Start-Sleep -Seconds 2
}
