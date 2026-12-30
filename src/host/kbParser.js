/**
 * 零依赖本地文档解析器 + 可选远程文档解析 / OCR 服务器 API 桥接。
 *
 * 本地解析支持：
 * - 纯文本/结构化文本（UTF-8 + GB18030 自动回退）：.txt/.md/.markdown/.csv/.tsv/.json/.yaml/.yml/.log/.xml/.html/.htm
 * - Office OOXML（纯 Node zlib.inflateRawSync 解包）：.docx/.xlsx/.pptx
 * - 文本型 PDF：pdftotext（若已安装）-> macOS PDFKit（osascript）-> 纯 JS PDF 流提取
 *   若提取文字过少，标记 scannedLikely = true，便于提示用户或回退远程解析 API。
 */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { inflateRawSync, inflateSync } from 'node:zlib'

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.yaml', '.yml', '.log', '.xml',
])
const HTML_EXTENSIONS = new Set(['.html', '.htm'])
const MAX_ZIP_ENTRY_BYTES = 32 * 1024 * 1024
const MIN_PDF_TEXT_CHARS = 40
const REMOTE_PARSE_TIMEOUT_MS = 45_000
const REMOTE_TEST_TIMEOUT_MS = 8_000

const XML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

function decodeXmlEntities(text) {
  return String(text || '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X'
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    }
    return Object.prototype.hasOwnProperty.call(XML_ENTITIES, entity) ? XML_ENTITIES[entity] : match
  })
}

/**
 * 智能解码字节流：优先严格 UTF-8，失败则回退 GB18030，并剥离 BOM。
 * @param {Buffer} buffer
 * @returns {string}
 */
export function decodeTextBuffer(buffer) {
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    try {
      text = new TextDecoder('gb18030', { fatal: false }).decode(buffer)
    } catch {
      text = buffer.toString('utf8')
    }
  }
  return text.replace(/^\uFEFF/, '')
}

function normalizeText(raw) {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]+/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function countEffectiveChars(text) {
  return String(text || '').replace(/\s+/g, '').length
}

/**
 * 纯 JS ZIP 解析器：定位 EOCD -> 遍历 Central Directory -> 读取 Local File Header 解压。
 * @param {Buffer} buffer
 * @returns {Map<string, () => Buffer>}
 */
export function extractZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error('无效的 ZIP/Office 文件（文件过小）')
  }

  const maxSearch = Math.min(buffer.length, 65557)
  let eocdOffset = -1
  for (let i = buffer.length - 22; i >= buffer.length - maxSearch; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset === -1) {
    throw new Error('无效的 ZIP/Office 文件（未找到目录尾）')
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10)
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16)
  const entries = new Map()

  let pos = cdOffset
  for (let idx = 0; idx < totalEntries; idx++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) break
    const method = buffer.readUInt16LE(pos + 10)
    const compressedSize = buffer.readUInt32LE(pos + 20)
    const uncompressedSize = buffer.readUInt32LE(pos + 24)
    const nameLen = buffer.readUInt16LE(pos + 28)
    const extraLen = buffer.readUInt16LE(pos + 30)
    const commentLen = buffer.readUInt16LE(pos + 32)
    const localHeaderOffset = buffer.readUInt32LE(pos + 42)
    const nameStart = pos + 46
    const entryName = buffer.subarray(nameStart, nameStart + nameLen).toString('utf8').replace(/\\/g, '/')

    pos = nameStart + nameLen + extraLen + commentLen

    if (entryName.endsWith('/')) continue
    if (uncompressedSize > MAX_ZIP_ENTRY_BYTES) continue

    entries.set(entryName, () => {
      if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
        throw new Error(`ZIP 条目损坏: ${entryName}`)
      }
      const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26)
      const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28)
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
      const dataEnd = dataStart + compressedSize
      if (dataEnd > buffer.length) {
        throw new Error(`ZIP 条目越界: ${entryName}`)
      }
      const slice = buffer.subarray(dataStart, dataEnd)
      if (method === 0) return Buffer.from(slice)
      if (method === 8) return inflateRawSync(slice, { maxOutputLength: MAX_ZIP_ENTRY_BYTES })
      throw new Error(`不支持的 ZIP 压缩方式 (${method}): ${entryName}`)
    })
  }
  return entries
}

