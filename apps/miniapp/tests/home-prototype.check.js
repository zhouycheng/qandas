/** 首页结构、事件绑定、时段封面、考试倒计时与搜索检查。 */
const fs = require('fs')
const path = require('path')

const MINIPROGRAM = path.resolve(__dirname, '../miniprogram')
const read = (relative) => fs.readFileSync(path.join(MINIPROGRAM, relative), 'utf8')

const homeWxml = read('page/subject-list/index.wxml')
const homeWxss = read('page/subject-list/index.wxss')
const homeJs = read('page/subject-list/index.js')

const examCountdown = require(path.join(MINIPROGRAM, 'utils/exam-countdown.js'))
const questionSearch = require(path.join(MINIPROGRAM, 'utils/question-search.js'))
const { getInitialHomeHeaderData } = require(path.join(MINIPROGRAM, 'utils/home-header.js'))
const { SubjectListViewModel, STUDY_ENTRIES } = require(path.join(MINIPROGRAM, 'viewmodels/subject-list-viewmodel.js'))

const results = []

function assert(name, condition, detail) {
  results.push({ name, passed: !!condition, detail: condition ? '' : detail || '' })
}

/** 从 WXML 里抽出所有事件绑定的处理函数名（含 bindtap / bindinput / bindconfirm / bind:close） */
function collectBindHandlers(source) {
  const names = new Set()
  const pattern = /\b(?:bind|catch):?[a-zA-Z]+\s*=\s*"([A-Za-z0-9_]+)"/g
  let match = pattern.exec(source)

  while (match) {
    names.add(match[1])
    match = pattern.exec(source)
  }

  return names
}

/** WXML 里只统计 bindtap，用于校验反馈属性；half 属性按元素判断 */
function collectTapTags(source) {
  return source.match(/<view[^>]*bindtap="[^"]*"[^>]*>/g) || []
}

/** 从 JPEG 头里读宽高（SOF0~SOF3 段），避免为了验比例引入图像库 */
function readJpegSize(filePath) {
  const buffer = fs.readFileSync(filePath)
  let offset = 2

  while (offset < buffer.length - 9) {
    if (buffer[offset] !== 0xff) {
      offset += 1
      continue
    }

    const marker = buffer[offset + 1]

    // SOF0~SOF3 承载尺寸；0xC4/0xC8/0xCC 是别的段，要排除
    if (marker >= 0xc0 && marker <= 0xc3) {
      return {
        height: buffer.readUInt16BE(offset + 5),
        width: buffer.readUInt16BE(offset + 7)
      }
    }

    const length = buffer.readUInt16BE(offset + 2)

    if (length < 2) {
      return null
    }

    offset += 2 + length
  }

  return null
}

// ---------- 一、页面结构 ----------

