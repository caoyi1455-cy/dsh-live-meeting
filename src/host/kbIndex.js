/**
 * 临时知识库分块、中文+拼音双通道 BM25 内存检索、专词提取/同音秒纠与一级问句预筛（零依赖、毫秒级）。
 */
import { charToPinyin, textToPinyinList, toFuzzyPinyin } from '../shared/pinyin.js'
import { parseGlossaryRules } from '../shared/glossary.js'

const STOP_BIGRAMS = new Set([
  '我们', '你们', '他们', '这个', '那个', '这些', '那些', '什么', '怎么', '为什么',
  '可以', '没有', '不是', '就是', '还是', '因为', '所以', '但是', '如果', '然后',
  '现在', '刚才', '一下', '一个', '一些', '已经', '觉得', '知道', '时候', '进行',
  '关于', '以及', '还有', '或者', '需要', '应该', '可能', '比较', '非常', '大家',
  '这边', '那边', '上面', '下面', '里面', '外面', '东西', '问题', '情况', '事情',
  '一下', '看看', '说说', '问下', '请问', '那个', '就是', '然后', '那个', '啊这',
])

const EXPLICIT_QUESTION_PATTERNS = [
  /[?？]/,
  /(?:吗|呢|么)[。！!，,\s]*$/,
  /(?:多少|几[个项天月年万亿吨元次套台批条家]|哪[里个些位家天月年]|何时|什么时候|多久|多长|多大|多高|多贵|多远)/,
  /(?:怎么(?:办|样|做|算|定|写|走|填|批|处理)|如何|为何|为什么)/,
  /(?:谁来?|哪位)(?:负责|跟进|牵头|签字|批|管|做|对接)/,
  /(?:是否|有没有|能不能|可不可以|行不行|对不对|是不是|准不准|会不会)/,
  /(?:到底|究竟|具体)(?:是|有|要|按|怎么)/,
]

const LOOKUP_INTENT_PATTERNS = [
  /(?:查一下|帮我查|翻一下|看下|看看)(?:资料|文件|合同|方案|表格|表里|清单|纪要|ppt|pdf|文档|报告|报价)/i,
  /(?:合同|方案|文件|资料|表格|清单|预算|报价|协议|纪要|标准|规范|报告|ppt|pdf)(?:里|中|上)(?:写|说|定|规定|要求|列|记|给|是)/i,
  /(?:原文|条款|依据|出处|标准|参数|指标|报价|单价|预算|总额|工期|周期|节点|截止|日期|面积|产能|比例|税率|折扣|违约金|保证金|付款|交期|型号|编号)/,
]

const NOISE_QUESTION_PATTERNS = [
  /^(?:喂+|哈喽|你好|大家好|那个|哎|哦)[,，\s]*(?:能?听(?:得到|得见|得清|得着|见|到)吗|有声音吗|声音正常吗|能?看到(?:屏幕)?吗|屏幕看到了吗|开始了吗|好了吗|可以了吗|在吗|在线吗)[?？。！!\s]*$/i,
  /^(?:能?听(?:得到|得见|得清|得着|见|到)吗|有声音吗|声音正常吗|能?看到(?:屏幕)?吗|屏幕看到了吗|开始了吗|好了吗|可以了吗|在吗|对不对啊?|是吧|对吧|行不行啊?)[?？。！!\s]*$/i,
]

// 仅过滤无实质业务信息的纯寒暄/极短应答（高召回模式下其余实质陈述句均放行检索）
const FILLER_UTTERANCE_PATTERNS = [
  /^(?:(?:嗯+|哦+|啊+|呃+|好[的呀啊吧]?|行[吧啊]?|明白[了呀]?|收到[了呀]?|没问题|可以[的啊]?|对对[对]?|是的[呀啊]?|没错|谢谢(?:大家)?|辛苦[了啦]?|不客气|没事|继续[吧]?|下一个|下一页|请讲|开始吧|散会[吧]?|再见|拜拜|大家(?:早上好|上午好|下午好|晚上好|好)|我们继续(?:看下一页|往下看)?|继续看下一页)[，,。！!？?\s]*)+$/i,
]

