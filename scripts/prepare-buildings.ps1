#Requires -Version 7.3
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][string]$Output,
    [string]$QgisBin='C:\Program Files\QGIS 4.2.0\bin',
    [Alias('SourceEncoding')][ValidateSet('CP949','UTF-8','EUC-KR')][string]$Encoding='CP949'
)
$ErrorActionPreference='Stop'

function Resolve-LocalBuildingPath([string]$path,[switch]$Directory){
    # GDAL 연결 문자열, 가상 경로, 네트워크 드라이브와 링크 대상은 열지 않는다.
    if($path -notmatch '^[A-Za-z]:[\\/][^:*?"<>|\r\n]+$'){throw '로컬 드라이브의 전체 경로를 지정하세요.'}
    $full=[IO.Path]::GetFullPath($path)
    if([IO.DriveInfo]::new([IO.Path]::GetPathRoot($full)).DriveType -notin 'Fixed','Removable'){
        throw '로컬 저장소만 지원합니다.'
    }
    if(!$Directory -and ([IO.Path]::GetExtension($full) -ne '.shp' -or
        [IO.Path]::GetFileNameWithoutExtension($full) -notmatch '^[\p{L}\p{N}_-][\p{L}\p{N}_. ()-]*$')){
        throw '파일 이름과 SHP 확장자를 확인하세요.'
    }
    $folder=if($Directory){$full}else{[IO.Path]::GetDirectoryName($full)}
    $item=Get-Item -LiteralPath $folder
    if(!$item.PSIsContainer){throw '디렉터리가 필요합니다.'}
    while($item){
        if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw '연결된 경로를 사용할 수 없습니다.'}
        $item=$item.Parent
    }
    return $full
}

$inputPath=Resolve-LocalBuildingPath $Source
$dest=Resolve-LocalBuildingPath $Output
$bin=Resolve-LocalBuildingPath $QgisBin -Directory
$proj=Join-Path (Split-Path $bin -Parent) 'share\proj'
if(!(Test-Path -LiteralPath "$proj\proj.db" -PathType Leaf)){throw 'QGIS의 proj.db가 필요합니다.'}
foreach($ext in 'shp','shx','dbf','prj','cpg','qix','sbn','sbx','qpj'){
    $file=[IO.Path]::ChangeExtension($inputPath,$ext)
    if(!(Test-Path -LiteralPath $file) -and $ext -notin 'shp','shx','dbf','prj'){continue}
    $item=Get-Item -LiteralPath $file
    if($item.PSIsContainer -or !$item.Length -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){
        throw '원본과 좌표계 파일을 확인하세요.'
    }
}
$parts='dbf','shx','prj','cpg','qix','shp'
foreach($ext in ($parts+'sbn'+'sbx'+'qpj'+'shp.xml')){
    if(Test-Path -LiteralPath ([IO.Path]::ChangeExtension($dest,$ext))){throw '기존 파일과 겹칩니다. 새 출력 이름을 지정하세요.'}
}

# 식별자에는 검증한 파일명만 사용한다. 속성값과 디렉터리 경로는 SQL에 넣지 않는다.
$layer=[IO.Path]::GetFileNameWithoutExtension($inputPath)
$sql=@"
WITH src AS (
  SELECT geometry, trim(CAST(A8 AS TEXT)) AS use_code, trim(CAST(A16 AS TEXT)) AS h,
         trim(CAST(A26 AS TEXT)) AS g, trim(CAST(A27 AS TEXT)) AS b
  FROM "$layer"
)
SELECT geometry,
  CASE WHEN length(use_code) BETWEEN 1 AND 5 AND use_code NOT GLOB '*[^0-9]*'
       THEN printf('%05d',CAST(use_code AS INTEGER)) END AS usability,
  CASE WHEN h NOT GLOB '*[^0-9.]*' AND h NOT GLOB '*.*.*' AND CAST(h AS REAL) BETWEEN 0.5 AND 1000
       THEN CAST(h AS REAL) END AS height,
  CASE WHEN g NOT GLOB '*[^0-9.]*' AND g NOT GLOB '*.*.*' AND CAST(g AS REAL)=CAST(g AS INTEGER)
       AND CAST(g AS INTEGER) BETWEEN 1 AND 200 THEN CAST(g AS INTEGER) END AS grnd_flr,
  CASE WHEN b NOT GLOB '*[^0-9.]*' AND b NOT GLOB '*.*.*' AND CAST(b AS REAL)=CAST(b AS INTEGER)
       AND CAST(b AS INTEGER) BETWEEN 1 AND 99 THEN CAST(b AS INTEGER) END AS ugrnd_flr
