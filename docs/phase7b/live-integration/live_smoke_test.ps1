# ============================================================================
# live_smoke_test.ps1  --  READ-ONLY live smoke test (Windows PowerShell 5.1+)
# ============================================================================
# Signs in with a REAL Supabase Auth user (password grant against Supabase Auth),
# then calls the local FastAPI backend with the real access token.
#
# * SUPABASE_URL and the PUBLIC SUPABASE_KEY (anon/publishable) are read from
#   backend/.env automatically; neither is printed. The service-role key is
#   never read. A secret/service_role key in SUPABASE_KEY is refused.
# * Prompts ONLY for the email and the password (SecureString, never echoed,
#   logged or written to disk). The access token is never printed.
# * Only GET requests are sent to the backend: no data is modified.
# * Needs: backend running on http://127.0.0.1:8000, migration 002 applied,
#   first admin bootstrapped, backend/.env configured.
#
# Usage (from anywhere):
#   powershell -ExecutionPolicy Bypass -File docs\phase7b\live-integration\live_smoke_test.ps1
# ============================================================================
param(
    [string]$EnvFile = (Join-Path $PSScriptRoot "..\..\..\backend\.env"),
    [string]$ApiBase = "http://127.0.0.1:8000"
)
$ErrorActionPreference = "Stop"

function Read-DotEnvValue([string]$Path, [string]$Name) {
    foreach ($line in [IO.File]::ReadAllLines($Path)) {
        if ($line -match "^\s*$Name\s*=(.*)$") { return $matches[1].Trim().Trim('"').Trim("'") }
    }
    return ""
}

function Get-JwtRole([string]$Jwt) {
    try {
        $p = $Jwt.Split('.')[1].Replace('-', '+').Replace('_', '/')
        switch ($p.Length % 4) { 2 { $p += '==' } 3 { $p += '=' } }
        return ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p)) | ConvertFrom-Json).role
    } catch { return $null }
}

if (-not (Test-Path $EnvFile)) { throw "backend/.env not found at $EnvFile" }
$EnvFile = (Resolve-Path $EnvFile).Path
$ProjectUrl = (Read-DotEnvValue $EnvFile "SUPABASE_URL").TrimEnd("/")
$publicKey = Read-DotEnvValue $EnvFile "SUPABASE_KEY"
if ($ProjectUrl -notmatch '^https://[a-z0-9]+\.supabase\.co$') { throw "SUPABASE_URL in backend/.env is empty or not a https://<ref>.supabase.co URL." }
if (-not $publicKey) { throw "SUPABASE_KEY (public anon/publishable key) is empty in backend/.env." }
if ($publicKey -like "sb_secret_*" -or (Get-JwtRole $publicKey) -eq "service_role") {
    throw "Refusing: SUPABASE_KEY in backend/.env is a SECRET/service_role key. It must be the anon/publishable key."
}
Write-Host "Loaded SUPABASE_URL and public SUPABASE_KEY from $EnvFile (values not shown)."

function ConvertFrom-B64Url([string]$s) {
    $s = $s.Replace('-', '+').Replace('_', '/')
    switch ($s.Length % 4) { 2 { $s += '==' } 3 { $s += '=' } }
    [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s))
}

function Invoke-Api([string]$Path, [hashtable]$Headers) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Method Get -Uri "$ApiBase$Path" -Headers $Headers
        Write-Host ("  {0,-48} -> {1}" -f $Path, $r.StatusCode) -ForegroundColor Green
        return ($r.Content | ConvertFrom-Json)
    } catch {
        $code = $null
        if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
        $detail = $_.ErrorDetails.Message
        Write-Host ("  {0,-48} -> {1} {2}" -f $Path, $code, $detail) -ForegroundColor Yellow
        return $null
    }
}

Write-Host "1. Backend health (no auth)"
$health = Invoke-Api "/health" @{}
if (-not $health) { throw "Backend not reachable at $ApiBase. Start uvicorn from the backend folder first." }
$health | Format-List
if (-not $health.database_configured) {
    throw "Backend reports database_configured=False: it was started before backend/.env was fixed. Stop uvicorn (Ctrl+C) and start it again; .env is read only at startup."
}

Write-Host "2. Negative checks (expect 401)"
Invoke-Api "/api/v1/auth/me" @{} | Out-Null
Invoke-Api "/api/v1/auth/me" @{ Authorization = "Bearer not.a.token" } | Out-Null

Write-Host "3. Real sign-in via Supabase Auth"
$email = (Read-Host "Admin email").Trim()
$secure = Read-Host "Password" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $body = @{ email = $email; password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } | ConvertTo-Json
    try {
        $session = Invoke-RestMethod -Method Post -Uri "$ProjectUrl/auth/v1/token?grant_type=password" `
            -Headers @{ apikey = $publicKey } -ContentType "application/json" -Body $body
    } catch {
        $code = $null
        if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
        throw "Supabase sign-in failed (HTTP $code): $($_.ErrorDetails.Message)"
    }
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    Remove-Variable body -ErrorAction SilentlyContinue
}
$token = $session.access_token
if (-not $token) { throw "Sign-in returned no access token." }

Write-Host "4. Token header / claims (token itself is NOT printed)"
$parts = $token.Split('.')
$hdr = ConvertFrom-B64Url $parts[0] | ConvertFrom-Json
$claims = ConvertFrom-B64Url $parts[1] | ConvertFrom-Json
[pscustomobject]@{ alg = $hdr.alg; kid = $hdr.kid; iss = $claims.iss; aud = $claims.aud; role = $claims.role;
                   expires = [DateTimeOffset]::FromUnixTimeSeconds($claims.exp).LocalDateTime } | Format-List
if ($hdr.alg -ne "ES256") { Write-Warning "Token alg is $($hdr.alg), expected ES256 - sign in again to get a new token." }
if ($claims.iss -ne "$ProjectUrl/auth/v1") { Write-Warning "Issuer mismatch: $($claims.iss)" }
if ($claims.aud -ne "authenticated") { Write-Warning "Audience mismatch: $($claims.aud)" }

$H = @{ Authorization = "Bearer $token" }
Write-Host "5. GET /api/v1/auth/me"
$me = Invoke-Api "/api/v1/auth/me" $H
if ($me) { $me | Select-Object full_name, role, account_status, pod_scope, assigned_pod | Format-List }

if ($me -and $me.role -eq "admin" -and $me.account_status -eq "active") {
    Write-Host "6. Admin read-only endpoints"
    $apps = Invoke-Api "/api/v1/admin/applications?page=1&page_size=5" $H
    if ($apps) {
        "  total={0} scope={1}" -f $apps.total, $apps.scope
        if ($apps.items.Count -gt 0) {
            $id = $apps.items[0].application_id
            Invoke-Api "/api/v1/admin/applications/$id" $H | Select-Object application_ref, status, provisioning | Format-List
            Invoke-Api "/api/v1/admin/applications/$id/provisioning" $H | Format-List
        }
    }
    $users = Invoke-Api "/api/v1/admin/users?summary=true" $H
    if ($users) { "  users total={0}" -f $users.total }
    $pods = Invoke-Api "/api/v1/admin/pods" $H
    if ($pods) { "  pods={0}" -f $pods.items.Count }
} else {
    Write-Host "6. Skipped admin endpoints (caller is not an active admin)."
}
Remove-Variable token, H, session, publicKey -ErrorAction SilentlyContinue
Write-Host "Done (read-only)."
