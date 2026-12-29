// 本机快照和服务端都以每题最近一次作答区分状态。两种状态都计入错题总数。
function objectiveEntries(wrongBook) {
  return Object.entries(wrongBook || {}).filter(([id, record]) =>
    id && record && !record.subjective && record.wrongCount > 0)
}

function collectIds(wrongBook, correct) {
  return objectiveEntries(wrongBook)
    .filter(([, record]) => !!record.mastered === correct)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .map(([id]) => id)
}

function getPendingIds(wrongBook) { return collectIds(wrongBook, false) }
function getMasteredIds(wrongBook) { return collectIds(wrongBook, true) }

function summarizeWrongBook(wrongBook) {
  const entries = objectiveEntries(wrongBook)
  const mastered = entries.filter(([, record]) => record.mastered).length
  return { total: entries.length, mastered, pending: entries.length - mastered }
}

module.exports = { getMasteredIds, getPendingIds, summarizeWrongBook }