function stripXmlTags(xml) {
  return decodeXmlEntities(String(xml || '').replace(/<[^>]+>/g, ''))
}

function extractHtmlText(rawHtml) {
  const withoutScripts = String(rawHtml || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/section|\/article)\b[^>]*>/gi, '\n')
    .replace(/<\/(?:td|th)\b[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
  return normalizeText(decodeXmlEntities(withoutScripts))
}

function parseDocxBuffer(buffer) {
  const entries = extractZipEntries(buffer)
  const docReader = entries.get('word/document.xml')
  if (!docReader) {
    throw new Error('DOCX 文件缺少 word/document.xml')
  }
  const xml = docReader().toString('utf8')
  const prepared = xml
    .replace(/<w:tab[^>]*\/>/g, '\t')
    .replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:p>\s*<\/w:tc>/g, ' | ')
    .replace(/<\/w:tc>/g, ' | ')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:p>/g, '\n')

  // 仅提取文本内容（去除属性及样式节点），同时保留段落与表格分隔符
  const parts = []
  const tokenRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|(\n| \| )/g
  let match
  while ((match = tokenRegex.exec(prepared)) !== null) {
    if (match[1] !== undefined) {
      parts.push(decodeXmlEntities(match[1]))
    } else if (match[2] !== undefined) {
      parts.push(match[2])
    }
  }
  const text = normalizeText(
    parts.join('')
      .replace(/[ \t]*\|[ \t]*\n/g, '\n')
      .replace(/^[ \t]*\|[ \t]*/gm, ''),
  )
  const sections = []
  if (text) sections.push({ label: '正文', text })

  // 提取页眉页脚中的补充信息（若有）
  for (const [entryName, reader] of entries.entries()) {
    if (/^word\/(?:header|footer)\d+\.xml$/.test(entryName)) {
      try {
        const extraXml = reader().toString('utf8')
        const extraText = normalizeText(
          (extraXml.match(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g) || [])
            .map((tag) => stripXmlTags(tag))
            .join(' '),
        )
        if (extraText && !text.includes(extraText)) {
          sections.push({ label: entryName.includes('header') ? '页眉' : '页脚', text: extraText })
        }
      } catch {
        // 忽略可选页眉页脚解析异常
      }
    }
  }
  return sections
}

function parseSharedStrings(xml) {
  const strings = []
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g
  let siMatch
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1]
    const texts = []
    const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
    let tMatch
    while ((tMatch = tRegex.exec(inner)) !== null) {
      texts.push(decodeXmlEntities(tMatch[1]))
    }
    strings.push(texts.join(''))
  }
  return strings
}