FROM src
"@
# 첫 행이 NULL이어도 GeoServer에서 숫자 필드의 형식이 달라지지 않도록 명시한다.
$escaped=[Security.SecurityElement]::Escape($inputPath)
$view=@"
<OGRVRTDataSource><OGRVRTLayer name="buildings">
  <SrcDataSource>$escaped</SrcDataSource>
  <OpenOptions><OOI key="ENCODING">$Encoding</OOI></OpenOptions>
  <SrcSQL dialect="SQLITE"><![CDATA[$sql]]></SrcSQL>
  <Field name="usability" type="String" width="5"/>
  <Field name="height" type="Real" width="15" precision="6"/>
  <Field name="grnd_flr" type="Integer" width="3"/>
  <Field name="ugrnd_flr" type="Integer" width="2"/>
</OGRVRTLayer></OGRVRTDataSource>
"@

$prevData=$env:PROJ_DATA
$prevLib=$env:PROJ_LIB
$prevNetwork=$env:PROJ_NETWORK
$stage=Join-Path ([IO.Path]::GetDirectoryName($dest)) ('gw-stage-'+[guid]::NewGuid().ToString('N'))
$temp=Join-Path $stage 'buildings.shp'
$null=New-Item -ItemType Directory -Path $stage
try{
    $env:PROJ_DATA=$env:PROJ_LIB=$proj
    $env:PROJ_NETWORK='OFF'
    # VRT 등 다른 드라이버의 파일이 원본으로 열리지 않게 SHP와 좌표계를 먼저 확인한다.
    $info= & "$bin\ogrinfo.exe" -ro -if 'ESRI Shapefile' -json -so -oo "ENCODING=$Encoding" $inputPath 2>$null | ConvertFrom-Json -AsHashtable
    if($LASTEXITCODE -or $info.layers.Count -ne 1 -or !$info.layers[0].geometryFields[0].coordinateSystem.wkt -or
        $info.layers[0].geometryFields[0].type -notmatch 'Polygon'){throw '원본 면 도형과 좌표계를 확인하세요.'}
    foreach($name in 'A8','A16','A26','A27'){
        if($name -notin $info.layers[0].fields.name){throw '통합건물 필수 속성이 없습니다.'}
    }
    & "$bin\ogr2ogr.exe" -q -f 'ESRI Shapefile' -t_srs EPSG:4326 -dim XY -nlt MULTIPOLYGON -unsetFid -lco ENCODING=UTF-8 -lco SPATIAL_INDEX=YES $temp $view 2>$null
    if($LASTEXITCODE){throw '통합건물 변환 실패'}
    foreach($ext in $parts){
        if(!(Get-Item -LiteralPath ([IO.Path]::ChangeExtension($temp,$ext))).Length){throw '변환 결과 누락'}
    }
    # 기존 경로를 대체하지 않으며, 모든 부속 파일을 옮긴 뒤 마지막으로 SHP를 게시한다.
    foreach($ext in $parts){
        [IO.File]::Move([IO.Path]::ChangeExtension($temp,$ext),[IO.Path]::ChangeExtension($dest,$ext))
    }
    '통합건물 변환 완료 (EPSG:4326, UTF-8, QIX)'
}finally{
    $env:PROJ_DATA=$prevData
    $env:PROJ_LIB=$prevLib
    $env:PROJ_NETWORK=$prevNetwork
    if((Resolve-Path -LiteralPath $stage).Path -eq $stage -and !(Get-Item -LiteralPath $stage).LinkType){
        foreach($ext in $parts){
            $file=[IO.Path]::ChangeExtension($temp,$ext)
            if(Test-Path -LiteralPath $file -PathType Leaf){Remove-Item -LiteralPath $file}
        }
        [IO.Directory]::Delete($stage)
    }
}