/**
 * 将文档按段落/换行分块（目标 ~650 字，上限 900 字，相邻块保留 ~100 字重叠）。
 * @param {string} docId
 * @param {string} docName
 * @param {Array<{ label?: string, text: string }>} sections
 * @param {{ targetChars?: number, maxChars?: number, overlapChars?: number }} [opts]
 */
export function chunkDocumentSections(docId, docName, sections, opts = {}) {
  const targetChars = opts.targetChars ?? 650
  const maxChars = opts.maxChars ?? 900
  const overlapChars = opts.overlapChars ?? 100
  const chunks = []
  let globalIdx = 0

  const pushChunk = (label, rawText) => {
    const cleaned = String(rawText || '').trim()
    if (!cleaned) return
    globalIdx += 1
    chunks.push({
      id: `${docId}_c${globalIdx}`,
      docId,
      docName,
      label: label || `片段${globalIdx}`,
      index: globalIdx,
      text: cleaned,
      charCount: cleaned.length,
    })
  }

  for (const section of Array.isArray(sections) ? sections : []) {
    const text = String(section?.text || '').trim()
    if (!text) continue
    const label = String(section?.label || '正文').trim()

    if (text.length <= maxChars) {
      pushChunk(label, text)
      continue
    }

    const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter(Boolean)
    let buf = ''

    const flushAndCarry = () => {
      if (!buf.trim()) return
      pushChunk(label, buf)
      const tail = buf.length > overlapChars ? buf.slice(-overlapChars).trim() : ''
      buf = tail
    }

    for (const para of paragraphs) {
      if (para.length > maxChars) {
        if (buf.trim()) flushAndCarry()
        let start = 0
        while (start < para.length) {
          const end = Math.min(para.length, start + targetChars)
          pushChunk(label, para.slice(start, end))
          if (end >= para.length) break
          start = Math.max(start + 1, end - overlapChars)
        }
        buf = ''
        continue
      }
      const next = buf ? `${buf}\n${para}` : para
      if (next.length > maxChars) {
        flushAndCarry()
        const withOverlap = buf ? `${buf}\n${para}` : para
        if (withOverlap.length <= maxChars) {
          buf = withOverlap
        } else {
          pushChunk(label, para)
          buf = para.slice(-overlapChars)
        }
      } else {
        buf = next
        if (buf.length >= targetChars) {
          flushAndCarry()
        }
      }
    }
    if (buf.trim() && buf.trim().length > overlapChars * 0.5) {
      // 防止最后只剩下上一块的纯重叠尾巴
      const prev = chunks[chunks.length - 1]
      if (!prev || prev.docId !== docId || prev.label !== label || !prev.text.endsWith(buf.trim())) {
        pushChunk(label, buf)
      }
    }
  }
  return chunks
}