function parseWorkbookSheets(entries) {
  const wbReader = entries.get('xl/workbook.xml')
  const relsReader = entries.get('xl/_rels/workbook.xml.rels')
  const sheets = []
  const relMap = new Map()

  if (relsReader) {
    const relsXml = relsReader().toString('utf8')
    const relRegex = /<Relationship\b([^>]*)\/?>/g
    let m
    while ((m = relRegex.exec(relsXml)) !== null) {
      const attrs = m[1]
      const id = (attrs.match(/\bId="([^"]+)"/) || [])[1]
      const target = (attrs.match(/\bTarget="([^"]+)"/) || [])[1]
      if (id && target) {
        const cleanTarget = target.startsWith('/')
          ? target.slice(1)
          : target.startsWith('xl/')
            ? target
            : `xl/${target.replace(/^\.\//, '')}`
        relMap.set(id, cleanTarget)
      }
    }
  }

  if (wbReader) {
    const wbXml = wbReader().toString('utf8')
    const sheetRegex = /<sheet\b([^>]*)\/?>/g
    let m
    let fallbackIdx = 1
    while ((m = sheetRegex.exec(wbXml)) !== null) {
      const attrs = m[1]
      const sheetName = decodeXmlEntities((attrs.match(/\bname="([^"]+)"/) || [])[1] || `Sheet${fallbackIdx}`)
      const rid = (attrs.match(/\br:id="([^"]+)"/) || [])[1]
      const path = (rid && relMap.get(rid)) || `xl/worksheets/sheet${fallbackIdx}.xml`
      sheets.push({ name: sheetName, path })
      fallbackIdx += 1
    }
  }

  if (sheets.length === 0) {
    const fallbackPaths = [...entries.keys()]
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
      .sort((a, b) => {
        const na = Number((a.match(/(\d+)/) || [])[1] || 0)
        const nb = Number((b.match(/(\d+)/) || [])[1] || 0)
        return na - nb
      })
    for (let i = 0; i < fallbackPaths.length; i++) {
      sheets.push({ name: `Sheet${i + 1}`, path: fallbackPaths[i] })
    }
  }
  return sheets
}

function parseXlsxBuffer(buffer) {
  const entries = extractZipEntries(buffer)
  const sharedStrings = entries.has('xl/sharedStrings.xml')
    ? parseSharedStrings(entries.get('xl/sharedStrings.xml')().toString('utf8'))
    : []
  const sheets = parseWorkbookSheets(entries)
  const sections = []

  for (const sheet of sheets) {
    const reader = entries.get(sheet.path)
    if (!reader) continue
    const xml = reader().toString('utf8')
    const rowLines = []
    const rowRegex = /<row\b([^>]*)>([\s\S]*?)<\/row>/g
    let rMatch
    let rowFallback = 0
    while ((rMatch = rowRegex.exec(xml)) !== null) {
      rowFallback += 1
      const rowNum = Number((rMatch[1].match(/\br="(\d+)"/) || [])[1] || rowFallback)
      const rowBody = rMatch[2]
      const cellValues = []
      const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
      let cMatch
      while ((cMatch = cellRegex.exec(rowBody)) !== null) {
        const attrs = cMatch[1]
        const inner = cMatch[2] || ''
        const type = (attrs.match(/\bt="([^"]+)"/) || [])[1] || ''
        let val = ''
        if (type === 's') {
          const idxStr = (inner.match(/<v[^>]*>([\s\S]*?)<\/v>/) || [])[1]
          const idx = Number(idxStr)
          val = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : ''
        } else if (type === 'inlineStr') {
          val = (inner.match(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g) || []).map((t) => stripXmlTags(t)).join('')
        } else if (type === 'b') {
          const b = (inner.match(/<v[^>]*>([\s\S]*?)<\/v>/) || [])[1]
          val = b === '1' ? '是' : '否'
        } else {
          const v = (inner.match(/<v[^>]*>([\s\S]*?)<\/v>/) || [])[1]
          val = v !== undefined ? decodeXmlEntities(v) : ''
        }
        val = String(val).replace(/\s+/g, ' ').trim()
        if (val) cellValues.push(val)
      }
      if (cellValues.length > 0) {
        rowLines.push(`第${rowNum}行: ${cellValues.join(' | ')}`)
      }
    }
    if (rowLines.length > 0) {
      sections.push({
        label: `Sheet: ${sheet.name}`,
        text: normalizeText(rowLines.join('\n')),
      })
    }
  }
  return sections
}

function parsePptxBuffer(buffer) {
  const entries = extractZipEntries(buffer)
  const slidePaths = [...entries.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => {
      const na = Number((a.match(/slide(\d+)\.xml/) || [])[1] || 0)
      const nb = Number((b.match(/slide(\d+)\.xml/) || [])[1] || 0)
      return na - nb
    })

  const sections = []
  for (const slidePath of slidePaths) {
    const pageNum = Number((slidePath.match(/slide(\d+)\.xml/) || [])[1] || sections.length + 1)
    const xml = entries.get(slidePath)().toString('utf8')
    const prepared = xml
      .replace(/<a:br[^>]*\/>/g, '\n')
      .replace(/<\/a:p>/g, '\n')
    const parts = []
    const regex = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|(\n)/g
    let m
    while ((m = regex.exec(prepared)) !== null) {
      if (m[1] !== undefined) parts.push(decodeXmlEntities(m[1]))
      else if (m[2] !== undefined) parts.push('\n')
    }
    const text = normalizeText(parts.join(''))
    if (text) {
      sections.push({ label: `第${pageNum}页`, text })
    }
  }
  return sections
}

function splitPagesToSections(rawText) {
  const pages = String(rawText || '').split('\f')
  const sections = []
  for (let i = 0; i < pages.length; i++) {
    const cleaned = normalizeText(pages[i])
    if (cleaned) {
      sections.push({ label: `第${i + 1}页`, text: cleaned })
    }
  }
  return sections
}

function extractPdfViaPdftotext(tmpFile) {
  const stdout = execFileSync('pdftotext', ['-enc', 'UTF-8', tmpFile, '-'], {
    timeout: 15_000,
    maxBuffer: 20 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
  })
  return splitPagesToSections(stdout)
}

function extractPdfViaMacPdfKit(tmpFile) {
  if (process.platform !== 'darwin') return []
  const jxa = [
    'ObjC.import("PDFKit");',
    'ObjC.import("Foundation");',
    'function run(argv) {',
    '  var url = $.NSURL.fileURLWithPath(argv[0]);',
    '  var doc = $.PDFDocument.alloc.initWithURL(url);',
    '  if (!doc || doc.isNil()) return "";',
    '  var count = doc.pageCount;',
    '  var out = [];',
    '  for (var i = 0; i < count; i++) {',
    '    var page = doc.pageAtIndex(i);',
    '    var str = page ? page.string : null;',
    '    out.push(str && !str.isNil() ? ObjC.unwrap(str) : "");',
    '  }',
    '  return out.join("\\f");',
    '}',
  ].join('\n')
  const stdout = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', jxa, tmpFile], {
    timeout: 20_000,
    maxBuffer: 20 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
  })
  return splitPagesToSections(stdout)
}

