// 将校园系列原图统一裁成首页通栏插画。运行 node scripts/prepare-home-covers.cjs。
const { pathToFileURL } = require('url')
const { COVER_BY_DAY_PART } = require('../miniprogram/utils/home-content.js')
const fs = require('fs')
const path = require('path')
const os = require('os')
const { spawn } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const SRC_DIR = path.join(ROOT, 'design/home-covers/campus')
const OUT_DIR = path.join(ROOT, 'miniprogram/assets/home')

// 五张原图均为 1672 × 941，上沿统一裁去 80px，保留相同的构图。
const CARD_RATIO = 750 / 350
const SRC_WIDTH = 1672
const OUT_WIDTH = 960
const OUT_HEIGHT = Math.round(OUT_WIDTH / CARD_RATIO)
const CROP_TOP = 80
const QUALITY = 76
const DEBUG_PORT = 9333

const browserPath = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].find((file) => file && fs.existsSync(file))

if (!browserPath) {
  console.error('未找到 Chrome 或 Edge，请通过 CHROME_PATH 指定浏览器路径')
  process.exit(1)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function buildHtml(srcPath) {
  const scale = OUT_WIDTH / SRC_WIDTH
  const offsetTop = Math.round(CROP_TOP * scale)

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; padding: 0; background: #22306b; }
  .window { position: relative; width: ${OUT_WIDTH}px; height: ${OUT_HEIGHT}px; overflow: hidden; }
  .window img { position: absolute; left: 0; top: -${offsetTop}px; width: ${OUT_WIDTH}px; height: auto; display: block; }
</style></head><body>
  <div class="window"><img src="${pathToFileURL(srcPath).href}"></div>
</body></html>`
}

/** 极简 CDP 客户端：够用就好，不引任何依赖 */
async function connect(wsUrl) {
  const socket = new WebSocket(wsUrl)
  const pending = new Map()
  let seq = 0

  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })

  socket.addEventListener('message', (event) => {
    let message

    try {
      message = JSON.parse(event.data)
    } catch (error) {
      return
    }

    const slot = pending.get(message.id)

    if (slot) {
      pending.delete(message.id)

      if (message.error) {
        slot.reject(new Error(`${message.error.message} (${message.error.code})`))
      } else {
        slot.resolve(message.result)
      }
    }
  })

  return {
    send(method, params, sessionId) {
      seq += 1
      const id = seq

      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        socket.send(JSON.stringify(Object.assign({ id, method, params: params || {} }, sessionId ? { sessionId } : {})))
      })
    },
    close() {
      socket.close()
    }
  }
}

async function waitForEndpoint(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)

      if (response.ok) {
        return await response.json()
      }
    } catch (error) {
      // 还没起来，继续等
    }

    await sleep(120)
  }

  throw new Error(`调试端口未就绪：${url}`)
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qanda-covers-'))
  const browser = spawn(browserPath, [
    '--user-data-dir=' + tmpDir,
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${DEBUG_PORT}`,
    'about:blank'
  ], { stdio: 'ignore' })

  const results = []
  let client = null

  try {
    const version = await waitForEndpoint(`http://127.0.0.1:${DEBUG_PORT}/json/version`, 15000)
    client = await connect(version.webSocketDebuggerUrl)

    for (const key of Object.keys(COVER_BY_DAY_PART)) {
      const srcPath = path.join(SRC_DIR, key + '.jpg')

      if (!fs.existsSync(srcPath)) {
        throw new Error(`源图缺失：${srcPath}`)
      }

      const tmpHtml = path.join(tmpDir, `qanda-cover-${key}.html`)
      fs.writeFileSync(tmpHtml, buildHtml(srcPath))

      const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true })

      await client.send('Page.enable', {}, sessionId)
      await client.send('Emulation.setDeviceMetricsOverride', {
        width: OUT_WIDTH,
        height: OUT_HEIGHT,
        deviceScaleFactor: 1,
        mobile: false
      }, sessionId)
      await client.send('Page.navigate', { url: pathToFileURL(tmpHtml).href }, sessionId)

      const decoded = await client.send('Runtime.evaluate', {
        expression: 'document.images[0].decode().then(() => document.images[0].naturalWidth)',
        awaitPromise: true
      }, sessionId)
      if (decoded.result.value !== SRC_WIDTH) throw new Error('封面尺寸错误或解码失败：' + srcPath)

      const shot = await client.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: QUALITY,
        captureBeyondViewport: false,
        clip: { x: 0, y: 0, width: OUT_WIDTH, height: OUT_HEIGHT, scale: 1 }
      }, sessionId)

      const outPath = path.join(OUT_DIR, `cover-${key}.jpg`)
      fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'))
      fs.rmSync(tmpHtml, { force: true })

      await client.send('Target.closeTarget', { targetId })

      results.push({ key, outPath, size: fs.statSync(outPath).size })
    }
  } finally {
    if (client) {
      client.close()
    }

    if (browser.exitCode === null && !browser.signalCode) {
      const closed = new Promise(resolve => browser.once('close', resolve))
      browser.kill()
      await closed
    }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 })
  }

  results.forEach((item) => {
    console.log(`${item.key.padEnd(8)} ${OUT_WIDTH}x${OUT_HEIGHT} q${QUALITY}  ${Math.round(item.size / 1024)} KB  ${path.basename(item.outPath)}`)
  })

  const total = results.reduce((sum, item) => sum + item.size, 0)
  const magic = fs.readFileSync(results[0].outPath).subarray(0, 2).toString('hex')

  console.log(`合计 ${Math.round(total / 1024)} KB（预算 230KB）；格式 magic ${magic}${magic === 'ffd8' ? ' = 真 JPEG' : ' 异常'}`)
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
