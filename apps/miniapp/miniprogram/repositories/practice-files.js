const { ChaCha20Poly1305, KEY_LENGTH, NONCE_LENGTH } = require('@stablelib/chacha20poly1305')
const { encode, decode } = require('@stablelib/utf8')

const PREFIX = 'qanda-practice-v2-'
const ANSWER = /^qandaAnswer:v1:([^:]+):file:[a-f0-9-]{36}$/
function isAnswerFile(key) { return ANSWER.test(key) }

function createPracticeFiles(wx) {
  const root = wx.env && wx.env.USER_DATA_PATH
  if (!root || !wx.getFileSystemManager) return null
  let fs
  try { fs = wx.getFileSystemManager() } catch (_) { return null }
  if (!fs || !['readFileSync', 'writeFileSync', 'unlinkSync', 'readdirSync'].every(name => typeof fs[name] === 'function')) return null
  const path = (key, suffix) => root + '/' + PREFIX + encodeURIComponent(key) + '.' + suffix
  const part = (key, index, slot) => path(key, index + '.' + slot)
  function remove(file) {
    try { fs.unlinkSync(file) } catch (_) { /* 索引已切换，启动时重试清理。 */ }
  }
  function collect(owner, keys, active) {
    let removed = 0
    for (const name of fs.readdirSync(root)) {
      if (!name.startsWith(PREFIX)) continue
      const match = /^(.+)\.(?:answer|(\d+)\.([01]))$/.exec(name.slice(PREFIX.length))
      if (!match) continue
      const key = decodeURIComponent(match[1])
      if (match[2] === undefined) {
        const answer = ANSWER.exec(key)
        if (!answer || answer[1] !== owner || keys.has(key)) continue
      } else if (active(key, match[2], match[3])) continue
      fs.unlinkSync(root + '/' + name)
      removed++
    }
    return removed
  }

  // 每块独立生成密钥与 nonce，微信加密缓存只保存这 44 字节。文件名绑定账号和本次写入。
  async function writeAnswer(key, text, saveSecret) {
    const secret = await new Promise((resolve, reject) => wx.getRandomValues({
      length: KEY_LENGTH + NONCE_LENGTH, success: result => resolve(new Uint8Array(result.randomValues)), fail: reject
    }))
    if (secret.length !== KEY_LENGTH + NONCE_LENGTH) throw new Error('答案资料加密失败，请重试')
    const cipher = new ChaCha20Poly1305(secret.subarray(0, KEY_LENGTH))
    try {
      const sealed = cipher.seal(secret.subarray(KEY_LENGTH), encode(text), encode(key))
      await saveSecret(key, Array.from(secret))
      fs.writeFileSync(path(key, 'answer'), sealed.buffer)
    } finally { cipher.clean(); secret.fill(0) }
  }
  async function readAnswer(key, loadSecret) {
    const secret = new Uint8Array(await loadSecret(key))
    if (secret.length !== KEY_LENGTH + NONCE_LENGTH) throw new Error('答案资料不完整')
    const cipher = new ChaCha20Poly1305(secret.subarray(0, KEY_LENGTH))
    try {
      const sealed = new Uint8Array(fs.readFileSync(path(key, 'answer')))
      const data = cipher.open(secret.subarray(KEY_LENGTH), sealed, encode(key))
      if (!data) throw new Error('答案资料校验失败')
      return decode(data)
    } finally { cipher.clean(); secret.fill(0) }
  }
  return {
    part, collect, remove, readAnswer, writeAnswer,
    removeAnswer: key => remove(path(key, 'answer')),
    read: file => fs.readFileSync(file, 'utf8'),
    write: (file, value) => fs.writeFileSync(file, value, 'utf8')
  }
}
module.exports = { createPracticeFiles, isAnswerFile }