// 日常高频双字词保护表：做双字专词同音校正时绝不误改这些日常词语
const COMMON_DAILY_BIGRAMS = new Set([
  '我们', '你们', '他们', '咱们', '大家', '自己', '这个', '那个', '这些', '那些',
  '什么', '怎么', '哪儿', '哪里', '哪个', '哪些', '多少', '几个', '何时', '为何',
  '可以', '没有', '不是', '就是', '还是', '因为', '所以', '但是', '如果', '然后',
  '现在', '刚才', '之前', '之后', '以后', '以前', '今天', '明天', '昨天', '今年',
  '一下', '一个', '一些', '已经', '觉得', '知道', '时候', '进行', '关于', '以及',
  '还有', '或者', '需要', '应该', '可能', '比较', '非常', '这边', '那边', '上面',
  '下面', '里面', '外面', '东西', '问题', '情况', '事情', '主要', '重要', '明确',
  '确认', '核对', '落实', '完成', '开始', '结束', '继续', '准备', '安排', '计划',
  '项目', '会议', '公司', '单位', '部门', '领导', '同事', '工作', '任务', '时间',
  '日期', '节点', '进度', '方案', '报告', '合同', '协议', '清单', '报价', '预算',
  '金额', '万元', '亿元', '设备', '技术', '参数', '标准', '要求', '规定', '流程',
  '附件', '文件', '资料', '文档', '表格', '系统', '数据', '信息', '结果', '分析',
  '讨论', '沟通', '协调', '推进', '跟进', '负责', '对接', '检查', '审核', '审批',
  '通过', '同意', '不同', '建议', '意见', '关注', '注意', '确保', '保证', '影响',
  '解决', '处理', '优化', '调整', '修改', '更新', '补充', '说明', '介绍', '总结',
  '纪要', '记录', '重点', '核心', '总体', '整体', '基本', '具体', '详细', '简单',
  '预计', '拟定', '计划', '实际', '目前', '后续', '近期', '本期', '一期', '二期',
  '地方', '位置', '面积', '产能', '产量', '投资', '成本', '费用', '价格', '单价',
  '数量', '比例', '周期', '工期', '交期', '质保', '安全', '环保', '质量', '效率',
  '现场', '施工', '进场', '开工', '试产', '投产', '验收', '采购', '招标', '设计',
  '是否', '能否', '是否', '如果', '虽然', '同时', '另外', '此外', '并且', '而且',
  '第一', '第二', '第三', '各位', '请问', '谢谢', '好的', '行啊', '没事', '行吧',
  '其他', '其余', '全部', '所有', '部分', '相关', '对应', '符合', '满足', '达到',
  '存在', '出现', '发生', '产生', '形成', '提供', '支持', '使用', '采用', '实现',
  '管理', '建设', '生产', '运行', '维护', '开发', '测试', '部署', '上线', '发布',
  '地区', '地域', '地面', '地下', '地址', '地图', '场地', '基地', '土地', '用地',
  '鱼线', '预先', '雨线', '语音', '预测', '预期', '预算', '原来', '原因', '原则',
  '主抓', '注资', '注意', '住址', '主力', '主要', '主持', '主动', '逐步', '逐渐',
  '底价', '底下', '底部', '低价', '抵抗', '典型', '调研', '调整', '交付', '交货',
  '研究', '严格', '严重', '延迟', '延期', '沿用', '验收', '研发', '颜色', '眼睛',
])

const GENERIC_TERM_FRAGMENTS = /^(?:本项目|该项目|本段|本文|本次|会议|纪要|方案|报告|文件|资料|附件|工作|任务|情况|问题|时间|日期|节点|进度|安排|要求|说明|通用|流程|清单|表格|页面|第.{1,3}[页行章节条]|sheet|pdf|docx|xlsx|pptx|txt|md)$/i

/**
 * 面向中英文混合业务资料的轻量分词：
 * - 英文/数字/版本号/百分比/日期词元（小写）
 * - 连续中文片段的 2-gram 与 3-gram（过滤口语停用二元词）
 * - 可选 includePinyin：额外生成无调拼音二元词（py:）与模糊口音二元词（fz:）实现双通道抗错字召回
 * @param {string} text
 * @param {{ includePinyin?: boolean }} [opts]
 * @returns {string[]}
 */
export function tokenizeForSearch(text, { includePinyin = false } = {}) {
  const input = String(text || '').toLowerCase()
  const tokens = []

  // 英文、数字、版本号、日期、编号词元
  const asciiMatches = input.match(/[a-z0-9]+(?:[._\-/%][a-z0-9]+)*/g) || []
  for (const tok of asciiMatches) {
    if (tok.length >= 2 || /\d/.test(tok)) {
      tokens.push(tok)
    }
  }

  // 中文连续串生成 2-gram / 3-gram（及可选拼音/模糊音 2-gram）
  const cjkRuns = input.match(/[\u4e00-\u9fff]+/g) || []
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.push(run)
      continue
    }
    for (let i = 0; i < run.length - 1; i++) {
      const bi = run.slice(i, i + 2)
      if (!STOP_BIGRAMS.has(bi)) tokens.push(bi)
    }
    if (run.length >= 3) {
      for (let i = 0; i < run.length - 2; i++) {
        tokens.push(run.slice(i, i + 3))
      }
    }
    if (includePinyin && run.length >= 2) {
      const pyList = textToPinyinList(run)
      for (let i = 0; i < pyList.length - 1; i++) {
        const bi = run.slice(i, i + 2)
        if (STOP_BIGRAMS.has(bi)) continue
        const p1 = pyList[i]
        const p2 = pyList[i + 1]
        if (!p1 || !p2) continue
        tokens.push(`py:${p1}_${p2}`)
        const f1 = toFuzzyPinyin(p1)
        const f2 = toFuzzyPinyin(p2)
        if (f1 !== p1 || f2 !== p2) {
          tokens.push(`fz:${f1}_${f2}`)
        }
      }
    }
  }
  return tokens
}

