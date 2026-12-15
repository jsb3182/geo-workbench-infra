#Requires -Version 7.3
[CmdletBinding()]
param([string]$QgisBin='C:\Program Files\QGIS 4.2.0\bin')

$ErrorActionPreference='Stop'
$prepare=Join-Path $PSScriptRoot '..\scripts\prepare-buildings.ps1'
$root=Join-Path ([IO.Path]::GetTempPath()) ('gw-building-test-'+[guid]::NewGuid().ToString('N'))
$source=Join-Path $root 'AL_통합 11.shp'
$output=Join-Path $root 'buildings.shp'
function Assert-BuildingTest($ok,[string]$reason){ if(!$ok){throw $reason} }
function Assert-BuildingRejected([scriptblock]$action){
    try{ & $action | Out-Null }catch{return}
    throw '허용하지 않은 변환을 차단하지 못했습니다.'
}

$prevData=$env:PROJ_DATA
$prevLib=$env:PROJ_LIB
try{
    $null=New-Item -ItemType Directory -Path $root
    $env:PROJ_DATA=$env:PROJ_LIB=Join-Path (Split-Path $QgisBin -Parent) 'share\proj'
    # 합성 도형만 투영 좌표계와 3차원으로 만들어 원본 좌표계 인식 및 높이 제거를 확인한다.
    $features=foreach($row in @(
        @('문자','12m','2.5','-1'),@('01001','43.125','12','2'),
        @('02000','0.5','1','1'),@('03000','1000','200','99'),
        @('04000','0.49','0','0'),@('05000','1001','201','100')
    )){
        @{type='Feature';properties=@{A0='고유정보';A8=$row[0];A16=$row[1];A26=$row[2];A27=$row[3];A28='비공개'}
          geometry=@{type='Polygon';coordinates=, @(@(127,37,2),@(127,37.001,2),@(127.001,37.001,2),@(127,37,2))}}
    }
    @{type='FeatureCollection';features=$features} | ConvertTo-Json -Depth 10 -Compress |
        & "$QgisBin\ogr2ogr.exe" -q -f 'ESRI Shapefile' -t_srs EPSG:5186 -lco ENCODING=CP949 $source /vsistdin/
    if($LASTEXITCODE){throw '합성 자료 생성 실패'}
    $previous=(Get-ChildItem -LiteralPath $root -File | Get-FileHash).Hash -join ','
    $env:PROJ_DATA=$env:PROJ_LIB=$root
    & $prepare -Source $source -Output $output -QgisBin $QgisBin | Out-Null
    Assert-BuildingTest ($env:PROJ_DATA -eq $root -and $env:PROJ_LIB -eq $root) '환경 변수 복구 실패'
    $env:PROJ_DATA=$env:PROJ_LIB=Join-Path (Split-Path $QgisBin -Parent) 'share\proj'
    $meta= & "$QgisBin\ogrinfo.exe" -ro -json -features $output | ConvertFrom-Json -AsHashtable
    if($LASTEXITCODE){throw '산출물 읽기 실패'}
    $layer=$meta.layers[0]
    $rows=$layer.features.properties
    Assert-BuildingTest (($layer.fields.name -join ',') -ceq 'usability,height,grnd_flr,ugrnd_flr') '예상하지 않은 속성 또는 누락'
    Assert-BuildingTest ($rows.Count -eq 6 -and $rows[1].usability -ceq '01001' -and $rows[1].height -eq 43.125 -and $rows[1].grnd_flr -eq 12 -and $rows[1].ugrnd_flr -eq 2) '정상 속성 변환 오류'
    Assert-BuildingTest ($rows[2].height -eq .5 -and $rows[3].height -eq 1000 -and $rows[3].grnd_flr -eq 200 -and $rows[3].ugrnd_flr -eq 99) '경계값 처리 오류'
    foreach($i in 0,4,5){
        Assert-BuildingTest ($null -eq $rows[$i].height -and $null -eq $rows[$i].grnd_flr -and $null -eq $rows[$i].ugrnd_flr) '오류 속성 잔존'
    }
    $pt=$layer.features[0].geometry.coordinates[0][0]
    Assert-BuildingTest ($pt.Count -eq 2 -and [math]::Abs($pt[0]-127) -lt .000001 -and [math]::Abs($pt[1]-37) -lt .000001) '경위도 변환 오류'
    Assert-BuildingTest ($layer.geometryFields[0].coordinateSystem.wkt -match '4326') '좌표계 누락'
    Assert-BuildingTest ((Get-Content "$root\buildings.cpg" -Raw).Trim() -eq 'UTF-8' -and (Get-Item "$root\buildings.qix").Length -gt 0) '문자셋 또는 공간 인덱스 누락'
    Assert-BuildingRejected { & $prepare -Source $source -Output $source -QgisBin $QgisBin }
    Assert-BuildingRejected { & $prepare -Source $source -Output $output -QgisBin $QgisBin }
    [IO.File]::WriteAllText("$root\reserved.dbf",'기존 파일')
    Assert-BuildingRejected { & $prepare -Source $source -Output "$root\reserved.shp" -QgisBin $QgisBin }
    Assert-BuildingTest ((Get-Content "$root\reserved.dbf" -Raw) -eq '기존 파일' -and !(Test-Path "$root\reserved.shp")) '부분 덮어쓰기 발생'
    foreach($bad in 'https://example.invalid/buildings.shp','PG:dbname=test','/vsicurl/https://example.invalid/a.shp','\\invalid\share\a.shp'){
        Assert-BuildingRejected { & $prepare -Source $bad -Output "$root\unused.shp" -QgisBin $QgisBin }
        Assert-BuildingRejected { & $prepare -Source $source -Output $bad -QgisBin $QgisBin }
    }
    $after=(Get-ChildItem -LiteralPath $root -File -Filter 'AL_*' | Get-FileHash).Hash -join ','
    Assert-BuildingTest ($previous -ceq $after) '원본 변경 발생'
    '합성 건물 6건의 허용 속성·재투영·공간 인덱스·원본 보호·경로 검증 통과'
}finally{
    $env:PROJ_DATA=$prevData
    $env:PROJ_LIB=$prevLib
    if((Test-Path -LiteralPath $root) -and (Resolve-Path -LiteralPath $root).Path -eq $root -and !(Get-Item -LiteralPath $root).LinkType){
        Get-ChildItem -LiteralPath $root -File | ForEach-Object {Remove-Item -LiteralPath $_.FullName}
        [IO.Directory]::Delete($root)
    }
}
