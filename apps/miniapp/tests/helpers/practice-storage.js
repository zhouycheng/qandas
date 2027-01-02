const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { createWxStorageAdapter } = require('../../miniprogram/utils/wx-storage.js')
const { encrypted } = require('./encrypted-storage.js')

const MiB = 1024 * 1024
const owner = 'owner'

function attachFiles(platform) {
  const files = new Map()
  let used = 0
  const read = path => {
    if (!files.has(path)) throw Object.assign(Error('no such file or directory'), { errCode: 1300002 })
    return files.get(path)
  }
  const fs = {
    limit: 100 * MiB,
    readdirSync(path) {
      const prefix = path + '/'
      return [...files.keys()].filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length))
    },
    writeFileSync(path, data, encoding) {
      const bytes = typeof data === 'string' ? Buffer.from(data, encoding) : Buffer.from(new Uint8Array(data))
      const next = used - (files.get(path)?.length || 0) + bytes.length
      if (next > fs.limit) throw Object.assign(Error('the maximum size of the file storage limit is exceeded'), { errCode: 1300202 })
      files.set(path, bytes)
      used = next
    },
    readFileSync(path, encoding, position = 0, length) {
      const bytes = read(path).subarray(position, length === undefined ? undefined : position + length)
      return encoding ? bytes.toString(encoding) : Uint8Array.from(bytes).buffer
    },
    unlinkSync(path) {
      used -= read(path).length
      files.delete(path)
    }
  }
  Object.assign(platform, {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getFileSystemManager: () => fs,
    getRandomValues({ length, success }) {
      queueMicrotask(() => success({ randomValues: Uint8Array.from(randomBytes(length)).buffer }))
    }
  })
  return { fs, files }
}

function memory(guest = false, withFiles = false) {
  const raw = new Map()
  let used = 0
  const size = text => text ? Buffer.byteLength(text) : 0
  const platform = {
    limit: 10 * MiB,
    getAppBaseInfo: () => ({ SDKVersion: '3.10.0' }),
    getStorageInfoSync: () => ({ keys: [...raw.keys()], currentSize: Math.ceil(used / 1024), limitSize: platform.limit / 1024 }),
    getStorageSync: key => raw.has(key) ? JSON.parse(raw.get(key)) : '',
    setStorageSync(key, value) {
      const text = JSON.stringify(value)
      const next = used + size(text) - size(raw.get(key))
      if (size(text) > MiB) throw Error('setStorageSync:fail data size exceeds limit')
      if (next > platform.limit) throw { errMsg: 'setStorageSync:fail storage limit exceeded' }
      if (this.onWrite) this.onWrite(key, value)
      raw.set(key, text)
      used = next
    },
    removeStorageSync(key) { used -= size(raw.get(key)); raw.delete(key) },
    setStorage({ key, data, encrypt, success, fail }) {
      assert(encrypt)
      assert(size(typeof data === 'string' ? data : JSON.stringify(data)) < 0.7 * MiB)
      secure.setEncrypted(key, data).then(success, fail)
    },
    getStorage({ key, encrypt, success, fail }) {
      assert(encrypt)
      secure.getEncrypted(key).then(data => success({ data }), fail)
    }
  }
  const secure = encrypted({ set: (key, value) => platform.setStorageSync(key, value), get: platform.getStorageSync })
  const fileStorage = withFiles ? attachFiles(platform) : {}
  const storage = createWxStorageAdapter({ storage: platform })
  if (!guest) storage.set('qandaAuth', { provider: 'email', userId: owner, token: 'test' })
  return { raw, platform, storage, ...fileStorage }
}

module.exports = { memory, attachFiles, owner, MiB }
