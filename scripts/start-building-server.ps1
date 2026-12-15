#Requires -Version 7.3
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Shape,
    [Parameter(Mandatory)][string]$Output,
    [Parameter(Mandatory)][ValidateRange(124,132.5)][double]$Lon,
    [Parameter(Mandatory)][ValidateRange(32,40)][double]$Lat,
    [string]$HomeDir='C:\Program Files\GeoServer',
    [string]$TileCache,
    [ValidateRange(1024,65535)][int]$Port=18765
)
$ErrorActionPreference='Stop'
if(!$IsWindows){throw '이 실행기는 Windows용입니다.'}

function Resolve-BuildingFile([string]$path,[switch]$Directory){
    if($path -notmatch '^[a-z]:[\\/][^:*?"<>|\r\n]+$'){throw '로컬 드라이브의 절대 경로가 필요합니다.'}
    $full=[IO.Path]::GetFullPath($path)
    if([IO.DriveInfo]::new([IO.Path]::GetPathRoot($full)).DriveType -notin 'Fixed','Removable'){
        throw '로컬 드라이브만 사용할 수 있습니다.'
    }
    $folder=if($Directory){$full}else{[IO.Path]::GetDirectoryName($full)}
    $item=Get-Item -LiteralPath $folder
    if(!$item.PSIsContainer){throw '폴더가 필요합니다.'}
    while($item){
        if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw '연결 경로는 허용되지 않습니다.'}
        $item=$item.Parent
    }
    return $full
}

$Shape=Resolve-BuildingFile $Shape
$Output=Resolve-BuildingFile $Output
$jetty=Resolve-BuildingFile $HomeDir -Directory
if([IO.Path]::GetFileName($Shape) -ine 'buildings.shp'){throw '정규화한 buildings.shp를 지정하세요.'}
if([IO.Path]::GetExtension($Output) -ine '.geojson'){throw '새 .geojson 파일명을 지정하세요.'}
if(Test-Path -LiteralPath $Output){throw '기존 산출물을 덮어쓰지 않습니다.'}
$parts=foreach($ext in 'shp','shx','dbf','prj','cpg','qix'){
    $item=Get-Item -LiteralPath ([IO.Path]::ChangeExtension($Shape,$ext))
    if($item.PSIsContainer -or !$item.Length -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){
        throw '입력 파일에 누락 또는 링크가 있습니다.'
    }
    $item
}
if((Get-Content -LiteralPath "$jetty\VERSION.txt" -First 1) -notmatch '^version\s*=\s*(\d+\.\d+\.\d+)' -or
    [version]$Matches[1] -lt [version]'3.0.0'){throw 'GeoServer 3.0.0 이상 설치본이 필요합니다.'}
$java=if($env:JAVA_HOME){(Get-Item -LiteralPath "$env:JAVA_HOME\bin\java.exe").FullName}else{(Get-Command java.exe).Source}
$node=(Get-Command node.exe).Source
$cache=(Get-Item -LiteralPath "$PSScriptRoot\building-cache.mjs").FullName