function decodePdfLiteralString(raw) {
  const out = []
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === '\\' && i + 1 < raw.length) {
      i += 1
      const next = raw[i]
      if (next === 'n') out.push('\n')
      else if (next === 'r') out.push('\r')
      else if (next === 't') out.push('\t')
      else if (next === 'b') out.push('\b')
      else if (next === 'f') out.push('\f')
      else if (/[0-7]/.test(next)) {
        let oct = next
        if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) oct += raw[++i]
        if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) oct += raw[++i]
        out.push(String.fromCharCode(parseInt(oct, 8)))
      } else {
        out.push(next)
      }
    } else {
      out.push(ch)
    }
  }
  return out.join('')
}

function extractPdfViaJsFallback(buffer) {
  // 纯 JS 兜底提取未加密 PDF 中的 FlateDecode/明文 BT...ET 文本块
  const binaryStr = buffer.toString('latin1')
  const chunks = []
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g
  let sm
  while ((sm = streamRegex.exec(binaryStr)) !== null) {
    const rawSlice = Buffer.from(sm[1], 'latin1')
    let decoded = ''
    try {
      decoded = inflateSync(rawSlice, { maxOutputLength: 8 * 1024 * 1024 }).toString('latin1')
    } catch {
      decoded = sm[1]
    }
    if (!decoded.includes('BT') || !decoded.includes('ET')) continue
    const btRegex = /BT([\s\S]*?)ET/g
    let bt
    while ((bt = btRegex.exec(decoded)) !== null) {
      const block = bt[1]
      const strRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj|\[([\s\S]*?)\]\s*TJ/g
      let st
      while ((st = strRegex.exec(block)) !== null) {
        if (st[1] !== undefined) {
          chunks.push(decodePdfLiteralString(st[1]))
        } else if (st[2] !== undefined) {
          const innerRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g
          let it
          while ((it = innerRegex.exec(st[2])) !== null) {
            chunks.push(decodePdfLiteralString(it[1]))
          }
        }
      }
      chunks.push('\n')
    }
  }
  const text = normalizeText(chunks.join(''))
  return text ? [{ label: '正文', text }] : []
}

