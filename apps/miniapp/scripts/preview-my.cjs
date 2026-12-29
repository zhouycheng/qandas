// node scripts/preview-my.cjs 使用微信开发者工具的 WCC 渲染页面，示例资料只在本脚本中使用。
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { execFileSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const { getInitialHomeHeaderData } = require('../miniprogram/utils/home-header.js')
const { MyViewModel } = require('../miniprogram/viewmodels/my-viewmodel.js')
const { readStyles } = require('./preview-styles.cjs')

const root = path.resolve(__dirname, '../miniprogram')
const out = path.resolve(__dirname, '../.tmp-preview')
fs.mkdirSync(out, { recursive: true })
const wcc = [
  process.env.WX_WCC_DIR,
  '/Applications/wechatwebdevtools.app/Contents/Resources/app.asar.unpacked/node_modules/wcc-exec',
  ...['ProgramFiles', 'ProgramFiles(x86)'].map(key =>
    path.join(process.env[key] || '', '微信web开发者工具/resources/app.asar.unpacked/node_modules/wcc-exec'))
].filter(Boolean).map(dir => path.join(dir, process.platform === 'win32' ? 'wcc.exe' : 'wcc')).find(file => fs.existsSync(file))
if (!wcc) throw new Error('请将 WX_WCC_DIR 指向微信开发者工具的 wcc-exec 目录')

const page = './page/my/index.wxml'
const bar = './custom-tab-bar/index.wxml'
const context = { window: {}, console }
const compiled = execFileSync(wcc, [page, bar, './templates/refresh-status.wxml'], { cwd: root, encoding: 'utf8' })
vm.runInNewContext(compiled, context)
const renderPage = context.$gwx(page)
const renderBar = context.$gwx(bar)
const tabs = require('../miniprogram/app.json').tabBar.list.map(tab => ({
  key: path.basename(tab.iconPath, '.png'), text: tab.text, icon: '/' + tab.iconPath, activeIcon: '/' + tab.selectedIconPath
}))

// 只映射页面里用到的原生节点。弹层的交互仍需在模拟器中检查。
function escape(text) {
  return String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
}
function html(node, pressed) {
  if (typeof node !== 'object') return escape(node)
  const attrs = node.attr || {}
  const tag = { 'wx-view': 'view', 'wx-text': 'text', 'wx-button': 'button', 'wx-image': 'img' }[node.tag]
  if (node.tag === 'wx-bottom-sheet') return ''
  const children = node.children.map(child => html(child, pressed)).join('')
  if (!tag) return children
  const active = pressed && attrs.class === 'profile' ? ' ' + attrs.hoverClass : ''
  const props = `class="${escape(attrs.class || '')}${active}" style="${escape(attrs.style || '')}"`
  if (tag === 'img') {
    const src = pathToFileURL(path.join(root, attrs.src)).href
    return `<img ${props} src="${src}">`
  }
  return `<${tag} ${props}>${children}</${tag}>`
}

const styles = file => readStyles(path.join(root, file))
const css = ['app.wxss', 'page/my/index.wxss'].map(styles).join('\n').replace(/^page(?=\s*\{)/gm, 'body') +
  styles('custom-tab-bar/index.wxss').replace('.feedback-dot {', '.tab-icon-wrap .feedback-dot {')
const stages = [
  { name: '标准', width: 390, height: 844 },
  { name: '按压资料', width: 390, height: 844, pressed: true },
  { name: '窄屏长文本', width: 320, height: 568, narrow: true },
  { name: '宽屏游客', width: 430, height: 932, guest: true }
]
function preview({ width, height, name, pressed, narrow, guest }) {
  const status = narrow ? 20 : 47
  const header = getInitialHomeHeaderData({ windowWidth: width, statusBarHeight: status }, { top: status + 4, height: 32 })
  const repository = {
    getAuth: () => guest ? {} : {
      provider: 'wechat', userId: 'preview', token: 'preview', avatarUrl: '/assets/brand/app-icon.jpg',
      nickname: narrow ? '一个很长很长的昵称 Long Name' : '林小满', email: 'study@example.test'
    },
    getPreferences: () => guest ? {} : {
      fontSize: narrow ? 'xxlarge' : 'normal', layoutMode: narrow ? 'custom' : 'flow', practiceStemPercent: 65,
      examCountdowns: [{ examName: narrow ? '计算机科学与技术专业综合考试' : '大学英语四级', examDate: '2026-12-19' }]
    }
  }
  const data = new MyViewModel({ repository, now: () => new Date(2026, 11, 1).getTime() }).load().data
  data.serviceRows.find(row => row.key === 'feedback').unread = !guest
  const body = html(renderPage({ ...data, ...header }), pressed)
  const nav = html(renderBar({ selected: tabs.findIndex(tab => tab.key === 'my'), tabs, hasUnreadFeedback: !guest }))
  const style = css.replace(/(-?[\d.]+)rpx/g, (_, n) => Number(n) * width / 750 + 'px')
    .replaceAll('env(safe-area-inset-bottom)', narrow ? '0px' : '34px')
  const source = `<!doctype html><meta charset="utf-8"><style>
    body { margin:0 } view { display:block } img { display:block; object-fit:contain } .exam-cover { object-fit:cover }
    ${style}
  </style>${body}${nav}`
  return `<section>${name} · ${width} × ${height}<iframe width="${width}" height="${height}" srcdoc="${escape(source)}"></iframe></section>`
}

const file = path.join(out, 'my-preview.html')
fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>我的 · 布局预览</title>
<style>body{display:flex;gap:20px;margin:20px;background:#e9ebf0;font:14px/28px system-ui;color:#475569}iframe{display:block;border:0}</style>
${stages.map(preview).join('')}`)
console.log('已生成', file)

const browser = [
  process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].find(candidate => candidate && fs.existsSync(candidate))
if (browser) {
  const png = path.join(out, 'my-preview.png')
  const width = stages.reduce((sum, stage) => sum + stage.width + 20, 20)
  const height = Math.max(...stages.map(stage => stage.height)) + 68
  execFileSync(browser, ['--headless=new', '--hide-scrollbars', '--force-device-scale-factor=1',
    '--virtual-time-budget=1500', `--window-size=${width},${height}`, `--screenshot=${png}`, pathToFileURL(file).href], { stdio: 'ignore' })
  console.log('已生成', png)
}
