const assert = require('node:assert/strict')
const { BankDetailViewModel } = require('../miniprogram/viewmodels/bank-detail-viewmodel.js')
const { INITIAL_PRESET } = require('../miniprogram/utils/practice-presets.js')

async function main() {
  let definition, releaseOld, failNextPage = true
  global.Page = value => { definition = value }
  global.wx = { showLoading() {}, hideLoading() {}, hideKeyboard() {} }
  require('../miniprogram/page/bank-detail/index.js')
  const pages = []
  const banks = [
    { id: 'a', subjectId: 's1', subjectName: '语言基础', name: 'Python 基础', questionCount: 4, activeQuestionCount: 4 },
    { id: 'b', subjectId: 's2', subjectName: '进阶', name: '应用篇', questionCount: 3, activeQuestionCount: 3 }
  ]
  const chapters = { a: [], b: [{ id: 'c', name: 'Python 编程', questionCount: 3 }] }
  const subjects = banks.map(bank => ({ id: bank.subjectId, name: bank.subjectName, banks: [bank], bankCount: 1 }))
  const vm = new BankDetailViewModel({ repository: {
    getSubjectSummaries: () => subjects, getSubjectDetail: id => subjects.find(s => s.id === id),
    getProgress: () => ({}), getRemoteChapters: (_, id) => chapters[id],
    getPreferences: () => ({ practicePresets: [INITIAL_PRESET] }),
    loadRemoteBanks(_, query) {
      if (query.keyword === '旧') return new Promise(resolve => { releaseOld = resolve })
      pages.push(query.page)
      return Promise.resolve()
    },
    getRemoteCatalogPage: ({ page }) => ({ data: { items: [banks[page - 1]], total: 21 } }),
    loadRemoteBank: async (_, id) => banks.find(b => b.id === id),
    async loadRemoteChapters(_, id) {
      if (id === 'b' && failNextPage) throw new Error('章节暂时不可用')
      return chapters[id]
    },
    previewRemotePracticeScope: async () => ({ availableCount: 3 })
  } })
  const page = {
    ...definition, viewModel: vm, data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch) },
    refreshCatalog() {}
  }
  const input = value => ({ detail: { value } })
  const tap = dataset => ({ currentTarget: { dataset } })
  page.applyViewModelResult(vm.load())
  assert.equal(page.data.subjectId, 's1', '首次进入题库默认选中第一门科目')
  assert.deepEqual(page.data.subjects.map(subject => subject.active), [true, false])
  const group = page.data.chapterGroups[0]
  assert.equal(group.wholeBank, true)
  assert.equal(group.rows[0].displayTitle, 'Python 基础', '未分章的独立题库只显示题库名')
  const old = page.handleSearchConfirm(input('旧'))
  await page.handleSearchConfirm(input('python'))
  releaseOld()
  await old
  assert.deepEqual(page.data.searchResults[0].titleParts, ['', 'Python', ' 基础'])
  assert.equal(page.data.searchResults[0].sourceParts.join(''), '语言基础')
  await page.handleSearchMore()
  assert.equal(page.data.searchError, '章节暂时不可用')
  assert.equal(vm.remoteSearchPage, 1)
  failNextPage = false
  await page.handleSearchRetry()
  assert.deepEqual(pages, [1, 2, 2])
  assert.equal(page.data.searchError, '')
  assert.equal(page.data.searchResults.length, 2)
  const hit = page.data.searchResults[1]
  await page.handleSearchConfigure(tap(hit))
  assert.equal(vm.sheetTarget.bankId, 'b')
  assert.equal(vm.sheet.chapterId, 'c')
  assert.equal(page.data.sheetStartSummary, '3 题')
  page.handleSheetClose()
  assert.equal(page.data.searchKeyword, 'python')
  assert.equal(page.data.searchActive, true)
  assert.equal(page.data.searchResults[1].chapterId, 'c')
  assert.equal(vm.currentSubjectId, 's1', '跨科配置不改变浏览科目')
  page.handleSearchInput(input('新'))
  assert.deepEqual(page.data.searchResults, [], '输入新词立即撤掉旧命中')
  page.handleSearchCancel()
  assert.equal(page.data.searchActive, false)
  assert.equal(vm.remoteSearchPage, 0)

  page.setData({ showBankTitles: true, chapterGroups: [group, { id: 'other', wholeBank: false }] })
  page.handleGroupToggle(tap({ id: 'a' }))
  assert.deepEqual(page.data.foldedBanks, {})
  page.handleGroupToggle(tap({ id: 'other' }))
  page.handleSubjectSwitch(tap({ subjectId: 's1' }))
  assert.equal(page.data.foldedBanks.other, true, '重复点击科目保留折叠状态')
  page.handleSubjectSwitch(tap({ subjectId: 's2' }))
  assert.deepEqual(page.data.foldedBanks, {})
  assert.equal(page.data.subjectId, 's2')
  assert.deepEqual(page.data.subjects.map(subject => subject.active), [false, true])
  console.log('题库交互通过，覆盖无章节题库、折叠、切科、搜索取消、迟到响应、翻页重试与跨科配置')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
