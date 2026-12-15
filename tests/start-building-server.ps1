#Requires -Version 7.3
[CmdletBinding()]
param([string]$QgisBin='C:\Program Files\QGIS 4.2.0\bin',
      [string]$HomeDir='C:\Program Files\GeoServer',
      [ValidateRange(1024,65535)][int]$Port=18765)
$ErrorActionPreference='Stop'
$runner=Join-Path $PSScriptRoot '..\scripts\start-building-server.ps1'
$root=Join-Path ([IO.Path]::GetTempPath()) ('gw-buildings-'+[guid]::NewGuid().ToString('N'))
$shape=Join-Path $root 'buildings.shp'
$output=Join-Path $root '결과 시험.geojson'
$settings=@{TileCache=$root;Shape=$shape;Output=$output;Lon=127.001;Lat=37.001;HomeDir=$HomeDir;Port=$Port}
$projData=$env:PROJ_DATA
$projLib=$env:PROJ_LIB
function Assert-GeoServerFailure([hashtable]$change,[string]$expected){
    $params=$settings.Clone()
    foreach($key in $change.Keys){$params[$key]=$change[$key]}
    try{& $runner @params | Out-Null}
    catch{if($_.Exception.Message -match $expected){return};throw}
    throw '금지된 서버 실행을 차단하지 못했습니다.'
}
function Test-FreeBuildingPort {
    $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$Port)
    try{$listener.ExclusiveAddressUse=$true;$listener.Start()}finally{$listener.Stop()}
}
try{
    Test-FreeBuildingPort
    $null=New-Item -Path $root -ItemType Directory
    $env:PROJ_DATA=$env:PROJ_LIB=Join-Path (Split-Path $QgisBin -Parent) 'share\proj'
    $feature=@{type='Feature';properties=@{usability='01001';height=12.75;grnd_flr=4;ugrnd_flr=1}
      geometry=@{type='Polygon';coordinates=, @(@(127.000912345,37.000943219),@(127.000925678,37.000943219),@(127.000925678,37.000954321),@(127.000912345,37.000954321),@(127.000912345,37.000943219))}}
    @{type='FeatureCollection';features=@($feature)} | ConvertTo-Json -Depth 10 -Compress |
        & "$QgisBin\ogr2ogr.exe" -q -f 'ESRI Shapefile' -a_srs EPSG:4326 -lco ENCODING=UTF-8 -lco SPATIAL_INDEX=YES $shape /vsistdin/
    if($LASTEXITCODE){throw '합성 건물 생성 실패'}
    $before=(Get-ChildItem -LiteralPath $root -File | Get-FileHash).Hash -join ','
    Assert-GeoServerFailure @{Shape='https://example.invalid/buildings.shp'} '로컬'
    Assert-GeoServerFailure @{Output='\\invalid\share\new.geojson'} '로컬'
    Assert-GeoServerFailure @{Output=$shape} 'geojson'
    $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$Port)
    try{
        $listener.Start()
        Assert-GeoServerFailure @{} '포트'
        if($listener.Pending()){throw '기존 서버에 접속했습니다.'}
    }finally{$listener.Stop()}
    & $runner @settings
    Test-FreeBuildingPort
    $response=Get-Content -Raw -LiteralPath $output | ConvertFrom-Json
    if($response.type -ne 'FeatureCollection' -or $response.features.Count -ne 1 -or $response.features[0].properties.height -ne 12.75){
        throw '합성 건물 수 또는 높이가 일치하지 않습니다.'
    }
    # 4자리 반올림 시 점 하나로 사라지는 소형 건물과 지물이 없는 옆 타일도 보존해야 한다.
    $geometry=$response.features[0].geometry
    $outer=if($geometry.type -eq 'MultiPolygon'){,$geometry.coordinates[0][0]}else{,$geometry.coordinates[0]}
    $x=($outer | ForEach-Object {$_[0]} | Sort-Object -Unique) -join ','
    $y=($outer | ForEach-Object {$_[1]} | Sort-Object -Unique) -join ','
    if($x -ne '127.000912345,127.000925678' -or $y -ne '37.000943219,37.000954321'){throw 'WFS 소수 9자리 정밀도 손실'}
    if($response.workbench.tiles.Count -lt 9 -or $response.workbench.tiles.Count -gt 25){throw '경계의 빈 타일 누락'}
    $warm=$settings.Clone()
    $warm.Output=Join-Path $root '재조회.geojson'
    $result=& $runner @warm
    $expected=$response.workbench.tiles.Count
    if(($result -join ' ') -notmatch "최초 조회 중 적중 ${expected}장"){throw '재시작 후 캐시 적중 실패'}
    $hot=Get-Content -Raw -LiteralPath $warm.Output|ConvertFrom-Json
    if(($response.workbench.tiles.png -join ',') -cne ($hot.workbench.tiles.png -join ',')){throw '재시작 후 타일 변경'}
    $hash=(Get-FileHash -LiteralPath $output).Hash
    Assert-GeoServerFailure @{} '기존'
    if($hash -ne (Get-FileHash -LiteralPath $output).Hash){throw '기존 산출물이 변경됐습니다.'}
    $after=(Get-ChildItem -LiteralPath $root -Filter 'buildings.*' -File | Get-FileHash).Hash -join ','
    if($before -ne $after){throw '입력 자료가 변경됐습니다.'}
    '합성 건물 1건, WFS·GWC 조회, 로컬 경로·포트 충돌·원본 보호 및 서버 종료 확인'
}finally{
    $env:PROJ_DATA=$projData
    $env:PROJ_LIB=$projLib
    if((Test-Path -LiteralPath $root) -and (Resolve-Path -LiteralPath $root).Path -eq $root -and !(Get-Item -LiteralPath $root).LinkType){
        Get-ChildItem -LiteralPath $root -File | ForEach-Object {Remove-Item -LiteralPath $_.FullName}
        foreach($d in Get-ChildItem -LiteralPath $root -Directory){
            if($d.Name -notmatch '^gwc-[a-f0-9]{64}$' -or $d.LinkType -or $d.FullName -cne (Join-Path $root $d.Name)){throw '시험 캐시 경로 확인'}
            Remove-Item -LiteralPath $d.FullName -Recurse -Force
        }
        [IO.Directory]::Delete($root)
    }
}