function parsePdfBufferLocal(buffer) {
  let tmpDir = ''
  let sections = []
  let parserDetail = 'js-pdf-stream'
  try {
    tmpDir = mkdtempSync(join(tmpdir(), 'dsh-live-meeting-pdf-'))
    const tmpFile = join(tmpDir, `${randomUUID()}.pdf`)
    writeFileSync(tmpFile, buffer)

    try {
      sections = extractPdfViaPdftotext(tmpFile)
      if (countEffectiveChars(sections.map((s) => s.text).join('')) > 0) {
        parserDetail = 'pdftotext'
      }
    } catch {
      // 未安装 pdftotext 或执行失败，继续下一层
    }

    if (countEffectiveChars(sections.map((s) => s.text).join('')) < MIN_PDF_TEXT_CHARS && process.platform === 'darwin') {
      try {
        const macSections = extractPdfViaMacPdfKit(tmpFile)
        if (countEffectiveChars(macSections.map((s) => s.text).join('')) > countEffectiveChars(sections.map((s) => s.text).join(''))) {
          sections = macSections
          parserDetail = 'macos-pdfkit'
        }
      } catch {
        // PDFKit 调用失败则回退纯 JS 提取
      }
    }
  } finally {
    if (tmpDir) {
      try { rmSync(tmpDir, { recursive: true, force: true }) } catch {}
    }
  }

  if (countEffectiveChars(sections.map((s) => s.text).join('')) < MIN_PDF_TEXT_CHARS) {
    try {
      const jsSections = extractPdfViaJsFallback(buffer)
      if (countEffectiveChars(jsSections.map((s) => s.text).join('')) > countEffectiveChars(sections.map((s) => s.text).join(''))) {
        sections = jsSections
        parserDetail = 'js-pdf-stream'
      }
    } catch {
      // 忽略兜底异常
    }
  }

  const totalChars = countEffectiveChars(sections.map((s) => s.text).join(''))
  const scannedLikely = totalChars < MIN_PDF_TEXT_CHARS
  return {
    sections,
    parserDetail,
    scannedLikely,
    warning: scannedLikely
      ? '疑似扫描版图片 PDF，本地未提取到足够文字（可在设置中配置远程解析 API，或先转为文字版后上传）'
      : '',
  }
}

function parseLocalBuffer({ name, buffer }) {
  const ext = extname(String(name || '')).toLowerCase()
  if (TEXT_EXTENSIONS.has(ext)) {
    const text = normalizeText(decodeTextBuffer(buffer))
    return {
      sections: text ? [{ label: ext === '.csv' || ext === '.tsv' ? '表格内容' : '正文', text }] : [],
      source: 'local',
      parserDetail: 'text',
      scannedLikely: false,
      warning: text ? '' : '文件内容为空',
    }
  }
  if (HTML_EXTENSIONS.has(ext)) {
    const text = extractHtmlText(decodeTextBuffer(buffer))
    return {
      sections: text ? [{ label: '正文', text }] : [],
      source: 'local',
      parserDetail: 'html',
      scannedLikely: false,
      warning: text ? '' : 'HTML 文件未提取到正文文字',
    }
  }
  if (ext === '.docx') {
    const sections = parseDocxBuffer(buffer)
    return {
      sections,
      source: 'local',
      parserDetail: 'docx',
      scannedLikely: false,
      warning: sections.length === 0 ? 'DOCX 未提取到文字内容' : '',
    }
  }
  if (ext === '.xlsx') {
    const sections = parseXlsxBuffer(buffer)
    return {
      sections,
      source: 'local',
      parserDetail: 'xlsx',
      scannedLikely: false,
      warning: sections.length === 0 ? 'XLSX 未提取到单元格文字' : '',
    }
  }
  if (ext === '.pptx') {
    const sections = parsePptxBuffer(buffer)
    return {
      sections,
      source: 'local',
      parserDetail: 'pptx',
      scannedLikely: false,
      warning: sections.length === 0 ? 'PPTX 未提取到文字内容' : '',
    }
  }
  if (ext === '.pdf') {
    const pdf = parsePdfBufferLocal(buffer)
    return { ...pdf, source: 'local' }
  }
  throw new Error(`暂不支持本地解析该文件格式: ${ext || '未知扩展名'}`)
}

function validateRemoteUrl(rawUrl) {
  const urlStr = String(rawUrl || '').trim()
  if (!urlStr) throw new Error('远程解析 API 地址不能为空')
  let parsed
  try {
    parsed = new URL(urlStr)
  } catch {
    throw new Error('远程解析 API 地址格式无效')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('远程解析 API 地址仅支持 http:// 或 https://')
  }
  return parsed.toString()
}

