#!/usr/bin/env node
/**
 * 生成首页的内联 SVG 图标并注入 wxss。
 *
 * 项目约定：小程序图标用 base64 内联 SVG 写在 wxss 的 background-image 里，
 * 不引入图片文件、不依赖字体图标。这样图标能跟随 CSS 尺寸、无额外请求。
 *
 * 脚本是幂等的：按 class 名定位，把 background-image 的值替换为新生成的 data URI，
 * 因此可以反复执行，不会产生重复规则。
 *
 * 用法：node scripts/generate-home-icons.cjs
 */

const fs = require('fs')
const path = require('path')
const { homeEntryColors } = require('../miniprogram/utils/design-tokens.js')

const WXSS_PATH = path.resolve(__dirname, '../miniprogram/page/subject-list/index.wxss')

const SVG_ATTRS =
  'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ' +
  'stroke-linecap="round" stroke-linejoin="round"'

const sun = '<circle cx="12" cy="12" r="6.6" fill="#FFBD37"/><path d="M12 1v2m0 18v2M1 12h2m18 0h2M4.2 4.2l1.5 1.5m12.6 12.6 1.5 1.5M4.2 19.8l1.5-1.5M18.3 5.7l1.5-1.5" stroke="#F49D18" stroke-width="1.6"/>'
const moon = '<path d="M12 2A10 10 0 1 0 22 13 9.5 9.5 0 0 1 12 2Z" fill="#FFE497"/><path d="m17.8 2 1 3 3 1-3 1-1 3-1-3-3-1 3-1Z" fill="white"/>'
const ICONS = [
  { className: 'calendar-icon', artwork: '<g stroke="#1D4ED8" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18M9 15h6m-3-3v6"/></g>' },
  { className: 'day-noon', artwork: sun },
  { className: 'day-afternoon', artwork: '<g transform="scale(.83)">' + sun + '</g><path d="M9 21a3 3 0 0 1 0-6 5.4 5.4 0 0 1 10.4-.4A3.2 3.2 0 1 1 20 21Z" fill="white" stroke="#ABCFFF"/>' },
  { className: 'day-evening', artwork: moon }
].map(({ className, artwork }) => ({ className, svg: '<svg ' + SVG_ATTRS + '>' + artwork + '</svg>' }))