function checkStructure() {
  assert('结构 - 品牌区显示题小搭', /class="hero-brand"[^>]*>题小搭</.test(homeWxml))
  assert('结构 - 头部含搜索框', homeWxml.indexOf('class="search-box"') >= 0)
  assert('结构 - 搜索框为真实 input', /<input[\s\S]{0,400}?class="search-input"/.test(homeWxml))
  assert('结构 - 头部展示公告入口', homeWxml.indexOf('class="hero-notice-btn"') >= 0)
  assert('结构 - 公告入口绑定公告处理函数', homeWxml.indexOf('handleAnnouncementTap') >= 0)
  assert('结构 - 不再有「每日一句」圆钮', homeWxml.indexOf('hero-quote-btn') < 0)

  // 名称与倒计时分层，日期状态互斥。
  assert('结构 - 倒计时卡存在', homeWxml.indexOf('class="exam-card"') >= 0)
  assert('结构 - 分支一：已结束',
    /wx:if="\{\{exam\.isPast\}\}"/.test(homeWxml))
  assert('结构 - 分支二：考试当天',
    /wx:elif="\{\{exam\.isExamDay\}\}"/.test(homeWxml))
  assert('结构 - 分支三：还有 N 天', /class="exam-countdown" wx:else/.test(homeWxml))
  assert('结构 - 分支四：未设置', /wx:else/.test(homeWxml) && homeWxml.indexOf('exam-main-empty') >= 0)
  assert('结构 - 天数独立成块（字号要放大）', homeWxml.indexOf('class="exam-days"') >= 0)
  assert('结构 - 今天考试使用独立状态字号',
    homeWxml.indexOf('exam-status-today') >= 0 && /\.exam-status-today\s*\{[^}]*font-size:\s*var\(--font-title\)/.test(homeWxss))
  const scene = homeWxml.slice(homeWxml.indexOf('class="exam-scene"'), homeWxml.indexOf('class="sheet"'))
  assert('结构 - 首页唯一的入群气泡常驻在插画内，点击进入群码页',
    (homeWxml.match(/id="home-community"/g) || []).length === 1 &&
    /<community-group id="home-community"[^>]*bubble="\{\{true\}\}"[^>]*bind:invite="handleCommunityTap"/.test(scene) &&
    !homeWxml.includes('home-row') && homeJs.includes("navigation.navigateTo('/page/community-group/index')"))
  assert('插画 - 五个时段均有双眼动画，凌晨按睡姿睁眼再轻眨',
    /<view class="owl-eyes" aria-hidden="true">/.test(scene) && scene.includes('owl-left') && scene.includes('owl-right') &&
    homeWxss.includes('@keyframes owl-blink') && /\.home-dawn \.owl-eye::before\s*\{[^}]*animation: sleepy-blink/.test(homeWxss))
  assert('插画 - 减少动态效果时保留各自原画',
    /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.owl-eyes\s*\{\s*display: none/.test(homeWxss))

  assert('结构 - 四宫格位于倒计时卡之后', homeWxml.indexOf('class="entry-grid"') > homeWxml.indexOf('class="exam-card"'))
  assert('结构 - 四宫格按 entries 渲染', /wx:for="\{\{entries\}\}"/.test(homeWxml))
  assert('结构 - 未完成练习显示在四宫格下方', /wx:if="\{\{lastPractice\.resumed\}\}" class="home-continue"/.test(homeWxml) && homeWxml.indexOf('class="home-continue"') > homeWxml.indexOf('class="entry-grid"'))
  const resume = homeWxml.slice(homeWxml.indexOf('class="home-continue"'), homeWxml.indexOf('class="home-create"'))
  assert('续答 - 标题、题号和主操作分层，保留原有续答事件',
    resume.includes('lastPractice.description') && resume.includes('lastPractice.title') &&
    resume.includes('lastPractice.modeText') && resume.includes('lastPractice.elapsedText') &&
    resume.indexOf('class="resume-title"') < resume.indexOf('class="resume-status"') &&
    resume.indexOf('class="resume-status"') < resume.indexOf('bindtap="handleContinuePractice"'))
  assert('续答 - 仅已知上次停留题号时显示位置条',
    resume.includes('class="resume-track" wx:if="{{lastPractice.currentNumber}}"') &&
    resume.includes('{{lastPractice.positionPercent}}%') && resume.includes('共 {{lastPractice.questionCount}} 题'))
  assert('结构 - 倒计时卡可进入设置', /class="exam-card"\s+bindtap="handleExamTap"/.test(homeWxml))
  assert('结构 - 四宫格有计数徽标', homeWxml.indexOf('class="entry-badge"') >= 0)

  assert('结构 - 搜索结果面板存在', /class="[^"\n]*\bsearch-panel(?:\s|")/.test(homeWxml))
  assert('结构 - 首页搜索框在 portal 中保持输入节点',
    homeWxml.indexOf('<input') < homeWxml.indexOf('class="search-panel-head"') && homeWxml.includes('<root-portal enable="{{searchVisible}}">'))
  assert('结构 - 搜索只保留一个原生输入框', (homeWxml.match(/<input\b/g) || []).length === 1)
  assert('结构 - 无结果提示等待搜索完成', homeWxml.includes('searchSearched && searchResultCount === 0 && !searchLoading'))
  assert('结构 - 图标关闭提供无障碍名称', homeWxml.includes('aria-label="关闭搜索"') && homeWxml.includes('class="search-close-icon"'))
  assert('结构 - 公告复用 bottom-sheet', /<bottom-sheet[\s\S]{0,200}?announcementSheetVisible/.test(homeWxml))
  assert('结构 - 首页直接调用原生路由', !homeWxml.includes('route-loading') && /navigation\.navigateTo/.test(homeJs))

  const searchBox = homeWxml.slice(homeWxml.indexOf('class="search-box"'), homeWxml.indexOf('</root-portal>'))
  assert('公告 - 搜索框右端只有一个入口', searchBox.indexOf('class="hero-notice-btn"') > searchBox.indexOf('class="search-input"') &&
    (homeWxml.match(/class="hero-notice-btn"/g) || []).length === 1 && !homeWxml.includes('home-pinned-title'))
  assert('公告 - 点击不触发搜索，输入时为清空按钮留位',
    /wx:if="\{\{!searchVisible\}\}" class="hero-notice-btn" catchtap="handleAnnouncementTap"/.test(searchBox))
  assert('公告 - 未读时有红点、无障碍名称和闪动提示', searchBox.includes('hasUnreadAnnouncements && !announcementSheetVisible') &&
    searchBox.includes('unreadAnnouncementCount') && searchBox.includes('class="hero-notice-dot"') &&
    searchBox.includes('/assets/icons/announcement.svg') && /\.hero-notice-icon-active\s*\{[^}]*animation:\s*notice-blink/.test(homeWxss))
  assert('公告 - 闪动不移动点击区域', /@keyframes notice-blink\s*\{[^\n]*\n\s*[^\n]*opacity:/.test(homeWxss) &&
    !/\.hero-notice-(btn|hover|icon)\s*\{[^}]*(transform|animation):/.test(homeWxss))
  assert('公告 - 可点高度沿用最小热区', /\.hero-notice-btn\s*\{[^}]*height: var\(--touch-min\)/.test(homeWxss))
  assert('公告 - 新公告正文居中显示，全部公告打开独立页面',
    /announcementSheetVisible[\s\S]{0,160}?placement="center"/.test(homeWxml) &&
    homeWxml.includes('selectedAnnouncement') && homeJs.includes('this.viewModel.openAnnouncementList()'))
  assert('入口 - 两列排列，文字在插图左侧', /\.entry-grid\s*\{[^}]*repeat\(2,/.test(homeWxss) &&
    homeWxml.indexOf('class="entry-copy"') < homeWxml.indexOf('class="entry-icon '))
  assert('入口 - 浅底内容区与插画重叠', /\.sheet\s*\{[^}]*margin-top:\s*-\d+rpx/.test(homeWxss))

  // 顶部导航栏必须和头部同色，否则会出现用户截图里那条白色带
  const homeJson = JSON.parse(fs.readFileSync(path.join(MINIPROGRAM, 'page/subject-list/index.json'), 'utf8'))
  assert('顶部 - 使用自定义导航将品牌与胶囊同行', homeJson.navigationStyle === 'custom' && homeWxml.includes('class="hero-navigation"'))
  assert('顶部 - 状态栏与导航高度来自实际设备', homeWxml.includes('homeStatusBarHeight') && homeWxml.includes('homeNavigationBarHeight') && homeJs.includes('wx.getMenuButtonBoundingClientRect()'))
  const iphoneHeader = getInitialHomeHeaderData({ statusBarHeight: 44 }, { top: 50, height: 32 })
  const androidHeader = getInitialHomeHeaderData({ statusBarHeight: 24 }, { top: 32, height: 32 })
  assert('顶部 - 刘海屏按胶囊位置计算高度', iphoneHeader.homeStatusBarHeight === 44 && iphoneHeader.homeNavigationBarHeight === 44)
  assert('顶部 - 安卓屏幕按胶囊位置计算高度', androidHeader.homeStatusBarHeight === 24 && androidHeader.homeNavigationBarHeight === 48)
  assert('顶部 - 系统未返回尺寸时使用有效布局', getInitialHomeHeaderData().homeNavigationBarHeight === 44 && getInitialHomeHeaderData({ statusBarHeight: 44 }, { top: 0, height: 0 }).homeNavigationBarHeight === 44)
  assert('顶部 - 全屏状态保留零高度状态栏', getInitialHomeHeaderData({ statusBarHeight: 0 }, { top: 4, height: 32 }).homeStatusBarHeight === 0)

  const { homeSkyColors } = require(path.join(MINIPROGRAM, 'utils/design-tokens.js'))
  assert('顶部 - 初始导航背景和下拉背景一致', homeJson.navigationBarBackgroundColor === homeSkyColors.morning &&
    homeJson.backgroundColorTop === homeJson.navigationBarBackgroundColor)
  assert('顶部 - 导航、背景与时段插画同步切换', homeWxml.includes('--sky: {{home.skyColor}}') &&
    homeJs.includes('backgroundColor: home.skyColor') && homeJs.includes('backgroundColorTop: home.skyColor') &&
    homeWxss.includes('linear-gradient(180deg, var(--sky)'))
  assert('顶部 - 品牌图标与时段图标存在', homeWxml.includes('class="hero-logo"') && homeWxml.includes('day-{{home.dayPart}}'))

  assert('封面 - 根据当前时段切换插画',
    /<image class="exam-cover" src="\{\{home\.coverImage\}\}"/.test(homeWxml))
  assert('卡片 - 封面图使用 aspectFill（避免拉伸变形）',
    /exam-cover"[\s\S]{0,120}?mode="aspectFill"/.test(homeWxml))
  assert('卡片 - 有压暗层（否则白字压在插画上读不清）',
    homeWxml.indexOf('exam-veil') >= 0)
  assert('卡片 - 内容包在 exam-body 里（压在图片之上）',
    /class="exam-body"/.test(homeWxml))
  assert('卡片 - 每日一句显示在卡内', /class="exam-quote">\{\{home\.quote\}\}/.test(homeWxml))
  assert('卡片 - 不再把「考试」二字拼在名称后面',
    homeWxml.indexOf('examName}} 考试还有') < 0,
    '名称常自带「考试」，拼上去会变成「距离 期末考试 考试还有」')

  const { COVER_BY_DAY_PART, buildHomeContent } = require(path.join(MINIPROGRAM, 'utils/home-content.js'))
  const periods = [
    ['dawn', '夜深了', 0, 4], ['morning', '早上好', 5, 10], ['noon', '中午好', 11, 12],
    ['afternoon', '下午好', 13, 17], ['evening', '晚上好', 18, 23]
  ]
  const dayParts = periods.map(([key]) => key)
  assert('封面 - 五个时段的文件各自独立', new Set(dayParts.map(key => COVER_BY_DAY_PART[key])).size === dayParts.length)
  for (const [part, greeting, start, end] of periods) {
    for (const hour of [start, end]) {
      const content = buildHomeContent({}, new Date(2026, 9, 27, hour, 0, 0).getTime())
      assert(`封面 - ${hour} 点问候语、插画与背景一致`, content.greeting === greeting && content.dayPart === part &&
        content.skyColor === homeSkyColors[part] && content.coverImage === COVER_BY_DAY_PART[part])
    }
  }

  const coverHeight = Number(homeWxss.match(/\.exam-cover, \.exam-veil\s*\{[^}]*height:\s*(\d+)rpx/)?.[1])
  assert('封面 - 横向铺满，按原图比例显示', coverHeight > 0 && homeWxss.includes('min-height: ' + coverHeight + 'rpx'))
  let coverTotal = 0

  dayParts.forEach((key) => {
    const coverPath = path.join(MINIPROGRAM, COVER_BY_DAY_PART[key].replace(/^\//, ''))

    assert(`封面 - ${key} 图不存在`, fs.existsSync(coverPath), coverPath)

    if (!fs.existsSync(coverPath)) {
      return
    }

    const coverSize = fs.statSync(coverPath).size
    coverTotal += coverSize

    assert(`封面 - ${key} 图不超过 90KB`, coverSize <= 90 * 1024, `实际 ${Math.round(coverSize / 1024)}KB`)

    // 比例必须和卡片完全一致：不一致时 aspectFill 会裁边，右边缘的时钟会被切掉半个
    const size = readJpegSize(coverPath)

    assert(`封面 - ${key} 图可读出尺寸`, !!size)

    if (size && coverHeight) {
      assert(`封面 - ${key} 图比例与通栏一致`, Math.abs(size.width / size.height - 750 / coverHeight) < 0.02)
    }
  })
  assert('封面 - 五张合计不超过 230KB', coverTotal <= 230 * 1024, `实际 ${Math.round(coverTotal / 1024)}KB`)

  // 旧单张封面必须退场：留着会让人误以为可以改回去
  assert('封面 - 旧的单张 exam-cover.jpg 已移除',
    !fs.existsSync(path.join(MINIPROGRAM, 'assets/home/exam-cover.jpg')))

  // 旧原型（插画横幅 + 学习数据卡 + 公告条）必须彻底退场，避免两套卡片并存
  const legacy = ['banner-study.png', 'data-card', 'metric-grid', 'tip-bar', 'continue-card']
  const remained = legacy.filter((token) => homeWxml.indexOf(token) >= 0)

  assert('结构 - 旧版首页卡片已移除', remained.length === 0, `仍存在：${remained.join(', ')}`)

  assert('结构 - 四宫格顺序与原型一致',
    STUDY_ENTRIES.map((item) => item.key).join(',') === 'recent,mock,wrong,favorite',
    STUDY_ENTRIES.map((item) => item.key).join(','))
  assert('结构 - 四个入口都有中文标签',
    STUDY_ENTRIES.every((item) => item.label && item.label.length >= 2))

  // 用户反馈过「配色风格太统一了，不容易识别」——四个图标必须各是一种颜色。
  // 只要有一条规则漏了 background-image（或都指向同一张图），这里就会红。
  const iconImages = STUDY_ENTRIES.map((item) => {
    const pattern = new RegExp(`\\.entry-icon-${item.key}\\s*\\{[^}]*?background-image:\\s*url\\("([^"]+)"\\)`)
    const matched = homeWxss.match(pattern)

    return matched ? matched[1] : ''
  })

  assert('图标 - 四个入口都配了图标', iconImages.every(Boolean),
    `缺失：${STUDY_ENTRIES.filter((item, i) => !iconImages[i]).map((item) => item.key).join(', ')}`)
  assert('图标 - 四个图标互不相同（否则又变成「太统一」）',
    new Set(iconImages).size === 4, `实际只有 ${new Set(iconImages).size} 种`)
  assert('图标 - 全部内联为 SVG（WXSS 不支持本地图片路径）',
    iconImages.every((uri) => uri.indexOf('data:image/svg+xml;base64,') === 0))
  assert('图标 - 不再依赖 ::after 叠字形', homeWxss.indexOf('.entry-icon::after') < 0)
}

// ---------- 二、交互接线 ----------

function checkWiring() {
  const handlers = collectBindHandlers(homeWxml)
  const missing = [...handlers].filter((name) => !new RegExp(`\\b${name}\\s*\\(`).test(homeJs))

  assert('接线 - WXML 事件都有对应处理函数', missing.length === 0,
    `缺少：${missing.join(', ')}（共 ${handlers.size} 个事件）`)

  const expected = [
    'handleExamTap',
    'handleEntryTap',
    'handleOpenSearch',
    'handleSearchInput',
    'handleSearchResultTap',
    'handleSearchClose',
    'handleAnnouncementTap',
    'handleAnnouncementClose',
  ]
  const absent = expected.filter((name) => handlers.has(name) === false)

  assert('接线 - 首页全部交互都在 WXML 上挂载', absent.length === 0, `未挂载：${absent.join(', ')}`)

  assert('接线 - 四宫格通过 data-key 传参', /data-key="\{\{item\.key\}\}"/.test(homeWxml))
  assert('接线 - 搜索结果通过 data-id 传参', /data-id="\{\{item\.questionId\}\}"/.test(homeWxml))
  assert('接线 - 搜索用 bindinput 边打边搜', /bindinput="handleSearchInput"/.test(homeWxml))
  assert('接线 - 页面统一经 applyViewModelResult 收口',
    (homeJs.match(/applyViewModelResult\(/g) || []).length >= 10,
    `实际 ${(homeJs.match(/applyViewModelResult\(/g) || []).length} 处`)

  // 交互反馈：可点元素必须带 hover-class，且不能是默认 50ms 的 hover-start-time。
  // 遮罩（.search-mask）豁免：它铺满整屏，加按压态会让「点空白处关闭」时整屏闪一下。
  const tappableBlocks = collectTapTags(homeWxml)
  const noHover = tappableBlocks.filter((tag) => tag.indexOf('hover-class') < 0 && tag.indexOf('search-mask') < 0)

  assert('反馈 - 所有可点 view 都有 hover-class（遮罩除外）', noHover.length === 0,
    `${noHover.length} 处缺失：${noHover.slice(0, 2).map((t) => t.slice(0, 60)).join(' | ')}`)
  assert('反馈 - hover-start-time 统一为 0（默认 50ms 会吞掉快按）',
    /bindtap="[^"]*"[\s\S]{0,200}?hover-start-time="0"/.test(homeWxml))
  assert('反馈 - 大色块只改 opacity，不写 transform',
    /\.exam-card-hover\s*\{[^}]*opacity/.test(homeWxss) && /\.exam-card-hover\s*\{[^}]*transform/.test(homeWxss) === false)
}

// ---------- 三、倒计时纯计算 ----------

function checkExamCountdown() {
  const at = (y, m, d) => new Date(y, m - 1, d, 10, 0, 0, 0).getTime()

  assert('倒计时 - 未设置时返回引导态',
    examCountdown.buildExamCountdown(null, at(2026, 12, 1)).configured === false)
  assert('倒计时 - 未设置时状态文案为「去设置」',
    examCountdown.buildExamCountdown({}, at(2026, 12, 1)).statusText === '去设置')

  const tenDays = examCountdown.buildExamCountdown(
    { examName: '研究生入学考试', examDate: '2026-12-10' }, at(2026, 11, 30))
  assert('倒计时 - 剩余天数按日历天算（跨月）', tenDays.daysLeft === 10, `实际 ${tenDays.daysLeft}`)
  assert('倒计时 - 天数与状态文案分离', tenDays.dayText === '10' && tenDays.statusText === '天')

  // 关键回归：晚上 23:59 与次日 00:01 不能对「明天考试」给出不同结论
  const lateNight = examCountdown.buildExamCountdown(
    { examName: '期末考试', examDate: '2026-12-11' },
    new Date(2026, 11, 10, 23, 59, 0, 0).getTime())
  const earlyMorning = examCountdown.buildExamCountdown(
    { examName: '期末考试', examDate: '2026-12-11' },
    new Date(2026, 11, 11, 0, 1, 0, 0).getTime())

  assert('倒计时 - 23:59 时「明天考试」仍是 1 天', lateNight.daysLeft === 1, `实际 ${lateNight.daysLeft}`)
  assert('倒计时 - 00:01 时「今天考试」变 0 天', earlyMorning.daysLeft === 0, `实际 ${earlyMorning.daysLeft}`)
  assert('倒计时 - 考试当天给出「今天考试」', earlyMorning.isExamDay && earlyMorning.statusText === '今天考试')

  const past = examCountdown.buildExamCountdown(
    { examName: '期末考试', examDate: '2026-12-01' }, at(2026, 12, 10))
  assert('倒计时 - 过期后标记 isPast 且进度归零', past.isPast && past.progressPercent === 0)
  assert('倒计时 - 过期后不显示负数天', past.dayText === '已结束', past.dayText)

  assert('倒计时 - 非法日期视为未设置',
    examCountdown.buildExamCountdown({ examName: 'X', examDate: '2026-02-31' }, at(2026, 1, 1)).configured === false)
  assert('倒计时 - 只有名称没有日期时提示待设置日期',
    examCountdown.buildExamCountdown({ examName: '面试', examDate: '' }, at(2026, 1, 1)).title.indexOf('待设置日期') >= 0)

  assert('倒计时 - 名称超长被截断',
    examCountdown.buildExamCountdown(
      { examName: 'a'.repeat(40), examDate: '2026-12-10' }, at(2026, 11, 1)).examName.length ===
      examCountdown.EXAM_NAME_MAX_LENGTH)

  assert('校验 - 名称为空不通过', examCountdown.validateExamInput('', '2026-12-10', at(2026, 1, 1)).ok === false)
  assert('校验 - 日期早于今天不通过',
    examCountdown.validateExamInput('考试', '2025-12-10', at(2026, 1, 1)).ok === false)
  assert('校验 - 合法输入返回可直接落盘的值',
    examCountdown.validateExamInput(' 考试 ', '2026-12-10', at(2026, 1, 1)).value.examName === '考试')
}

// ---------- 四、搜索纯计算 ----------

function makeIndex(list) {
  const index = {}

  list.forEach((item) => {
    index[item.id] = {
      id: item.id,
      question: { stem: item.stem, options: item.options || [], typeText: '单选题' },
      subjectName: item.subjectName || '语文',
      bankName: item.bankName || '题库一'
    }
  })

  return index
}

function checkSearch() {
  const index = makeIndex([
    { id: 'q1', stem: '行政法规定，公民对行政行为不服可以提起复议。' },
    { id: 'q2', stem: '不涉及行政管理的民事纠纷由法院受理。' },
    { id: 'q3', stem: '行政复议的受理机关是上一级行政机关。' },
    { id: 'q4', stem: '完全无关的题目。', options: [{ text: '政' }, { text: '行' }] }
  ])

  assert('搜索 - 空关键词返回空数组', questionSearch.searchQuestions(index, '   ').length === 0)
  assert('搜索 - 不存在的关键词返回空数组', questionSearch.searchQuestions(index, '量子力学').length === 0)

  // 4 条都命中：q1/q3 题干开头命中（100 分），q2 题干中段命中（67 分），
  // q4 只在选项里散落着「行」「政」两字（拆字兜底 20 分）
  const hits = questionSearch.searchQuestions(index, '行政')
  assert('搜索 - 命中数量正确', hits.length === 4, `实际 ${hits.length}`)
  assert('搜索 - 题干开头命中排最前', ['q1', 'q3'].indexOf(hits[0].questionId) >= 0, hits[0].questionId)
  assert('搜索 - 同分短题干优先（q3 比 q1 短，排第一）', hits[0].questionId === 'q3', hits[0].questionId)
  assert('搜索 - 拆字兜底的结果排在最后', hits[hits.length - 1].questionId === 'q4',
    `最后一条是 ${hits[hits.length - 1].questionId}`)
  assert('搜索 - 结果带来源信息', hits[0].sourceText.indexOf('语文') >= 0)
  assert('搜索 - 关键词超过 40 字被截断',
    questionSearch.normalizeKeyword('一'.repeat(60)).length === questionSearch.MAX_KEYWORD_LENGTH)

  // 短语命中必须优先于「拆字命中」：否则搜「行政」会被选项里散落的两个字挤到后面
  const phraseFirst = questionSearch.searchQuestions(index, '复议')
  assert('搜索 - 短语命中优先于拆字命中', phraseFirst.length === 2, `实际 ${phraseFirst.length}`)
  assert('搜索 - 短题干同分时优先（q3 比 q1 短）', phraseFirst[0].questionId === 'q3', phraseFirst[0].questionId)

  assert('搜索 - 题干只在选项里命中也能搜到',
    questionSearch.searchQuestions(index, '民事').some((item) => item.questionId === 'q2'))
}

// ---------- 五、不因搜索把整卷读崩 ----------

function checkViewModelResilience() {
  // 仓储没有 getQuestionIndex 时（老版本 / 注入的假仓储）搜索必须安全返回空，不能抛错
  const bare = new SubjectListViewModel({ repository: {
    searchRemoteQuestions: () => Promise.reject(new Error('读取失败')), getSubjectSummaries: () => [], getRemoteOverview: () => null, getAuth: () => ({ loggedIn: false }), getRemoteRecommendations: () => [], getResumableSession: () => null,
    getProgress: () => ({}),
    getPreferences: () => ({})
  }, storage: null })

  const emptyLoaded = bare.load()
  assert('健壮性 - 空题库也能完整渲染首页', emptyLoaded.data.overall.total === 0)
  assert('健壮性 - 空题库的搜索提示不写死数字',
    emptyLoaded.data.searchTotalText.indexOf('0 道题') < 0, emptyLoaded.data.searchTotalText)
}

// ---------- 输出 ----------

checkStructure()
checkWiring()
checkExamCountdown()
checkSearch()
checkViewModelResilience()

const failed = results.filter((item) => !item.passed)

results.forEach((item) => {
  if (!item.passed) {
    console.log(`FAIL  ${item.name}${item.detail ? ` —— ${item.detail}` : ''}`)
  }
})

console.log(`\n首页原型自检：总计 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`)

if (failed.length) {
  process.exitCode = 1
}
