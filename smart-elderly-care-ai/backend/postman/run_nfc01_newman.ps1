param(
    [ValidateSet("local", "cloud")]
    [string]$Target = "cloud",
    [switch]$Smoke
)

$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Collection = Join-Path $Dir "SECA_NFC01_Performance.postman_collection.json"
$EnvFile = if ($Target -eq "cloud") {
    Join-Path $Dir "SECA_Cloud_EC2.postman_environment.json"
} else {
    Join-Path $Dir "SECA_Local.postman_environment.json"
}

$nLogin = if ($Smoke) { 2 } else { 100 }
$nCrud = if ($Smoke) { 2 } else { 50 }
$n4g = if ($Smoke) { 2 } else { 30 }

$runs = @(
    @{ Folder = "TC-NFC01-01 Login (100x)"; Count = $nLogin },
    @{ Folder = "TC-NFC01-02 Dashboard Vitals (100x)"; Count = $nLogin },
    @{ Folder = "TC-NFC01-03 Elderly Create & Update (50+50)"; Count = $nCrud },
    @{ Folder = "TC-NFC01-04 Household List & Invite (50+50)"; Count = $nCrud },
    @{ Folder = "TC-NFC01-06 Mobile 4G Check (30x)"; Count = $n4g }
)

foreach ($r in $runs) {
    Write-Host "`n=== Running $($r.Folder) x $($r.Count) ($Target) ===" -ForegroundColor Cyan
    npx -y newman run $Collection -e $EnvFile --folder "$($r.Folder)" -n $r.Count
}