function buildRemoteAuthHeaders(settings) {
  const headers = {}
  const apiKey = String(settings?.remoteParserApiKey || '').trim()
  if (apiKey) {
    const headerName = String(settings?.remoteParserAuthHeader || 'Authorization').trim() || 'Authorization'
    if (headerName.toLowerCase() === 'authorization' && !/^(?:Bearer|Basic)\s+/i.test(apiKey)) {
      headers[headerName] = `Bearer ${apiKey}`
    } else {
      headers[headerName] = apiKey
    }
  }
  return headers
}

function extractSectionsFromRemotePayload(payload) {
  if (typeof payload === 'string') {
    const text = normalizeText(payload)
    return text ? [{ label: '远程解析正文', text }] : []
  }
  if (!payload || typeof payload !== 'object') return []

  const pickArray = Array.isArray(payload.pages)
    ? { list: payload.pages, prefix: '第', suffix: '页' }
    : Array.isArray(payload.data?.pages)
      ? { list: payload.data.pages, prefix: '第', suffix: '页' }
      : Array.isArray(payload.chunks)
        ? { list: payload.chunks, prefix: '片段', suffix: '' }
        : Array.isArray(payload.data?.chunks)
          ? { list: payload.data.chunks, prefix: '片段', suffix: '' }
          : null

  if (pickArray && pickArray.list.length > 0) {
    const sections = []
    for (let i = 0; i < pickArray.list.length; i++) {
      const item = pickArray.list[i]
      const raw = typeof item === 'string'
        ? item
        : (item?.markdown || item?.text || item?.content || '')
      const cleaned = normalizeText(raw)
      if (!cleaned) continue
      const label = (typeof item === 'object' && item?.label)
        ? String(item.label)
        : (typeof item === 'object' && Number.isFinite(Number(item?.page)))
          ? `第${Number(item.page)}页`
          : `${pickArray.prefix}${i + 1}${pickArray.suffix}`
      sections.push({ label, text: cleaned })
    }
    if (sections.length > 0) return sections
  }

  const candidates = [
    payload.markdown,
    payload.text,
    payload.content,
    payload.data?.markdown,
    payload.data?.text,
    payload.data?.content,
    payload.result?.markdown,
    payload.result?.text,
    payload.result?.content,
  ]
  for (const cand of candidates) {
    if (typeof cand === 'string' && cand.trim()) {
      return [{ label: '远程解析正文', text: normalizeText(cand) }]
    }
  }
  return []
}

