#Requires -Version 5.1
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string]$File,
    [Parameter(Mandatory)][ValidatePattern('^[가-힣A-Za-z0-9_]+$')][string]$Layer,
    [ValidatePattern('^[a-z][a-z0-9_]{0,48}$')][string]$Table = 'geo_features',
    [string]$Ogr = 'ogr2ogr'
)
$ErrorActionPreference='Stop'
$source=Get-Item -LiteralPath $File
if ($source.Extension -ne '.gpkg' -or $source.PSIsContainer) { throw 'GeoPackage 파일을 지정하세요.' }
if ($env:PGHOST -notin 'localhost','127.0.0.1') {
    if ($env:PGREGION -ne 'ap-northeast-2' -or $env:PGHOST -notmatch '^(db\.[a-z0-9]+\.supabase\.co|aws-\d+-ap-northeast-2\.pooler\.supabase\.com)$') {
        throw 'Supabase 서울 리전과 PGHOST를 확인하세요.'
    }
    $env:PGSSLMODE='verify-full'
}
if (!$env:PGUSER -or !$env:PGDATABASE) { throw 'PGUSER와 PGDATABASE를 설정하세요.' }
if ($PSCmdlet.ShouldProcess("$env:PGHOST / $Table","$Layer 도형 추가")) {
    # 비밀번호는 libpq 환경변수 또는 pgpass에서 읽는다.
    $prevData=$env:PROJ_DATA
    $prevLib=$env:PROJ_LIB
    $bin=Split-Path (Get-Command $Ogr -CommandType Application).Source -Parent
    $proj=Join-Path (Split-Path $bin -Parent) 'share\proj'
    try {
        if (Test-Path -LiteralPath "$proj\proj.db") { $env:PROJ_DATA=$proj; $env:PROJ_LIB=$proj }
        & $Ogr -f PostgreSQL 'PG:active_schema=public' $source.FullName $Layer -nln $Table -append -unsetFid -t_srs EPSG:5186 -dim XY -lco GEOMETRY_NAME=geom -gt unlimited
        if ($LASTEXITCODE) { throw '적재 오류입니다. 원본과 좌표계를 확인하세요.' }
    } finally { $env:PROJ_DATA=$prevData; $env:PROJ_LIB=$prevLib }
    "적재 완료 ($Table)"
}
