const remoteData = require('./remote-data-repository.js')
const authRepository = require('./auth-repository.js')
const preferenceRepository = require('./preference-repository.js')
const trialPractice = require('./trial-practice.js')
const { getFavoriteIds, hasFavorite } = require('../utils/favorites.js')
const { getPendingIds, getMasteredIds, summarizeWrongBook } = require('../utils/wrong-book.js')

module.exports = {
  getPreferences: preferenceRepository.getPreferences,
  savePreferences: preferenceRepository.savePreferences,
  updatePreferenceSwitch: preferenceRepository.updatePreferenceSwitch,
  updatePreferenceChoice: preferenceRepository.updatePreferenceChoice,
  resetPreferences: preferenceRepository.resetPreferences,
  getAuth: authRepository.getAuth,
  login: authRepository.login,
  loginWithEmail: authRepository.loginWithEmail,
  loginWithCode: authRepository.loginWithCode,
  sendAuthCode: authRepository.sendCode,
  logout: authRepository.logout,
  updateAuthProfile: authRepository.updateProfile,
  clearAuth: authRepository.clearAuth,
  getFavoriteIds, hasFavorite, getPendingIds, getMasteredIds, summarizeWrongBook,
  addQuestionFavorite: remoteData.addQuestionFavorite,
  removeQuestionFavorite: remoteData.removeQuestionFavorite,
  getSubjectSummaries: remoteData.getSubjectSummaries,
  getSubjectDetail: remoteData.getSubjectDetail,
  getCatalogStats: remoteData.getCatalogStats,
  getBankQuiz: remoteData.getBankQuiz,
  getSubjectQuiz: remoteData.getSubjectQuiz,
  getQuestionIndex: remoteData.getQuestionIndex,
  findQuestionEntries: remoteData.findQuestionEntries,
  getFavorites: remoteData.getFavorites,
  getWrongBook: remoteData.getWrongBook,
  getDailyLog: remoteData.getDailyLog,
  getStudyTime: remoteData.getStudyTime,
  getProgress: remoteData.getProgress,
  getScopeMeta: remoteData.getScopeMeta,
  toggleQuestionFavorite: remoteData.toggleQuestionFavorite,
  removeQuestionFavorites: remoteData.removeQuestionFavorites,
  clearWrongBook: remoteData.clearWrongBook,
  clearFavorites: remoteData.clearFavorites,
}
module.exports.refreshRemote = remoteData.refresh
module.exports.isRemoteEnabled = remoteData.isEnabled
module.exports.getRemoteStatistics = remoteData.getStatistics
module.exports.getRemoteRecent = function (storage) {
  return !authRepository.getAuth(storage).loggedIn ? trialPractice.recent(storage) : remoteData.getRecent(storage)
}
module.exports.getResumableSession = function (storage) {
  const auth = authRepository.getAuth(storage)
  const snapshot = !auth.loggedIn ? trialPractice.resumable(storage) : storage.get(`qandaOnline:${auth.userId}:${storage.get(`qandaOnlineLast:${auth.userId}`) || ''}`)
  if (snapshot && snapshot.status === 'IN_PROGRESS' && !snapshot.viewCompleted && !snapshot.released && !snapshot.releaseCommand) {
    const state = snapshot.localState || {}
    const route = snapshot.route || {}
    // 首页只需要续答指针与摘要，答案和整卷数据留在快照里。
    return {
      sessionId: snapshot.id,
      config: { bankId: route.bankId || snapshot.questionBankId, title: snapshot.title || route.title || '', mode: route.mode || (snapshot.configuration || {}).mode },
      questionCount: (snapshot.items || state.questionIds || []).length,
      currentIndex: Number.isInteger(state.currentIndex) ? state.currentIndex : snapshot.currentIndex,
      durationSeconds: Number.isFinite(state.elapsedTime) ? state.elapsedTime : snapshot.durationSeconds
    }
  }
  if (!auth.loggedIn) return null
  const overview = remoteData.getOverview(storage)
  const recentItems = overview && Object.prototype.hasOwnProperty.call(overview, 'recentSession')
    ? overview.recentSession ? [overview.recentSession] : []
    : remoteData.getRecent(storage)
  for (const recent of recentItems) {
    if (recent.status !== 'IN_PROGRESS') continue
    const local = storage.get(`qandaOnline:${auth.userId}:${recent.id}`)
    if (local && (local.status !== 'IN_PROGRESS' || local.viewCompleted)) continue
    // 正常离开答题页会释放设备。只有版本仍吻合时，才可沿用本机停留位置。
    const sameVersion = local && Number.isInteger(recent.version) && local.version === recent.version
    return {
      sessionId: recent.id,
      config: { bankId: recent.questionBankId, title: recent.title, mode: recent.mode },
      questionCount: recent.questionCount,
      currentIndex: sameVersion && local.localState ? local.localState.currentIndex : undefined,
      durationSeconds: recent.durationSeconds
    }
  }
  return null
}
module.exports.getRemoteHistory = remoteData.getHistory
module.exports.getRemoteAnnouncements = remoteData.getAnnouncements
module.exports.getRemoteAnnouncementPreview = remoteData.getAnnouncementPreview
module.exports.getRemoteRecommendations = remoteData.getRecommendations
module.exports.getRemoteRecommendationPage = remoteData.getRecommendationPage
module.exports.loadRemoteRecommendations = remoteData.refreshRecommendations
module.exports.loadRemoteQuestion = remoteData.loadQuestion

module.exports.searchRemoteQuestions = remoteData.searchQuestions

module.exports.getRemoteOverview = remoteData.getOverview
module.exports.refreshRemoteOverview = remoteData.refreshOverview
module.exports.getRemoteCollection = remoteData.getCollection
module.exports.getRemoteCollectionSummary = remoteData.getCollectionSummary
module.exports.getRemoteCatalogPage = remoteData.getCatalogPage
module.exports.getRemoteSubjectPage = remoteData.getSubjectPage
module.exports.getRemoteResourceState = remoteData.getResourceState
module.exports.getRemoteAnnouncementTotal = remoteData.getAnnouncementTotal
module.exports.loadRemoteSubjects = remoteData.refreshSubjects
module.exports.loadRemoteSubject = remoteData.loadSubject
module.exports.loadRemoteBanks = remoteData.refreshBanks
module.exports.loadRemoteBank = remoteData.loadBank
module.exports.loadRemoteChapters = remoteData.loadChapters
module.exports.getRemoteChapters = remoteData.getChapters
module.exports.previewRemotePracticeScope = remoteData.previewPracticeScope

module.exports.getRemoteAnnouncementIndex = remoteData.getAnnouncementIndex

module.exports.getCatalogSubjects = remoteData.getCatalogSubjects