/**
 * 从术语表、会议标题与参考资料中自动提取本场高频专有名词（供同音秒纠、热词透传与 Prompt 提示）。
 * @param {{ title?: string, docs?: Array<{ name?: string, chunks?: Array<{ text: string }> }>, glossaryText?: string, maxTerms?: number }} opts
 * @returns {string[]}
 */
export function extractDomainTerms({ title = '', docs = [], glossaryText = '', maxTerms = 40 } = {}) {
  const scores = new Map()
  const addTerm = (raw, weight = 1) => {
    const clean = String(raw || '').trim()
    if (!clean) return
    if (clean.length < 2 || clean.length > 16) return
    if (/^\d+$/.test(clean)) return
    if (GENERIC_TERM_FRAGMENTS.test(clean)) return
    if (/^[\u4e00-\u9fff]{2}$/.test(clean) && COMMON_DAILY_BIGRAMS.has(clean)) return
    if (STOP_BIGRAMS.has(clean)) return
    scores.set(clean, (scores.get(clean) || 0) + weight)
  }

  // 1) 用户术语表正词最高优先级
  for (const rule of parseGlossaryRules(glossaryText)) {
    addTerm(rule.to, 200)
  }

  const scanText = (text, baseWeight) => {
    const s = String(text || '')
    // 英文/品牌/设备型号（如 AlphaMill、MODEL-9000）
    const enTerms = s.match(/\b[A-Za-z][A-Za-z0-9._/-]{3,18}\b/g) || []
    for (const et of enTerms) {
      if (/^(?:https?|www|json|html|true|false|null|none|sheet|page|file|auto|text)$/i.test(et)) continue
      addTerm(et, baseWeight + 2)
    }
    // 中文连续词组提取 2~6 字候选专词
    const runs = s.match(/[\u4e00-\u9fff]{2,14}/g) || []
    for (const run of runs) {
      // 完整短名词优先
      if (run.length >= 2 && run.length <= 6) {
        addTerm(run, baseWeight + 1)
      }
      // 抽 2~4 字子词（重点保留含常见工业/地名/组织后缀或文档高频片段）
      for (const len of [4, 3, 2]) {
        if (run.length < len) continue
        for (let i = 0; i <= run.length - len; i++) {
          const sub = run.slice(i, i + len)
          if (len === 2 && COMMON_DAILY_BIGRAMS.has(sub)) continue
          if (STOP_BIGRAMS.has(sub)) continue
          if (/[的了吗呢吧啊哦呀和与及在是于为对把被从到按以]$/.test(sub)) continue
          if (/^[的了吗呢吧啊哦呀和与及在是于为对把被从到按以]/.test(sub)) continue
          addTerm(sub, baseWeight)
        }
      }
    }
  }

  // 2) 会议标题权重次高
  if (title) scanText(title, 18)

  // 3) 参考资料文件名与正文
  for (const doc of Array.isArray(docs) ? docs : []) {
    const baseName = String(doc?.name || '').replace(/\.[^.]+$/, '')
    if (baseName) scanText(baseName, 14)
    for (const ch of Array.isArray(doc?.chunks) ? doc.chunks.slice(0, 60) : []) {
      scanText(ch?.text || '', 1)
    }
  }

  // 过滤正文低频噪点（权重 < 2 且非用户术语/标题/文件名）
  const candidates = [...scores.entries()]
    .filter(([term, sc]) => {
      if (sc >= 12) return true
      if (/^[A-Za-z]/.test(term)) return sc >= 3
      return term.length >= 3 ? sc >= 3 : sc >= 4
    })
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1]
      return b[0].length - a[0].length
    })

  // 尽量去重被长专词完全包含且分数相近的低价值子串
  const picked = []
  for (const [term, sc] of candidates) {
    if (picked.length >= maxTerms) break
    if (sc < 18 && term.length === 2 && picked.some((p) => p.term.length >= 3 && p.term.includes(term) && p.sc >= sc)) {
      continue
    }
    picked.push({ term, sc })
  }
  return picked.map((p) => p.term)
}

