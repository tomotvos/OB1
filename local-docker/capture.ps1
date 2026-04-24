# capture.ps1 — Send a thought to the local Open Brain MCP server
#
# Usage:
#   .\capture.ps1 "Your thought here"
#   .\capture.ps1                        # reads from clipboard if no argument
#
# Required environment variable:
#   OPEN_BRAIN_KEY — your MCP access key (set in your PowerShell profile or system env)

param(
    [Parameter(Position=0)]
    [string]$Content
)

$key = $env:OPEN_BRAIN_KEY
if (-not $key) {
    Write-Error "OPEN_BRAIN_KEY environment variable is not set."
    exit 1
}

if (-not $Content) {
    $Content = Get-Clipboard
}

if (-not $Content -or $Content.Trim() -eq "") {
    Write-Error "No content to capture. Pass a string or copy something to the clipboard first."
    exit 1
}

$body = @{
    jsonrpc = "2.0"
    id      = 1
    method  = "tools/call"
    params  = @{
        name      = "capture_thought"
        arguments = @{ content = $Content.Trim() }
    }
} | ConvertTo-Json -Depth 5

try {
    $response = Invoke-WebRequest `
        -Uri "http://localhost:3000/mcp" `
        -Method POST `
        -ContentType "application/json" `
        -Headers @{ "x-brain-key" = $key; "Accept" = "application/json, text/event-stream" } `
        -Body $body

    # StreamableHTTP returns SSE: lines like "data: {...}"
    $dataLine = ([System.Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()) -split "`n") | Where-Object { $_ -match "^data: " } | Select-Object -First 1
    $json = ($dataLine -replace "^data: ", "") | ConvertFrom-Json
    $text = $json.result.content[0].text

    if ($json.result.isError) {
        Write-Error "Brain error: $text"
        exit 1
    }
    Write-Host "Captured: $text"
} catch {
    Write-Error "Failed to capture: $_"
    exit 1
}