async function callRemoteParserApi({ name, mimeType, buffer }, settings, signal) {
  const url = validateRemoteUrl(settings?.remoteParserUrl)
  const format = settings?.remoteParserFormat === 'json' ? 'json' : 'multipart'
  const headers = buildRemoteAuthHeaders(settings)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REMOTE_PARSE_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    let body
    if (format === 'json') {
      headers['content-type'] = 'application/json'
      body = JSON.stringify({
        filename: name,
        mimeType: mimeType || 'application/octet-stream',
        contentBase64: buffer.toString('base64'),
      })
    } else {
      const form = new FormData()
      const blob = new Blob([buffer], { type: mimeType || 'application/octet-stream' })
      form.append('file', blob, name)
      body = form
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal,
    })
    const contentType = res.headers.get('content-type') || ''
    const rawText = await res.text()
    if (!res.ok) {
      throw new Error(`远程解析 API 返回 HTTP ${res.status}: ${rawText.slice(0, 160)}`)
    }
    let sections
    if (contentType.includes('application/json')) {
      let parsed
      try {
        parsed = JSON.parse(rawText)
      } catch {
        parsed = rawText
      }
      sections = extractSectionsFromRemotePayload(parsed)
    } else {
      const trimmed = rawText.trim()
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          sections = extractSectionsFromRemotePayload(JSON.parse(trimmed))
        } catch {
          sections = extractSectionsFromRemotePayload(trimmed)
        }
      } else {
        sections = extractSectionsFromRemotePayload(trimmed)
      }
    }
    if (sections.length === 0) {
      throw new Error('远程解析 API 响应中未找到有效文本字段（支持 markdown/text/content/pages/chunks）')
    }
    return {
      sections,
      source: 'remote',
      parserDetail: `remote-${format}`,
      scannedLikely: false,
      warning: '',
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * 解析上传的参考文档（支持本地零依赖 + 可选远程解析 API 策略）。
 */
export async function parseDocument({ name, mimeType, buffer }, settings = {}, signal) {
  const safeName = String(name || 'document').trim() || 'document'
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  const ext = extname(safeName).toLowerCase()
  const remoteReady = Boolean(settings?.remoteParserEnabled && String(settings?.remoteParserUrl || '').trim())
  const mode = settings?.remoteParserMode === 'always' ? 'always' : 'fallback'

  if (remoteReady && mode === 'always') {
    try {
      const remoteResult = await callRemoteParserApi({ name: safeName, mimeType, buffer: buf }, settings, signal)
      return { name: safeName, ext, mimeType: mimeType || '', ...remoteResult }
    } catch (remoteErr) {
      try {
        const localFallback = parseLocalBuffer({ name: safeName, buffer: buf })
        const errMsg = remoteErr instanceof Error ? remoteErr.message : String(remoteErr)
        return {
          name: safeName,
          ext,
          mimeType: mimeType || '',
          ...localFallback,
          warning: localFallback.warning
            ? `${localFallback.warning}；远程解析失败已回退本地：${errMsg}`
            : `远程解析失败，已回退本地解析：${errMsg}`,
        }
      } catch {
        throw remoteErr
      }
    }
  }

  let localResult = null
  let localError = null
  try {
    localResult = parseLocalBuffer({ name: safeName, buffer: buf })
  } catch (err) {
    localError = err
  }

  const needRemoteFallback = remoteReady && (!localResult || localResult.scannedLikely || localResult.sections.length === 0)
  if (needRemoteFallback) {
    try {
      const remoteResult = await callRemoteParserApi({ name: safeName, mimeType, buffer: buf }, settings, signal)
      return { name: safeName, ext, mimeType: mimeType || '', ...remoteResult }
    } catch (remoteErr) {
      const errMsg = remoteErr instanceof Error ? remoteErr.message : String(remoteErr)
      if (localResult) {
        return {
          name: safeName,
          ext,
          mimeType: mimeType || '',
          ...localResult,
          warning: localResult.warning
            ? `${localResult.warning}；尝试远程解析失败：${errMsg}`
            : `尝试远程解析失败：${errMsg}`,
        }
      }
      throw new Error(`本地与远程解析均失败：${errMsg}`)
    }
  }

  if (localError) throw localError
  return { name: safeName, ext, mimeType: mimeType || '', ...localResult }
}

/**
 * 测试远程文档解析 API 的连通性（不回显任何 API Key）。
 */
export async function testRemoteParser(settings = {}, signal) {
  const start = Date.now()
  let url
  try {
    url = validateRemoteUrl(settings?.remoteParserUrl)
  } catch (err) {
    return { ok: false, status: 0, latencyMs: 0, message: err instanceof Error ? err.message : String(err) }
  }

  const headers = buildRemoteAuthHeaders(settings)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REMOTE_TEST_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    let res = await fetch(url, { method: 'HEAD', headers, signal: controller.signal })
    if (res.status === 405 || res.status === 501) {
      res = await fetch(url, { method: 'GET', headers, signal: controller.signal })
    }
    const latencyMs = Date.now() - start
    // 400/404/405/415/422 说明服务器已可达并响应了 HTTP（不少解析接口仅接收 POST）
    const reachable = res.status < 500 && res.status !== 401 && res.status !== 403
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        message: `服务器已响应 HTTP ${res.status}，请检查认证头或 API Key`,
      }
    }
    if (res.status >= 500) {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        message: `服务器返回错误 HTTP ${res.status}`,
      }
    }
    return {
      ok: reachable,
      status: res.status,
      latencyMs,
      message: res.ok
        ? `连接成功（HTTP ${res.status}，${latencyMs}ms）`
        : `服务可达（HTTP ${res.status}，${latencyMs}ms；若该接口仅接受 POST 上传，属正常响应）`,
    }
  } catch (err) {
    const latencyMs = Date.now() - start
    const msg = err?.name === 'AbortError'
      ? `连接超时（>${REMOTE_TEST_TIMEOUT_MS}ms）`
      : (err instanceof Error ? err.message : String(err))
    return { ok: false, status: 0, latencyMs, message: `无法连接远程服务器：${msg}` }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