/**
 * 基于本场专有名词表对 ASR 输出做零延迟同音秒纠（耗时 < 0.5ms）。
 * - 中文 3~6 字专词：精确无调拼音滑动匹配直接替换；
 * - 中文 2 字专词：仅在原词不属于日常高频双字保护表时替换，绝不误改普通句子；
 * - 英文专词（≥4 字母）：忽略大小写与中间空白替换。
 * @param {string} text
 * @param {string[]} domainTerms
 * @returns {string}
 */
export function correctTranscriptWithDomainTerms(text, domainTerms) {
  let output = String(text || '')
  if (!output || !Array.isArray(domainTerms) || domainTerms.length === 0) return output

  const cjkByLen = new Map() // len -> Map<pyKey, term>
  const enTerms = []

  for (const rawTerm of domainTerms) {
    const term = String(rawTerm || '').trim()
    if (!term) continue
    if (/^[A-Za-z][A-Za-z0-9._-]{3,18}$/.test(term)) {
      enTerms.push(term)
      continue
    }
    if (/^[\u4e00-\u9fff]{2,6}$/.test(term)) {
      if (term.length === 2 && COMMON_DAILY_BIGRAMS.has(term)) continue
      const pyKey = textToPinyinList(term).join('_')
      if (!pyKey) continue
      if (!cjkByLen.has(term.length)) cjkByLen.set(term.length, new Map())
      const bucket = cjkByLen.get(term.length)
      if (!bucket.has(pyKey)) bucket.set(pyKey, term)
    }
  }

  // 1) 中文同音滑动替换（长词优先）
  if (cjkByLen.size > 0) {
    const lens = [...cjkByLen.keys()].sort((a, b) => b - a)
    output = output.replace(/[\u4e00-\u9fff]{2,}/g, (run) => {
      const chars = [...run]
      const pys = chars.map((c) => charToPinyin(c))
      const out = []
      let i = 0
      while (i < chars.length) {
        let matched = false
        for (const len of lens) {
          if (i + len > chars.length) continue
          const sliceWord = chars.slice(i, i + len).join('')
          if (len === 2 && COMMON_DAILY_BIGRAMS.has(sliceWord)) continue
          const bucket = cjkByLen.get(len)
          const pyKey = pys.slice(i, i + len).join('_')
          const target = bucket.get(pyKey)
          if (target) {
            out.push(target)
            i += len
            matched = true
            break
          }
        }
        if (!matched) {
          out.push(chars[i])
          i += 1
        }
      }
      return out.join('')
    })
  }

  // 2) 英文专词容错替换（如 "alpha mill" -> "AlphaMill"）
  for (const en of enTerms) {
    if (en.length < 4 || !/^[A-Za-z]+$/.test(en)) continue
    const spaced = en.split('').join('\\s*')
    const re = new RegExp(`(?<![A-Za-z0-9])${spaced}(?![A-Za-z0-9])`, 'gi')
    output = output.replace(re, en)
  }

  return output
}

/**
 * 汇总临时资料库中的所有分块。
 * @param {Array<{ chunks?: object[] }>} docs
 */
export function flattenKbChunks(docs) {
  const all = []
  for (const doc of Array.isArray(docs) ? docs : []) {
    if (Array.isArray(doc?.chunks)) {
      for (const ch of doc.chunks) {
        all.push(ch)
      }
    }
  }
  return all
}

/**
 * 生成临时库关键词词表，用于一级本地问句预筛（判断话语是否涉及当前资料）。
 * @param {Array<{ name?: string, chunks?: Array<{ text: string }> }>} docs
 * @param {number} [maxTerms=4000]
 * @returns {Set<string>}
 */
export function buildKbVocabulary(docs, maxTerms = 4000) {
  const freq = new Map()
  for (const doc of Array.isArray(docs) ? docs : []) {
    for (const tok of tokenizeForSearch(doc?.name || '')) {
      if (tok.length >= 2) freq.set(tok, (freq.get(tok) || 0) + 5)
    }
    for (const ch of Array.isArray(doc?.chunks) ? doc.chunks : []) {
      const unique = new Set(tokenizeForSearch(ch?.text || ''))
      for (const tok of unique) {
        if (tok.length >= 2 && !STOP_BIGRAMS.has(tok)) {
          freq.set(tok, (freq.get(tok) || 0) + 1)
        }
      }
    }
  }
  const sorted = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxTerms)
    .map(([term]) => term)
  return new Set(sorted)
}

