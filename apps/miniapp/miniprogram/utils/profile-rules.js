const { ANONYMOUS_NAME } = require('./auth-session.js')

const GRADE_LABELS = ['大一', '大二', '大三', '大四', '已毕业']
function scopeKey(auth) {
  return auth && auth.userId || ''
}
function successCommand(auth, title) {
  return { type: 'back', title }
}

// 随账号资料一起加载，登录页和个人资料页注册时无需再注入独立的资料补全及头像模块。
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

/**
 * 原生 chooseAvatar 返回的是临时文件路径，不能直接作为长期头像保存。
 * 统一压缩到 160x160 并转成 data URL，供个人资料页与登录后资料补全弹窗共用。
 */
function prepareAvatarImage(platform, tempPath, isCurrent) {
  const active = typeof isCurrent === 'function' ? isCurrent : () => true
  return new Promise((resolve, reject) => {
    if (!tempPath) {
      reject(new Error('请重新选择头像'))
      return
    }
    platform.compressImage({
      src: tempPath,
      quality: 80,
      compressedWidth: 160,
      compressedHeight: 160,
      success(image) {
        if (!active()) {
          reject(new Error(''))
          return
        }
        platform.getFileSystemManager().readFile({
          filePath: image.tempFilePath,
          encoding: 'base64',
          success(file) {
            if (!active()) {
              reject(new Error(''))
              return
            }
            const data = file && file.data
            const type = typeof data === 'string' && (data.startsWith('/9j/') ? 'jpeg' : data.startsWith('iVBORw0KGgo') ? 'png' : '')
            if (!type || data.length > 87384) {
              reject(new Error('头像过大或格式不支持，请重新选择'))
              return
            }
            resolve(`data:image/${type};base64,${data}`)
          },
          fail() { reject(new Error('头像读取失败，请重新选择')) }
        })
      },
      fail() { reject(new Error('头像处理失败，请重新选择')) }
    })
  })
}

module.exports = {
  GRADE_LABELS,
  scopeKey,
  successCommand,
  needsProfileSetup,
  isProfileSetupSkipped,
  markProfileSetupSkipped,
  shouldPromptProfileSetup,
  prepareAvatarImage
}
