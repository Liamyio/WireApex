# WireApex · 极讯

给嵌入式开发者用的串口和 WebSocket 调试工具，界面是中文。全部数据留在本机，不上传，也没有统计。

- **在线体验（免安装）**：[https://liamyio.github.io/WireApex/](https://liamyio.github.io/WireApex/)（用 Chrome / Edge 可直接连本机 USB 串口或体验内置模拟设备）
- **桌面安装包**：[GitHub Releases](https://github.com/Liamyio/WireApex/releases)

![WireApex 的终端和示波器](docs/screenshot.png)

## 能做什么

- **终端**：文本（UTF-8、GBK）和 HEX 收发、搜索、导出、持续存文件、彩色命令行
- **波形示波器**：把设备发来的数字直接画成多通道曲线
- **波特率侦探**：不知道波特率时，自动试出最可能的一档
- **Modbus RTU**：自动找端口、读写寄存器、扫描从机、定时监控并画曲线、导出 Excel
- **自动化**：顺序发送、循环发送、自动应答、多种校验
- **ESP 开发板**：切换 DTR、RTS，一键复位，断线自动重连
- **防丢记录**：还有没导出的记录时，关闭前会提醒

软件自带模拟设备，没有硬件也能先试。每项功能的细节见[使用手册](docs/使用手册.md)。

## 支持哪些系统

| 系统 | 怎么用 | 串口 | WebSocket | 测试情况 |
| --- | --- | --- | --- | --- |
| Mac（M 系列芯片） | 安装版，或 Chrome / Edge | 可以 | 可以 | 真板测过 |
| Windows 10 / 11（64 位） | 安装版，或 Chrome / Edge | 可以 | 可以 | **还没有在 Windows 上测过** |
| 安卓 | 浏览器打开网页版 | 不保证 | 可以 | 没有真机测过 |
| iPhone / iPad | 浏览器打开网页版 | 不可以 | 见下面说明 | 没有真机测过 |

手机用 `https://` 打开网页版时，浏览器通常不允许连接局域网里的 `ws://` 设备，要改用 `wss://`，或在电脑上开局域网服务后用 `http://` 打开，做法见使用手册。

用过的板子有 ESP32（CP2102、CH340）、ESP32-S3、ESP8266 和 STM32。其中安装版目前只接过 CH340 的 ESP32，其余是在 Chrome 里测的。

## 安装版

可在 [GitHub Releases](https://github.com/Liamyio/WireApex/releases) 下载安装版，不需要另装浏览器或 Node.js。要求 macOS 13 或更高，或 64 位 Windows 10 或更高。

- **第一次打开被系统拦住**：安装包没有付费签名。Mac 到「系统设置 → 隐私与安全性」点「仍要打开」。Windows 点「更多信息 → 仍要运行」。
- **选串口**：窗口里显示系统的端口名，例如 `cu.usbserial-2130` 或 `COM3`，插上设备会自动出现。选过的会记住。
- **蓝牙提示**：Mac 上第一次选串口时可能询问，因为内核会顺带查找蓝牙串口。只用 USB 串口可以不允许。
- **局域网提示**：macOS 15 起，第一次连接局域网里的 WebSocket 设备时可能询问，需要允许。
- **更新**：没有自动更新，用新的安装包覆盖安装。
- 同一个串口不能同时被两个程序打开。安装版和浏览器版的设置分开保存。

## 从源码运行网页版

需要 Node.js 24（或 22.12 以上的 22 系列）。

```sh
npm ci
npm run build
npm start
```

然后用 Chrome 或 Edge 打开 [http://127.0.0.1:4173/](http://127.0.0.1:4173/)。构建过一次后，也可以双击 `WireApex.command`（Mac）或 `WireApex.cmd`（Windows）启动。服务只监听本机，按 Ctrl+C 停止。端口被占用时用环境变量 `BWL_PORT` 换一个。改代码时用 `npm run dev`。

`dist/` 也可以放到任何支持 HTTPS 的静态网站上。浏览器只在 HTTPS 或本机地址下开放串口。

## 打包安装版

```sh
npm ci
cd desktop
npm ci
npm run web
npm run dist:mac    # 在 Mac 上执行
npm run dist:win
```

安装包生成在 `desktop/release/`。首次打包会下载 Electron，要走代理时先设置 `NODE_USE_ENV_PROXY=1`。

## 测试

```sh
npm run typecheck
npm run format:check
npm test
npx playwright install chromium webkit
npm run test:e2e
# 检查打包好的 Mac 程序，不会打开任何串口
node tests/desktop.mjs desktop/release/mac-arm64/WireApex.app/Contents/MacOS/WireApex
```

端到端测试用模拟串口和本机 WebSocket，不需要接设备。设置 `BWL_CHANNEL=chrome` 或 `msedge`，再加 `-- --project=chromium`，可以用本机已安装的浏览器测试。

## 代码结构

- `src/wire.ts` 是传输和协议共享的字节契约。`src/transports/` 在主线程管理 I/O，`src/services/session.ts` 负责连接、确认、互斥、取消与恢复。
- `src/workers/engine.worker.ts` 接收可转移的字节缓冲区，处理 CRC、组帧、分帧、波特率评分、虚拟从机和波形环形缓冲。Canvas 按可见窗口获取降采样结果，保留局部极值。
- `src/components/mascot/mascotAssets.ts` 管理六个状态。自定义图放在 `public/mascot/`，文件名为 `idle`、`scanning`、`connected`、`crcError`、`timeout`、`wavePause` 加 `.webp`、`.png` 或 `.gif`。重启开发服务或重新构建后生效。默认立绘位于 `src/components/mascot/art/painted/`。加载顺序为用户自定义图、内置静态 WebP、暖色 SVG。开启减少动态效果时跳过自定义 WebP 和 GIF，保留自定义 PNG 与内置静态图。`npm run mascot` 只会重建备用 SVG。
- `src/styles.css` 集中定义色彩和间距，`src/components/workbench/plot.ts` 定义通道配色，`index.html` 与 `vite.config.ts` 控制浏览器和 PWA 启动色。
- `src/extensions/`、BLE、SLCAN、桌面桥接等文件只写了未来扩展契约。目前没有实现 BLE、CAN、原始 TCP/UDP、Tauri、差分、录制回放、双游标或时序泳道。
- `desktop/` 是安装版的外壳，页面与网页版是同一份代码。`main.cjs` 管理窗口、权限和串口的记忆，`chooser.*` 是选择串口的窗口。
- 第三方字体、图标和运行时许可见 `public/THIRD-PARTY-NOTICES.txt`。

环境变量和本地存储里的 `BWL`、`bwl` 来自旧名 BestWireLens，为了不丢失已有设置而保留。

## 许可证

本项目源码采用 [MIT License](LICENSE) 开源；第三方依赖与字体许可见 [THIRD-PARTY-NOTICES.txt](public/THIRD-PARTY-NOTICES.txt)。
