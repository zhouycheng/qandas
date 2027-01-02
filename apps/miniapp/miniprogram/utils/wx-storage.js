const { createPracticeStorage } = require('../repositories/practice-storage.js')
const { createPracticeFiles, isAnswerFile } = require('../repositories/practice-files.js')

/**
 * 微信本地存储适配器。
 * 注入给 ViewModel / Repository，避免业务层直接依赖全局 wx。
 */
function createWxStorageAdapter(options) {
  const normalizedOptions = options || {}
  const storage = normalizedOptions.storage || (typeof wx !== 'undefined' ? wx : null)

  if (!storage) {
    return {
      get() {
        return null
      },

      set() {},

      remove() {},

      keys() {
        return []
      }
    }
  }

  function encryptionAvailable() {
    try {
      const info = storage.getAppBaseInfo ? storage.getAppBaseInfo() : storage.getSystemInfoSync ? storage.getSystemInfoSync() : null
      const parts = String(info && info.SDKVersion || '').split('.').map(Number), minimum = [2, 21, 3]
      for (let i = 0; i < minimum.length; i++) {
        if (!Number.isInteger(parts[i])) return false
        if (parts[i] !== minimum[i]) return parts[i] > minimum[i]
      }
      return true
    } catch (_) { return false }
  }

  const files = createPracticeFiles(storage)
  const cache = createPracticeStorage(storage, files)
  function loadSecret(key) {
    if (!storage.getStorage || !encryptionAvailable()) return Promise.reject(new Error('请更新微信后继续练习'))
    return new Promise((resolve, reject) => storage.getStorage({ key, encrypt: true, success: result => resolve(result.data), fail: reject }))
  }
  function saveSecret(key, data) {
    if (!storage.setStorage || !encryptionAvailable()) return Promise.reject(new Error('请更新微信后继续练习'))
    return new Promise((resolve, reject) => storage.setStorage({ key, data, encrypt: true, success: resolve, fail: reject }))
  }
  return {
    ...cache,
    answerFiles: !!files && typeof storage.getRandomValues === 'function',

    getEncrypted(key) {
      return isAnswerFile(key) ? files.readAnswer(key, loadSecret) : loadSecret(key)
    },

    setEncrypted(key, data) {
      return isAnswerFile(key) ? files.writeAnswer(key, data, saveSecret) : saveSecret(key, data)
    },

    keys() {
      try {
        return cache.info().keys
      } catch (error) {
        return []
      }
    },
    keysStrict() {
      return cache.info().keys
    }
  }
}

module.exports = {
  createWxStorageAdapter
}
