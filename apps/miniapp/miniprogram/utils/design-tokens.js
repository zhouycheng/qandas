// Shared by WXSS generation, charts and image generators.
const colors = {
  brand: '#2563EB', 'brand-dark': '#1D4ED8', 'brand-soft': '#EFF6FF',
  'text-main': '#1F2937', 'text-sub': '#667085', 'text-muted': '#667085',
  'text-disabled': '#9CA3AF', line: '#E5E7EB', 'control-border': '#667085',
  card: '#FFFFFF', 'page-bg': '#F5F7FA', 'disabled-bg': '#E5E7EB',
  success: '#15803D', 'success-soft': '#F0FDF4', warning: '#B45309',
  'warning-soft': '#FFFBEB', danger: '#B91C1C', 'danger-soft': '#FEF2F2',
  'practice-body': '#404D61', 'practice-ring': '#CFD6E0',
  'practice-correct': '#08765D', 'practice-correct-soft': '#E7F7F1',
  'practice-wrong': '#BC3452', 'practice-wrong-soft': '#FDEEF1',
  'choice-body': '#252E3A', 'choice-letter': '#48546B', 'choice-ring': '#98A4B8',
  'choice-selected': '#285CE4', 'choice-selected-soft': '#E6EDFF',
  'choice-correct': '#077753', 'choice-correct-soft': '#DCF7EA',
  'choice-wrong': '#C53143', 'choice-wrong-soft': '#FFE6E9',
  'choice-missed': '#975D0A', 'choice-missed-soft': '#FEF1D2',
  'trend-blue': '#89B1FF', 'trend-light': '#C2D7FF', 'trend-bright': '#6097FF',
  'feedback-dot': '#FF3B30',
  mask: 'rgba(15, 23, 42, 0.45)'
}
const homeSkyColors = {
  dawn: '#11175C', morning: '#C3E2FF', noon: '#BDEEFF', afternoon: '#D3E4FF', evening: '#092476'
}
// 首页插画的高光与主色。
const homeEntryColors = {
  recent: ['#FFDC75', '#F09824'],
  mock: ['#7AC5FF', '#355DF1'],
  wrong: ['#FF9380', '#E93651'],
  favorite: ['#AFA2FF', '#6059DE']
}
// 学习入口的线性图标使用浅色填充与深色描边。
const studyEntryColors = {
  recent: ['#D6E7FF', colors.brand],
  mock: ['#D0F1F0', '#0B8085'],
  wrong: ['#FFE2DC', '#CC4D3E'],
  favorite: ['#FFEDBD', '#AB6A0E']
}
const fontSizes = { caption: 11, secondary: 12, body: 14, title: 16, display: 18, metric: 24 }
const lineHeights = { caption: 16, secondary: 18, body: 22, title: 24, display: 26, metric: 32 }
const readingSizes = { small: 14, normal: 18, large: 20, xlarge: 22, xxlarge: 24 }
const spacing = { xs: 8, sm: 16, md: 24, lg: 32, xl: 48 }
const radii = { tag: 16, control: 24, card: 24, overlay: 40 }
const minTouchSize = 44
// Milliseconds. Keep exit animations and component removal timers in sync.
const motion = { press: 100, feedback: 160, enter: 200, slide: 220, exit: 160 }
const fontFamily = '-apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Helvetica Neue", Arial, sans-serif'
const questionFontFamily = '"Times New Roman", Times, "Liberation Serif", "Noto Serif", ' + fontFamily
const codeFontFamily = 'ui-monospace, "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace'
module.exports = { colors, homeSkyColors, homeEntryColors, studyEntryColors, fontSizes, lineHeights, readingSizes, spacing, radii, minTouchSize, motion, fontFamily, questionFontFamily, codeFontFamily }