/**
 * 预构建临时知识库内存检索索引：
 * 在上传/加载资料时一次性完成分词、TF/DF 统计与词表提取，
 * 会中检索 0 磁盘读取、单次耗时 < 1ms。
 * @param {Array<{ id?: string, name?: string, chunks?: object[] }>} docs
 */
export function createKbSearchIndex(docs) {
  const chunks = flattenKbChunks(docs)
  const N = chunks.length
  const totalChars = chunks.reduce((sum, ch) => sum + (ch.charCount || (ch.text || '').length), 0)
  const docTokensList = new Array(N)
  const docTfs = new Array(N)
  const docNamesLower = new Array(N)
  const docTextsLower = new Array(N)
  const df = new Map()
  let totalLen = 0

  for (let i = 0; i < N; i++) {
    const ch = chunks[i]
    const tokens = tokenizeForSearch(`${ch.docName || ''} ${ch.label || ''} ${ch.text || ''}`, { includePinyin: true })
    docTokensList[i] = tokens
    totalLen += tokens.length
    const tf = new Map()
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1)
    docTfs[i] = tf
    for (const uniqueTerm of tf.keys()) {
      df.set(uniqueTerm, (df.get(uniqueTerm) || 0) + 1)
    }
    docNamesLower[i] = String(ch.docName || '').toLowerCase()
    docTextsLower[i] = String(ch.text || '').toLowerCase()
  }

  const avgLen = Math.max(1, N > 0 ? totalLen / N : 1)
  const vocab = buildKbVocabulary(docs)
  const domainTerms = extractDomainTerms({ docs, maxTerms: 40 })
  return {
    docs: Array.isArray(docs) ? docs : [],
    chunks,
    totalChars,
    docTokensList,
    docTfs,
    docNamesLower,
    docTextsLower,
    df,
    avgLen,
    vocab,
    domainTerms,
  }
}

/**
 * 基于预构建索引执行汉字+拼音双通道 BM25 极速检索（k1=1.5, b=0.75）+ 精确数字/文件名加权。
 */
export function searchKbIndex(index, queryText, { topK = 4, minScore = 0.25 } = {}) {
  const chunks = index?.chunks || []
  const N = chunks.length
  if (N === 0) return []
  const rawQuery = String(queryText || '').trim().toLowerCase()
  const qTokens = tokenizeForSearch(rawQuery, { includePinyin: true })
  if (qTokens.length === 0) return []

  const uniqueQ = [...new Set(qTokens)]
  const exactNums = rawQuery.match(/\d+(?:[.\-/%]\d+)*/g) || []
  const { docTokensList, docTfs, docNamesLower, docTextsLower, df, avgLen } = index

  const k1 = 1.5
  const b = 0.75
  const scored = []

  for (let i = 0; i < N; i++) {
    const tf = docTfs[i]
    const tokensLen = docTokensList[i].length
    let score = 0
    for (const q of uniqueQ) {
      const f = tf.get(q) || 0
      if (f === 0) continue
      const n = df.get(q) || 0
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
      const weight = q.startsWith('py:')
        ? 0.65
        : q.startsWith('fz:')
          ? 0.40
          : (q.length >= 3 ? 1.25 : 1.0)
      score += weight * idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (tokensLen / avgLen))))
    }

    const lowerText = docTextsLower[i]
    for (const num of exactNums) {
      if (num.length >= 2 && lowerText.includes(num)) {
        score += 1.2
      }
    }
    const lowerName = docNamesLower[i]
    for (const q of uniqueQ) {
      if (!q.startsWith('py:') && !q.startsWith('fz:') && q.length >= 2 && lowerName.includes(q)) {
        score += 0.65
      }
    }

    if (score >= minScore) {
      scored.push({ chunk: chunks[i], score: Number(score.toFixed(4)) })
    }
  }

  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, topK)
}

/**
 * 内存 BM25 极速检索（兼容直接传分块数组的调用）。
 */
