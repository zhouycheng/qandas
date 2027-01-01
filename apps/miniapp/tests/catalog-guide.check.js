const assert = require('node:assert/strict')
const filters = require('../miniprogram/repositories/catalog-filters.js')
const api = require('../miniprogram/repositories/api-transport.js')

let definition
global.Page = page => { definition = page }
let toast
global.wx = { showToast(options) { toast = options.title } }
global.getApp = () => ({})
global.getCurrentPages = () => []
require('../miniprogram/page/bank-detail/index.js')

const tick = () => new Promise(resolve => setImmediate(resolve))
const change = value => ({ detail: { value: String(value) } })
const options = async path => ({ ok: true, data: path === '/colleges'
  ? [{ id: 'cs', name: '计算机学院' }] : [{ id: 'net', name: '网络工程' }] })

function createPage(values = {}) {
  const storage = { get: key => values[key], set: (key, value) => { values[key] = value } }
  return {
    ...definition, data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch) },
    viewModel: { storage, beginFilterRefresh() {}, cancelFilterRefresh() {}, closeConfig() {},
      clearSearch: () => ({ data: { searchResults: [] } }) },
    refreshCatalog: tick, refreshFilteredCatalog: tick
  }
}

async function main() {
  const values = { qandaCatalogGuideSeen: true }
  const page = createPage(values)
  const { storage } = page.viewModel
  assert.equal(filters.shouldShowGuide(storage), true, '旧版看过不等于用户确认')
  api.getAll = async () => ({ ok: false, reason: '网络异常' })
  const shown = page.onShow()
  assert.equal(page.data.guideStep, 1, '进入即显示，无需等待筛选选项')
  await shown
  assert.equal(page.data.filterError, '网络异常')
  assert.equal(page.data.guideStep, 1, '读取失败时仍可查看教程')
  api.getAll = options
  await page.loadFilters()
  page.handleGuideNext()
  page.handleSearchFocus()
  assert.equal(page.data.guideStep, 2, '聚焦搜索不关闭教程')
  page.prepareSearch('高数')
  assert.equal(page.data.guideStep, 2, '搜索中仍保留教程')
  page.handleSearchCancel()
  page.onHide()
  await page.onShow()
  assert.equal(page.data.guideStep, 2, '切页回来保留进度')
  page.handleGuidePrevious()
  assert.equal(page.data.guideStep, 1)
  assert.equal(values[filters.KEY], undefined, '翻页不修改筛选')
  await page.handleCollegeFilter(change(1))
  assert.equal(page.data.guideStep, 2)
  await page.handleMajorFilter(change(1))
  assert.equal(page.data.guideStep, 3)
  await page.handleGradeFilter(change(2))
  assert.equal(page.data.guideStep, 4)
  page.handleGuideNext()
  assert.equal(page.data.guideStep, 4, '末步不会自动关闭')
  assert.equal(values.qandaCatalogGuideAcknowledged, undefined)

  const existing = createPage(values)
  await existing.onShow()
  assert.ok(existing.data.guideStep, '已筛选但未确认仍然显示')
  await existing.handleFilterToggle()
  assert.ok(existing.data.guideStep, '重置筛选不会隐藏教程')
  await existing.handleFilterToggle()
  assert.ok(existing.data.guideStep, '恢复筛选不会隐藏教程')
  const set = existing.viewModel.storage.set
  existing.viewModel.storage.set = () => { throw new Error('缓存空间不足') }
  existing.handleGuideAcknowledge()
  assert.ok(existing.data.guideStep, '确认保存失败时仍可重试')
  assert.equal(toast, '确认未保存，请重试')
  assert.equal(filters.shouldShowGuide(storage), true)
  existing.viewModel.storage.set = set
  existing.handleGuideAcknowledge()
  assert.equal(existing.data.guideStep, 0)
  assert.equal(values.qandaCatalogGuideAcknowledged, true)
  assert.equal(filters.shouldShowGuide(storage), false)
  assert.deepEqual(filters.read(storage), { collegeId: 'cs', majorId: 'net', grade: 2 })
  const next = createPage(values)
  await next.onShow()
  assert.equal(next.data.guideStep, 0, '知道了之后不再主动显示')
  next.showFilterGuide()
  assert.equal(next.data.guideStep, 1, '可以主动重看')
  next.handleGuideAcknowledge()
  assert.equal(next.data.guideStep, 0)

  for (const target of [{ bankId: 'shared' }, { subjectId: 's' }, { intent: 'test' }]) {
    global.getApp = () => ({ consumePendingBankTarget: () => target })
    const direct = createPage()
    await direct.onShow()
    assert.equal(direct.data.guideStep, 1, '分享、科目定位与模拟考入口都显示教程')
  }
  console.log('题库筛选教程通过，覆盖进入即显示、联动筛选、切页保留、异常、确认与主动重看')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
