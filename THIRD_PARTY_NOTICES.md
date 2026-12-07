# 第三方组件与许可证说明

FileScope 自身源码采用 MIT License（见 `LICENSE`）。

发布 `FileScope.exe` 或在源码仓库中分发时，还会涉及以下第三方组件：

## 1. Three.js

- 用途：3D 视图、U 盘 3D 模型
- 文件：`public/vendor/three.min.js`
- 许可证：MIT
- 官网：https://threejs.org/
- 源码：https://github.com/mrdoob/three.js

## 2. Node.js

- 用途：后台文件索引、HTTP/SSE 服务
- 分发形式：`runtime/node.exe`（不提交到 Git 仓库）
- 许可证：Node.js 使用 MIT 及若干第三方许可证
- 官网：https://nodejs.org/
- 许可证文本：https://github.com/nodejs/node/blob/main/LICENSE

如果你把 `node.exe` 一起打包进 Release，建议同时附带 Node.js 的 LICENSE 文件。

## 3. Microsoft WebView2 SDK

- 用途：Windows 原生窗口中的 Edge WebView2 宿主
- 文件：
  - `build/sdk/Microsoft.Web.WebView2.Core.dll`
  - `build/sdk/Microsoft.Web.WebView2.WinForms.dll`
  - `build/sdk/WebView2Loader.dll`
- 许可证：Microsoft 软件许可条款
- 文档：https://learn.microsoft.com/microsoft-edge/webview2/
- SDK 下载：https://developer.microsoft.com/microsoft-edge/webview2/

## 4. .NET Framework / Windows API

- 用途：启动器、托盘、窗口、系统调用
- 遵循 Microsoft 的相应许可条款。

## 5. 字体

界面优先使用 Windows 自带的 **Microsoft YaHei UI / Microsoft YaHei / Cascadia Mono / Consolas**，不额外分发字体文件。

---

如果你准备把项目公开，建议保留本文件，并在 Release 中一并提供相关许可证文本。
