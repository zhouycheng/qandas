/**
 * 原生 chooseAvatar 返回的是临时文件路径，不能直接作为长期头像保存。
 * 统一压缩到 160x160 并转成 data URL，供个人资料页与登录后资料补全弹窗共用。
 */
function prepareAvatarImage(tempPath, isCurrent) {
  const active = typeof isCurrent === 'function' ? isCurrent : () => true
  return new Promise((resolve, reject) => {
    if (!tempPath) {
      reject(new Error('请重新选择头像'))
      return
    }
    wx.compressImage({
      src: tempPath,
      quality: 80,
      compressedWidth: 160,
      compressedHeight: 160,
      success(image) {
        if (!active()) {
          reject(new Error(''))
          return
        }
        wx.getFileSystemManager().readFile({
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

module.exports = { prepareAvatarImage }
