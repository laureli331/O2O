$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression.FileSystem
$planFile = Join-Path $PSScriptRoot '../docs/xianglin-business-plan-20261127.docx'
$archive = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $planFile).Path)

function Read-DocumentPart([string]$PartName) {
    $entry = $archive.GetEntry($PartName)
    if ($null -eq $entry) { throw "Missing DOCX part: $PartName" }
    $reader = [System.IO.StreamReader]::new($entry.Open())
    try { return [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
}

try {
    $document = Read-DocumentPart 'word/document.xml'
    $links = Read-DocumentPart 'word/_rels/document.xml.rels'
    $styles = Read-DocumentPart 'word/styles.xml'
    $ns = [System.Xml.XmlNamespaceManager]::new($document.NameTable)
    $ns.AddNamespace('w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main')
    $paragraphs = $document.SelectNodes('//w:p', $ns)
    $title = $document.SelectSingleNode('//w:p[w:pPr/w:pStyle[@w:val="Title"]]', $ns)
    if ($null -eq $title -or $title.InnerText -ne '湘邻湘友商业计划书') {
        throw 'The plan must use the Word Title style and the approved project name.'
    }
    if ($styles.SelectSingleNode('//w:style[@w:styleId="Title"]/w:pPr/w:pBdr', $ns) -or
        $document.SelectNodes('//w:pPr/w:pageBreakBefore', $ns).Count -ne 4 -or
        $document.SelectNodes('//w:br[@w:type="page"]', $ns).Count -ne 0) {
        throw 'The title must have no border and each section must begin with its own page setting.'
    }
    $body = ($paragraphs | ForEach-Object InnerText) -join [Environment]::NewLine
    $expected = @(
        '湘阴渡', '2026 年 12 月底', '每月支出上限 500 元',
        '合格服务费的 15%，同次服务封顶 30 元', '有效服务费的 15%，不封顶',
        '首批免费试用', '99 元 / 连续 30 天',
        '引荐本地供给', '协助居民试用', '参与经营评审'
    )
    foreach ($value in $expected) {
        if (!$body.Contains($value)) { throw "Missing confirmed plan detail: $value" }
    }
    $repairCommission = 20 * [Math]::Min(100 * 0.15, 30)
    $errandCommission = 100 * 10 * 0.15
    if (!$body.Contains("$repairCommission 元") -or !$body.Contains("$errandCommission 元") -or
        !$body.Contains("$($repairCommission + $errandCommission) 元")) {
        throw 'The illustrative commission figures do not match the calculation.'
    }
    $externalLinks = @($links.Relationships.Relationship | Where-Object TargetMode -eq 'External')
    $expectedLinks = @(
        'https://www.beijing.gov.cn/zhengce/zhengcefagui/qtwj/202204/t20220411_2671526.html',
        'https://i.meituan.com/peisong/paotui',
        'https://help.jd.com/user/issue/938-4284.html'
    )
    if ($externalLinks.Count -ne $expectedLinks.Count -or
        @($expectedLinks | Where-Object { $_ -notin $externalLinks.Target }).Count -ne 0 -or
        $document.SelectNodes('//w:hyperlink', $ns).Count -ne $expectedLinks.Count) {
        throw 'The three public references must be clickable and use their original URLs.'
    }
    if ($body -match '融资金额|出让股份|cloud1-|SP08|HOLD') {
        throw 'The plan contains incompatible fundraising language or internal project details.'
    }
    Write-Output 'Business plan checks passed.'
} finally {
    $archive.Dispose()
}
