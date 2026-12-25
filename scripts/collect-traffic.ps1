#Requires -Version 7.0
param([ValidateSet('All','Collect','Verify','Stage','Publish')][string]$Mode='All')
# 국내 수집 전용. 원본 응답, 사용자 입력 및 인증키를 파일에 기록하지 않는다.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
Push-Location (Split-Path -Parent $PSScriptRoot)
$original=$env:ITS_API_KEY
try {
    $root='E:\geo_ai_data'
    if (!(Test-Path -LiteralPath $root -PathType Container)) {throw '데이터 저장소를 확인하세요.'}
    $db=Join-Path $root 'traffic.sqlite'
    $file=Join-Path $root 'traffic-transfer.bin'
    if (!(Test-Path -LiteralPath $db -PathType Leaf)) {throw '기존 교통 DB와 사용량 기록을 확인하세요.'}
    $secure=Get-Content -Raw -LiteralPath (Join-Path $HOME '.geo-workbench\its.dpapi') | ConvertTo-SecureString
    $env:ITS_API_KEY=[Net.NetworkCredential]::new('',$secure).Password
    if ($Mode -in 'All','Collect') {
        node --disable-warning=ExperimentalWarning scripts/refresh-traffic.mjs $db $file
        if($LASTEXITCODE -ne 0){throw '수집 실패'}
    }
    $action=switch ($Mode) {
        'Verify' {'--verify-only'}
        'Collect' {'--verify-only'}
        'Stage' {'--stage'}
        default {'--publish'}
    }
    node --disable-warning=ExperimentalWarning scripts/send-traffic.mjs $file --store $db $action
    if($LASTEXITCODE -ne 0){throw '전송 실패'}
} finally {
    $env:ITS_API_KEY=$original
    Pop-Location
}
