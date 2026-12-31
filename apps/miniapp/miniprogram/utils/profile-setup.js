const { ANONYMOUS_NAME } = require('./auth-session.js')

const SKIP_PREFIX = 'qandaProfileSetupSkip:'

/** 头像由后端首次建号分配默认款，资料是否需要补全只看昵称是否缺失或仍是匿名默认名。 */
function needsProfileSetup(profile) {
  const nickname = String(profile && profile.nickname || '').trim()
  return !nickname || nickname === ANONYMOUS_NAME
}

function skipKey(userId) {
  return SKIP_PREFIX + String(userId || '')
}

function isProfileSetupSkipped(storage, userId) {
  if (!storage || !userId || typeof storage.get !== 'function') return false
  try { return !!storage.get(skipKey(userId)) } catch (error) { return false }
}

function markProfileSetupSkipped(storage, userId) {
  if (!storage || !userId || typeof storage.set !== 'function') return false
  try { storage.set(skipKey(userId), { skippedAt: Date.now() }); return true } catch (error) { return false }
}

function shouldPromptProfileSetup(input, storage) {
  const data = input || {}
  if (!data.loggedIn || !data.userId) return false
  if (!needsProfileSetup(data)) return false
  return !isProfileSetupSkipped(storage, data.userId)
}

module.exports = {
  needsProfileSetup,
  isProfileSetupSkipped,
  markProfileSetupSkipped,
  shouldPromptProfileSetup
}
