"""공식 교통예측 구간표에서 메뉴에 쓸 공개 명칭만 추출한다."""
import json
import urllib.request as req, zipfile, io, xml.etree.ElementTree as ET
z=zipfile.ZipFile(io.BytesIO(req.urlopen('https://www.its.go.kr/file/opendata/fcTraffic/section_id_info.xlsx',timeout=14).read()))
def tree(name):return ET.fromstring(z.read('xl/'+name+'.xml'))
xs=[''.join(c.itertext()) for c in tree('sharedStrings')] if 'xl/sharedStrings.xml' in z.namelist() else []
def cell(c):
 v=c.findtext('{*}v')
 return xs[int(v)] if c.get('t')=='s' else v
for sheet in [x for x in z.namelist() if x.startswith('xl/worksheets/sheet')]:
 rows=[[cell(c) for c in row.findall('{*}c')] for row in ET.fromstring(z.read(sheet)).findall('.//{*}row')]
 labels=[dict(id=int(r[0]),name=r[4],start=r[5],end=r[6]) for r in rows[1:]]

expected=set(range(1,72))|{n*100+1 for n in range(1,72) if n not in (66,68)}
if len(labels)!=len(expected) or {s["id"] for s in labels}!=expected:
    raise ValueError("ITS 구간 번호 변경 확인 필요")
if any(not text or len(text)>80 or any(c in text for c in "<>\n\r") for s in labels for text in (s["name"],s["start"],s["end"])):
    raise ValueError("ITS 표기 검토 필요")
print(json.dumps(labels,ensure_ascii=False,separators=(",",":")))
