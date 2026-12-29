// 从 apps/miniapp 运行 node scripts/prepare-my-assets.cjs。封面缩放使用 macOS 自带的 sips。
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { entrySvg } = require('./generate-home-icons.cjs')
const { homeEntryColors } = require('../miniprogram/utils/design-tokens.js')

const output = path.resolve(__dirname, '../miniprogram/assets/my')
fs.mkdirSync(output, { recursive: true })
execFileSync('sips', ['-Z', '1080', '-s', 'format', 'jpeg', '-s', 'formatOptions', '82',
  path.resolve(__dirname, '../design/my/countdown.jpg'), '--out', path.join(output, 'countdown.jpg')])

// 调节旋钮和分栏窗口沿用首页的蓝色、紫色插画色板。
fs.writeFileSync(path.join(output, 'practice.svg'), entrySvg(homeEntryColors.mock, `
  <g transform="rotate(-10 48 46)">
    <rect x="13" y="14" width="70" height="68" rx="17" fill="#2A56D3"/>
    <rect x="13" y="10" width="70" height="68" rx="17" fill="url(#tile)"/>
    <path d="M15 35v-8a15 15 0 0 1 15-15h34" stroke="url(#edge)" stroke-width="2.5"/>
    <path d="M29 35h38M29 59h38" stroke="#295CC7" stroke-opacity=".55" stroke-width="8"/>
    <path d="M29 33h38M29 57h38" stroke="#EBF8FF" stroke-width="7"/>
    <g fill="#2451B3" opacity=".42"><circle cx="58" cy="36" r="10"/><circle cx="38" cy="60" r="10"/></g>
    <circle cx="58" cy="32" r="10" fill="white"/>
    <circle cx="38" cy="56" r="10" fill="#FFC244" stroke="white" stroke-width="3"/>
  </g>
`) + '\n')

fs.writeFileSync(path.join(output, 'layout.svg'), entrySvg(homeEntryColors.favorite, `
  <rect x="20" y="10" width="64" height="63" rx="13" transform="rotate(9 52 42)" fill="#9994F6"/>
  <rect x="19" y="14" width="62" height="62" rx="12" transform="rotate(9 50 45)" fill="#DFE2FF"/>
  <g transform="rotate(-7 44 48)">
    <rect x="9" y="19" width="70" height="63" rx="13" fill="#514CD1"/>
    <rect x="9" y="16" width="70" height="63" rx="13" fill="url(#tile)"/>
    <rect x="11" y="18" width="66" height="59" rx="11" stroke="url(#edge)" stroke-width="2"/>
    <rect x="19" y="26" width="50" height="12" rx="4" fill="white"/>
    <rect x="19" y="44" width="17" height="24" rx="4" fill="#D9D7FF"/>
    <rect x="42" y="44" width="27" height="24" rx="4" fill="white"/>
  </g>
`) + '\n')