# 기존 포트에는 HTTP 요청을 보내지 않는다. 구동 뒤에도 포트 소유 프로세스를 대조한다.
$probe=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$Port)
try{$probe.ExclusiveAddressUse=$true;$probe.Start()}catch{throw '포트가 사용 중이거나 열 수 없습니다.'}finally{$probe.Stop()}
$build=[IO.Path]::GetFullPath("$PSScriptRoot\..\build")
$null=[IO.Directory]::CreateDirectory($build)
$build=Resolve-BuildingFile $build -Directory
$id=[guid]::NewGuid().ToString('N')
$base=Join-Path $build "gs-local-$id"
$endpoint="http://127.0.0.1:$Port/geoserver"
$server=$null
$lock=$null
$created=$false
try{
    # 이 실행의 임시 폴더만 현재 사용자에게 한정한다. 설치본의 데이터와 보안 설정은 복사하지 않는다.
    $acl=[Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true,$false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        [Security.Principal.WindowsIdentity]::GetCurrent().User,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    [IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($base),$acl)
    $created=$true
    foreach($dir in 'data\security','data\data','etc','webapps\geoserver','work','tmp'){
        $null=[IO.Directory]::CreateDirectory("$base\$dir")
    }
    Copy-Item -LiteralPath "$jetty\webapps\geoserver\WEB-INF" -Destination "$base\webapps\geoserver" -Recurse
    Get-ChildItem -LiteralPath "$jetty\etc" -File -Filter '*.xml' | Copy-Item -Destination "$base\etc"
    # 기본 모듈만 사용해 설치본의 추가 커넥터와 배포 설정이 실행되지 않도록 한다.
    $modules='server','scheduler','http-config','sessions','security','logging-jetty','ee11-servlets','ee11-deploy','resources','http','ee11-webapp','ee11-environment','jndi'
    $modules | ForEach-Object {"--module=$_"} | Set-Content -LiteralPath "$base\start.ini" -Encoding ascii
    Get-Content -LiteralPath "$jetty\start.ini" | Where-Object {$_ -match '^slf4j\.version=\d+\.\d+\.\d+$'} |
        Add-Content -LiteralPath "$base\start.ini" -Encoding ascii
    foreach($file in $parts){Copy-Item -LiteralPath $file.FullName -Destination "$base\data\data\$($file.Name.ToLowerInvariant())"}

    # 타일은 같은 원본과 렌더러에서만 공유한다. 계정·로그·도형을 저장하는 카탈로그와 분리한다.
    $cacheRoot=if($TileCache){Resolve-BuildingFile $TileCache -Directory}else{$build}
    $hashes=(Get-ChildItem -LiteralPath "$base\data\data" -File|Sort-Object Name|Get-FileHash).Hash
    $stamp=($hashes -join ',')+'|'+(Get-Content -LiteralPath "$jetty\VERSION.txt" -First 1)+'|polygon-v1'
    $version=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($stamp)))
    $tiles=Join-Path $cacheRoot "gwc-$version"
    if(!(Test-Path -LiteralPath $tiles)){[IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($tiles),$acl)}
    $tiles=Resolve-BuildingFile $tiles -Directory
    $lock=[IO.File]::Open("$tiles\cache.lock",'OpenOrCreate','ReadWrite','None')

    # 신규 데이터 디렉터리의 첫 부팅에서 임시 계정만 생성한다. 비밀번호는 명령행에 넣지 않는다.
    $key=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    [IO.File]::WriteAllText("$base\data\security\users.properties","admin=$key,ROLE_ADMINISTRATOR")
    $start=[Diagnostics.ProcessStartInfo]::new($java)
    $start.WorkingDirectory=$base
    $start.UseShellExecute=$false
    $start.CreateNoWindow=$true
    $start.RedirectStandardOutput=$start.RedirectStandardError=$true
    foreach($name in @($start.Environment.Keys)){
        if($name -match '^(GEOSERVER_|GEOWEBCACHE_|GWC_|JETTY_|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|CLASSPATH)'){
            $null=$start.Environment.Remove($name)
        }
    }
    foreach($arg in '-Xms128m','-Xmx1100m','-Djava.awt.headless=true','-Dfile.encoding=UTF-8',
        "-Djava.io.tmpdir=$base\tmp","-DGEOWEBCACHE_CACHE_DIR=$tiles","-DGEOSERVER_DATA_DIR=$base\data",'-DGEOSERVER_CONSOLE_DISABLED=true',
        "-Djetty.home=$jetty","-Djetty.base=$base",'-jar',"$jetty\start.jar",
        'jetty.http.host=127.0.0.1',"jetty.http.port=$Port",'jetty.httpConfig.sendServerVersion=false'){
        $start.ArgumentList.Add($arg)
    }
    $server=[Diagnostics.Process]::Start($start)
    $stdout=$server.StandardOutput.ReadToEndAsync()
    $stderr=$server.StandardError.ReadToEndAsync()
    $until=[DateTime]::UtcNow.AddSeconds(100)
    $local=@{NoProxy=$true;MaximumRedirection=0;TimeoutSec=30;SkipHttpErrorCheck=$true}
    do{
        if($server.HasExited){
            if($server.ExitCode -eq -2){$stderr.Result.Split([char]10) | Where-Object {$_ -match '^(ERROR|WARN|java\.)'} | Select-Object -First 3 | Write-Verbose}
            throw "GeoServer 시작 실패. Java 종료 코드 $($server.ExitCode)"
        }
        if([DateTime]::UtcNow -ge $until){throw '로컬 GeoServer 준비 시간을 초과했습니다.'}
        Start-Sleep -Milliseconds 400
        if(!(Test-Path -LiteralPath "$base\data\security\users.properties.old")){continue}
        try{$ready=Invoke-WebRequest @local -Uri "$endpoint/rest/about/version.xml"}catch{$ready=$null}
    }until($ready.StatusCode -eq 401)
    $bound=@(Get-NetTCPConnection -State Listen -LocalPort $Port)
    if($bound.Count -ne 1 -or $bound[0].LocalAddress -ne '127.0.0.1'){throw '로컬 전용 서버 주소를 확인할 수 없습니다.'}
    $owner=Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$($bound[0].OwningProcess)"
    if($server.HasExited -or !$owner -or ($owner.ProcessId -ne $server.Id -and $owner.ParentProcessId -ne $server.Id)){
        throw '이 실행이 시작한 서버가 아닙니다.'
    }
    $old="$base\data\security\users.properties.old"
    if(Test-Path -LiteralPath $old){Remove-Item -LiteralPath $old}
    $local.Headers=@{Authorization='Basic '+[Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("admin:$key"))}
    # 기본 경위도 4자리로는 작은 건물이 점이나 선이 될 수 있다. 이 임시 카탈로그에서만 정밀도를 높인다.
    $settings=Invoke-WebRequest @local -Uri "$endpoint/rest/settings.xml"
    if($settings.StatusCode -ne 200){throw "정밀도 설정 조회 실패. HTTP $($settings.StatusCode)"}
    [xml]$settingsXml=if($settings.Content -is [byte[]]){[Text.Encoding]::UTF8.GetString($settings.Content)}else{$settings.Content}
    $decimals=$settingsXml.SelectSingleNode('//numDecimals')
    if(!$decimals){throw '경위도 정밀도 항목을 찾지 못했습니다.'}
    $decimals.InnerText='9'
    $settings=Invoke-WebRequest @local -Method Put -Uri "$endpoint/rest/settings" -ContentType 'application/xml' -Body ([Text.Encoding]::UTF8.GetBytes($settingsXml.OuterXml))
    if($settings.StatusCode -ne 200){throw "좌표 정밀도 설정 실패. HTTP $($settings.StatusCode)"}
    $ws=Invoke-WebRequest @local -Method Post -Uri "$endpoint/rest/workspaces" -ContentType 'application/xml' -Body '<workspace><name>workbench</name></workspace>'
    if($ws.StatusCode -ne 201){throw "작업 공간 등록 실패. HTTP $($ws.StatusCode)"}
    $stores="$endpoint/rest/workspaces/workbench/datastores"
    $storeXml='<dataStore><name>buildings</name><type>Shapefile</type><connectionParameters><entry key="url">file:data/buildings.shp</entry><entry key="charset">UTF-8</entry></connectionParameters></dataStore>'
    $store=Invoke-WebRequest @local -Method Post -Uri $stores -ContentType 'application/xml' -Body $storeXml
    if($store.StatusCode -ne 201){throw "건물 저장소 등록 실패. HTTP $($store.StatusCode)"}
    # 임시 서비스의 제공 범위는 국내 조회 가능 영역이다. 외곽 필지 옆의 빈 타일도 투명 PNG로 받는다.
    $extent='<minx>123.9</minx><maxx>132.6</maxx><miny>31.9</miny><maxy>40.1</maxy><crs>EPSG:4326</crs>'
    $layerXml="<featureType><name>buildings</name><nativeName>buildings</nativeName><srs>EPSG:4326</srs><nativeBoundingBox>$extent</nativeBoundingBox><latLonBoundingBox>$extent</latLonBoundingBox></featureType>"
    $layer=Invoke-WebRequest @local -Method Post -Uri "$stores/buildings/featuretypes" -ContentType 'application/xml' -Body $layerXml
    if($layer.StatusCode -ne 201){throw "건물 레이어 등록 실패. HTTP $($layer.StatusCode)"}
    $gwc=Invoke-WebRequest @local -Uri "$endpoint/gwc/rest/layers/workbench:buildings.xml"
    if($gwc.StatusCode -ne 200){throw "GeoWebCache 레이어 확인 실패. HTTP $($gwc.StatusCode)"}
    & $node $cache $Port $Lon.ToString('R',[cultureinfo]::InvariantCulture) $Lat.ToString('R',[cultureinfo]::InvariantCulture) $Output
    if($LASTEXITCODE -or !(Test-Path -LiteralPath $Output -PathType Leaf)){throw '통합건물 캐시를 생성할 수 없습니다.'}
}finally{
    # PID를 검색해 종료하지 않고 이 실행이 만든 Jetty 프로세스 트리만 회수한다.
    if($server){
        if(!$server.HasExited){$server.Kill($true);$server.WaitForExit(10000) | Out-Null}
        $server.Dispose()
    }
    if($lock){$lock.Dispose()}
    if($created -and (Resolve-Path -LiteralPath $base).Path -ceq (Join-Path $build "gs-local-$id") -and !(Get-Item -LiteralPath $base).LinkType){
        for($retry=0;$retry -lt 15;$retry++){
            try{Remove-Item -LiteralPath $base -Force -Recurse;break}
            catch{if($retry -eq 14){throw};Start-Sleep -Milliseconds 300}
        }
    }
}