export function searchKbChunks(chunks, queryText, { topK = 8, minScore = 0.5 } = {}) {
  const list = Array.isArray(chunks) ? chunks : []
  if (list.length === 0) return []
  const index = createKbSearchIndex([{ id: '_tmp', name: '', chunks: list }])
  return searchKbIndex(index, queryText, { topK, minScore })
}

/**
 * 基于预构建索引进行紧凑上下文选择（会中低延迟默认 directLimitChars=3500, topK=4, maxContextChars=3200）。
 */
export function selectKbContextFromIndex(
  index,
  queryText,
  { directLimitChars = 3_500, topK = 4, maxContextChars = 3_200 } = {},
) {
  const chunks = index?.chunks || []
  if (chunks.length === 0) {
    return { mode: 'empty', totalChars: 0, refs: [], contextText: '' }
  }
  const totalChars = index.totalChars || 0

  let selected = []
  let mode = 'full'
  if (totalChars <= directLimitChars) {
    selected = chunks.map((chunk) => ({ chunk, score: 1 }))
    mode = 'full'
  } else {
    selected = searchKbIndex(index, queryText, { topK, minScore: 0.25 })
    mode = 'bm25'
  }

  const refs = []
  const blocks = []
  let usedChars = 0
  for (const item of selected) {
    const ch = item.chunk
    const refId = `R${refs.length + 1}`
    const body = String(ch.text || '').trim()
    const block = `[${refId}] 《${ch.docName}》· ${ch.label || `片段${ch.index}`}\n${body}`
    if (blocks.length > 0 && usedChars + block.length > maxContextChars) break
    refs.push({
      refId,
      docId: ch.docId,
      docName: ch.docName,
      label: ch.label || `片段${ch.index}`,
      chunkId: ch.id,
      score: item.score,
      excerpt: body.slice(0, 600),
    })
    blocks.push(block)
    usedChars += block.length
  }

  return {
    mode,
    totalChars,
    refs,
    contextText: blocks.join('\n\n---\n\n'),
  }
}

/**
 * 分级资料上下文选择（兼容直接传 docs 数组的调用）。
 */
export function selectKbContext(docs, queryText, { directLimitChars = 12_000, topK = 8, maxContextChars = 9_500 } = {}) {
  const index = createKbSearchIndex(docs)
  if (index.chunks.length === 0) {
    return { mode: 'empty', totalChars: 0, refs: [], contextText: '' }
  }
  const res = selectKbContextFromIndex(index, queryText, { directLimitChars, topK, maxContextChars })
  if (res.mode === 'bm25' && res.refs.length === 0 && directLimitChars >= 10_000) {
    // 兼容“问会议”等长上下文场景，未命中时兜底附各文档首块作概览
    const seenDocs = new Set()
    const refs = []
    const blocks = []
    let usedChars = 0
    for (const ch of index.chunks) {
      if (seenDocs.has(ch.docId)) continue
      seenDocs.add(ch.docId)
      const refId = `R${refs.length + 1}`
      const body = String(ch.text || '').trim()
      const block = `[${refId}] 《${ch.docName}》· ${ch.label || `片段${ch.index}`}\n${body}`
      if (blocks.length > 0 && usedChars + block.length > maxContextChars) break
      refs.push({
        refId,
        docId: ch.docId,
        docName: ch.docName,
        label: ch.label || `片段${ch.index}`,
        chunkId: ch.id,
        score: 0.1,
        excerpt: body.slice(0, 600),
      })
      blocks.push(block)
      usedChars += block.length
      if (refs.length >= Math.min(4, topK)) break
    }
    return { mode: 'bm25', totalChars: index.totalChars, refs, contextText: blocks.join('\n\n---\n\n') }
  }
  return res
}

/**
 * 一级本地零成本问句预筛：
 * 合并最近 8 秒内最多 3 句逐字稿（防 ASR 断句把问题切成两半），
 * - `proactive`（默认高召回）：宁可多检索不漏检——仅过滤极短片、试音噪音与纯寒暄应答，
 *   其余含问句、核查词、词表命中或长度 ≥ 6 字的实质发言均放行；
 * - `balanced`（保守）：仅放行显式问句或核查意图+词表命中。
 */
