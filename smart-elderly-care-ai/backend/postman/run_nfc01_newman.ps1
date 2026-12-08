# Script PowerShell chạy bộ kiểm thử hiệu năng NFC01 bằng Newman (hỗ trợ môi trường local/cloud và chế độ smoke test).
param(
    [ValidateSet("local", "cloud")]
    [string]$Target = "cloud",
    [switch]$Smoke
)

# Xác định thư mục hiện tại, đường dẫn collection Postman và file biến môi trường tương ứng.
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Collection = Join-Path $Dir "SECA_NFC01_Performance.postman_collection.json"
$EnvFile = if ($Target -eq "cloud") {
    Join-Path $Dir "SECA_Cloud_EC2.postman_environment.json"
} else {
    Join-Path $Dir "SECA_Local.postman_environment.json"
}

# Thiết lập số vòng lặp cho từng nhóm kịch bản (giảm xuống 2 lần nếu chạy cờ -Smoke).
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

# Thực thi tuần tự từng thư mục test case trong collection qua npx newman.
foreach ($r in $runs) {
    Write-Host "`n=== Running $($r.Folder) x $($r.Count) ($Target) ===" -ForegroundColor Cyan
    npx -y newman run $Collection -e $EnvFile --folder "$($r.Folder)" -n $r.Count
}