// 首页和「我的」学习入口共用光源、落影和画布。
function entrySvg([light, base], artwork) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <defs>
      <linearGradient id="tile" x1="12%" x2="80%" y1="0%" y2="100%">
        <stop stop-color="${light}"/><stop offset="1" stop-color="${base}"/>
      </linearGradient>
      <linearGradient id="edge" x2="0" y2="1">
        <stop stop-color="white" stop-opacity=".82"/><stop offset="1" stop-color="white" stop-opacity=".1"/>
      </linearGradient>
      <radialGradient id="shadow">
        <stop stop-color="${base}" stop-opacity=".32"/><stop offset="1" stop-color="${base}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <ellipse cx="48" cy="85" rx="46" ry="9" fill="url(#shadow)"/>
    ${artwork}
  </svg>`.replace(/>\s+</g, '><')
}

function entryIcon(name, artwork) {
  return { className: 'entry-icon-' + name, svg: entrySvg(homeEntryColors[name], artwork) }
}

ICONS.push(
  entryIcon('recent', `
    <g transform="rotate(-7 42 47)">
      <rect x="15" y="13" width="59" height="71" rx="12" fill="#DD8127"/>
      <rect x="15" y="10" width="59" height="71" rx="12" fill="url(#tile)"/>
      <path d="M17 31V22a10 10 0 0 1 10-10h35" stroke="url(#edge)" stroke-width="2"/>
      <rect x="24" y="23" width="41" height="45" rx="6" fill="#FFFDF8"/>
      <path d="M31 34h26M31 43h17m-17 9h9" stroke="#FFBD46" stroke-width="4"/>
      <rect x="31" y="5" width="27" height="12" rx="4" fill="#F09A24"/>
      <path d="M36 8h17" stroke="#FFE69F" stroke-width="2"/>
    </g>
    <circle cx="64" cy="67" r="21" fill="#AC5300" opacity=".2"/>
    <circle cx="66" cy="64" r="21" fill="#F29724"/>
    <circle cx="66" cy="64" r="17" fill="white"/>
    <path d="M66 54v10l8 4" stroke="#E88716" stroke-width="4.5"/>
  `),
  entryIcon('mock', `
    <g transform="rotate(9 48 50)">
      <path d="M48 10v10m21 6 6-7" stroke="#305ACD" stroke-width="8"/>
      <rect x="35" y="3" width="26" height="11" rx="4.5" fill="url(#tile)"/>
      <path d="M40 5h15" stroke="#DBF3FF" stroke-width="2"/>
      <rect x="67" y="14" width="19" height="8" rx="3.5" transform="rotate(42 76 18)" fill="url(#tile)"/>
      <circle cx="48" cy="53" r="35" fill="#2856CC"/>
      <circle cx="48" cy="50" r="35" fill="url(#tile)"/>
      <path d="M17.5 39A32.5 32.5 0 0 1 46 17.6" stroke="url(#edge)" stroke-width="2.5"/>
      <circle cx="48" cy="50" r="25" fill="white"/>
      <path d="M48 30v4m16 16h4M48 66v4M28 50h4" stroke="#A4C5FF" stroke-width="4"/>
      <path d="M48 50 58 36" stroke="#3965EB" stroke-width="5"/>
      <circle cx="48" cy="50" r="5.8" fill="#FFBC40" stroke="white" stroke-width="1.6"/>
    </g>
  `),
  entryIcon('wrong', `
    <g transform="rotate(-8 49 47)">
      <rect x="19" y="14" width="63" height="71" rx="12" fill="#CE3046"/>
      <rect x="20" y="11" width="60" height="69" rx="10" fill="white"/>
      <path d="M55 79h11v12l-5.5-4-5.5 4Z" fill="#FFBC43"/>
      <rect x="18" y="7" width="61" height="69" rx="11" fill="url(#tile)"/>
      <path d="M21 23v-5q0-8 9-8h34" stroke="url(#edge)" stroke-width="2.2"/>
      <path d="M29 17v48" stroke="#C62F42" stroke-opacity=".34" stroke-width="2"/>
      <path d="M12 27h12m-12 15h12M12 57h12" stroke="#CA3A43" stroke-width="8"/>
      <path d="M11 25h12m-12 15h12M11 55h12" stroke="white" stroke-width="6"/>
      <circle cx="53" cy="41" r="18" fill="white"/>
      <path d="m46 34 14 14m0-14L46 48" stroke="#F04D53" stroke-width="5.5"/>
    </g>
  `),
  entryIcon('favorite', `
    <g transform="rotate(-5 48 51)">
      <path d="M10 28a8 8 0 0 1 8-8h19c5 0 7 7 12 7h30a8 8 0 0 1 8 8v33a10 10 0 0 1-10 10H20a10 10 0 0 1-10-10Z" fill="#525DD6"/>
      <rect x="20" y="29" width="59" height="35" rx="5" transform="rotate(10 50 46)" fill="#BCC9FF"/>
      <rect x="16" y="33" width="63" height="34" rx="5" fill="white"/>
      <path d="M21 80c-6 0-9-3-10-9L7 49a8 8 0 0 1 8-10h66c6 0 9 4 8 10l-3 22c-1 6-4 9-10 9Z" fill="url(#tile)"/>
      <path d="M11 52c-1-6 0-10 6-10h54" stroke="url(#edge)" stroke-width="2.4"/>
      <path d="m48 43 5.4 10.2 11.4 2-8.2 8.2 1.7 11.1L48 69.4l-10.3 5.1 1.7-11.1-8.2-8.2 11.4-2Z" fill="#FFC343" stroke="white" stroke-width="4"/>
    </g>
  `)
)

function toDataUri(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
}

/**
 * 把某个 class 的 background-image 换成新的 data URI。
 * 规则块里已有 background-image 就替换，没有就在块尾补一行。
 */
function injectIcon(css, className, dataUri) {
  const escaped = className.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')
  const withImage = new RegExp(
    `(\\.${escaped}\\s*\\{[^}]*background-image:\\s*)url\\("data:image\\/svg\\+xml;base64,[^"]*"\\)`
  )

  if (withImage.test(css)) {
    return { css: css.replace(withImage, `$1url("${dataUri}")`), mode: 'replace' }
  }

  const block = new RegExp(`(\\.${escaped}\\s*\\{)([^}]*)(\\})`)

  if (block.test(css)) {
    return {
      css: css.replace(block, (match, head, body, tail) => `${head}${body}  background-image: url("${dataUri}");\n${tail}`),
      mode: 'insert'
    }
  }

  return { css, mode: 'missing' }
}

function main() {
  if (!fs.existsSync(WXSS_PATH)) {
    console.error(`找不到样式文件：${WXSS_PATH}`)
    process.exit(1)
  }

  let css = fs.readFileSync(WXSS_PATH, 'utf8')
  let failed = 0

  ICONS.forEach((icon) => {
    const dataUri = toDataUri(icon.svg)
    const result = injectIcon(css, icon.className, dataUri)

    css = result.css

    if (result.mode === 'missing') {
      failed++
      console.error(`✗ .${icon.className} 未在 wxss 中找到，已跳过`)
    } else {
      console.log(`✓ .${icon.className}（${result.mode === 'replace' ? '替换' : '插入'}，${dataUri.length} 字节）`)
    }
  })

  if (failed) {
    process.exit(1)
  }

  fs.writeFileSync(WXSS_PATH, css)
  console.log(`\n已写入 ${path.relative(process.cwd(), WXSS_PATH)}，共 ${ICONS.length} 个图标`)
}

if (require.main === module) main()
module.exports = { entrySvg }