export function detectQuestionSignal(segments, kbVocab, { sensitivity = 'proactive' } = {}) {
  const list = Array.isArray(segments) ? segments : []
  if (list.length === 0) {
    return { shouldCheck: false, reason: 'empty', triggerText: '', latestSegment: null }
  }
  const latest = list[list.length - 1]
  const latestText = String(latest?.text || '').trim()
  if (latestText.length < 4) {
    return { shouldCheck: false, reason: 'too-short', triggerText: latestText, latestSegment: latest }
  }
  if (NOISE_QUESTION_PATTERNS.some((re) => re.test(latestText)) || FILLER_UTTERANCE_PATTERNS.some((re) => re.test(latestText))) {
    return { shouldCheck: false, reason: 'noise', triggerText: latestText, latestSegment: latest }
  }

  // 合并最近 8 秒内最多 3 句
  const anchorMs = Number(latest?.endMs ?? latest?.startMs ?? 0)
  const merged = []
  for (let i = list.length - 1; i >= 0 && merged.length < 3; i--) {
    const seg = list[i]
    const segStart = Number(seg?.startMs ?? seg?.endMs ?? anchorMs)
    if (i < list.length - 1 && anchorMs - segStart > 8000) break
    merged.unshift(String(seg?.text || '').trim())
  }
  const triggerText = merged.filter(Boolean).join(' ')

  if (NOISE_QUESTION_PATTERNS.some((re) => re.test(triggerText)) || FILLER_UTTERANCE_PATTERNS.some((re) => re.test(triggerText))) {
    return { shouldCheck: false, reason: 'noise', triggerText, latestSegment: latest }
  }

  const hasExplicitQuestion = EXPLICIT_QUESTION_PATTERNS.some((re) => re.test(latestText) || re.test(triggerText))
  const hasLookupIntent = LOOKUP_INTENT_PATTERNS.some((re) => re.test(latestText) || re.test(triggerText))

  let vocabHits = 0
  if (kbVocab instanceof Set && kbVocab.size > 0) {
    const seen = new Set(tokenizeForSearch(triggerText))
    for (const tok of seen) {
      if (tok.length >= 2 && kbVocab.has(tok)) {
        vocabHits += 1
        if (vocabHits >= 3) break
      }
    }
  }

  if (hasExplicitQuestion && latestText.length >= 5) {
    return { shouldCheck: true, reason: 'question', triggerText, latestSegment: latest, vocabHits }
  }
  if (hasLookupIntent && vocabHits >= 1) {
    return { shouldCheck: true, reason: 'lookup-intent', triggerText, latestSegment: latest, vocabHits }
  }
  if (sensitivity !== 'balanced') {
    if (hasLookupIntent) {
      return { shouldCheck: true, reason: 'proactive-lookup', triggerText, latestSegment: latest, vocabHits }
    }
    if (vocabHits >= 1) {
      return { shouldCheck: true, reason: 'proactive-vocab', triggerText, latestSegment: latest, vocabHits }
    }
    if (latestText.length >= 6) {
      return { shouldCheck: true, reason: 'proactive-statement', triggerText, latestSegment: latest, vocabHits }
    }
  }
  return { shouldCheck: false, reason: 'no-signal', triggerText, latestSegment: latest, vocabHits }
}

/**
 * 滑动时间窗 Jaccard 去重，默认 25 秒 / 阈值 0.65，防止连续复述刷屏同时不漏掉新问题。
 * @param {string} text
 * @param {Array<{ text: string, at: number }>} recentQueries
 * @param {number} [windowMs=25000]
 * @param {number} [threshold=0.65]
 */
export function isDuplicateQuery(text, recentQueries, windowMs = 25_000, threshold = 0.65) {
  const now = Date.now()
  const curSet = new Set(tokenizeForSearch(text))
  if (curSet.size === 0) return false
  for (const prev of Array.isArray(recentQueries) ? recentQueries : []) {
    if (!prev || now - prev.at > windowMs) continue
    const prevSet = new Set(tokenizeForSearch(prev.text))
    if (prevSet.size === 0) continue
    let inter = 0
    for (const tok of curSet) {
      if (prevSet.has(tok)) inter += 1
    }
    const union = curSet.size + prevSet.size - inter
    if (union > 0 && inter / union >= threshold) {
      return true
    }
  }
  return false
}
