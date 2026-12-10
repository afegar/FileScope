# 把 FileScope 上传到 GitHub（给电脑小白）

> **已经帮你准备好一个干净的源码文件夹：**
> `D:\应用\FileScope-GitHub-Source`
>
> 这个文件夹里没有 `Data`、`runtime` 和 `FileScope.exe`，可以直接把里面的内容拖到 GitHub 网页上传。
>
> 当前电脑上**没有安装 Git**，所以本文用最简单的方式：**在 GitHub 网页上上传**。  
> 你只需要一个 GitHub 账号，不需要会写代码。

## 一、先记住三句话

1. **只上传源码，不要上传 `Data`、`runtime`、`FileScope.exe`。**
2. **`FileScope.exe` 放到 GitHub 的 Releases 里，不要放在源码里。**
3. **截图里有本机路径，公开前最好先换成没有个人路径的截图；不确定就先建 Private 仓库。**

## 二、创建 GitHub 账号和仓库

1. 打开 https://github.com/ ，注册并登录。
2. 右上角 `+` → `New repository`。
3. 填写：
   - Repository name：`FileScope`
   - Description：`Windows 文件大小实时监控 + 2D/3D 星图 + U 盘风险检查`
   - 选择 `Public` 或 `Private`
   - **不要**勾选 `Add a README file`（你已经有 README）
4. 点 `Create repository`。

## 三、上传源码

在新建的仓库页面，点击：

`Add file` → `Upload files`

然后把下面这些**文件/文件夹**拖进去：

```text
server.js
public/                 （整个文件夹）
build/                  （只拖 build.ps1、*.cs、icon.ico、sdk/）
docs/                   （截图文件夹）
README.md
LICENSE
AI_DISCLOSURE.md
THIRD_PARTY_NOTICES.md
GITHUB_UPLOAD.md
FileScope.ico
启动文件监控.cmd
打开界面.ps1
```

### 不要拖进去

```text
Data/                   （128 MB，含日志、缓存、本机路径）
runtime/                （89 MB 的 node.exe）
FileScope.exe           （34 MB，放 Releases）
build/app.zip
build/node.zip
build/stage/
build/chrome-test*/
```

### `.gitignore` 怎么上传

`.gitignore` 是隐藏文件，网页上传可能看不到。

在仓库页面：

`Add file` → `Create new file`  
文件名填 `.gitignore`，把仓库里 `.gitignore` 的内容复制进去，提交即可。

## 四、创建 Release，上传 exe

源码上传完后：

1. 仓库右侧点 `Releases` → `Create a new release`。
2. Tag：`v1.5.3`。
3. Title：`FileScope 1.5.3`。
4. 上传附件：
   - `FileScope.exe`（最新版主程序）
   - `更新到最新版.cmd`（旧版本用户直接更新）
5. 说明里写：
   - Windows 10/11 64 位
   - 需要 WebView2 Runtime
   - 程序未签名，SmartScreen 可能提示
   - 重要文件先备份
6. 点 `Publish release`。

用户最终下载的是 **Releases 里的 FileScope.exe**，不是源码。

## 五、截图里的个人路径

当前 `docs/` 里的截图包含本机示例路径，例如：

- `C:\Users\lld`
- `D:\应用\FileScope`
- `lld的U盘`

如果你不介意，可以直接上传；如果介意：

- 先把仓库设为 `Private`；
- 或者用画图/截图工具把路径打码；
- 或者暂时不上传 `docs/`，以后补截图。

## 六、仓库介绍和标签

在仓库首页右侧 About 里填写：

Description：

```text
Windows 文件大小实时监控 + 2D/3D 星图 + U 盘风险检查
```

Topics 可以填：

```text
windows
disk-usage
disk-analyzer
treemap
threejs
webview2
nodejs
file-monitor
```

## 七、如果你以后想用 GitHub Desktop

如果你不想每次网页拖文件，可以：

1. 安装 GitHub Desktop：https://desktop.github.com/
2. 登录 GitHub 账号。
3. `File` → `Add local repository` 选择 `D:\应用\FileScope`  
   如果提示不是 Git 仓库，就先在 GitHub Desktop 里创建新仓库，再把源码复制进去。
4. 提交并点 `Push origin`。

> 这一步需要让 GitHub Desktop 识别仓库；如果你不熟悉，继续用网页上传最简单。

## 八、重要提醒

- 这个项目是 **AI 辅助开发** 的，不是专业团队产品；上传前请保留 `AI_DISCLOSURE.md`。
- 不要把 `Data/logs`、`Data/state` 上传，里面可能有你的本机文件路径和历史记录。
- 不要把 `FileScope.exe` 直接塞进源码；用 Releases 更合适。
- 建议先建 **Private** 仓库，确认没有个人信息后再改 Public。
- 默认许可证是 MIT；如果你不想让别人自由使用/修改，删除 `LICENSE` 并把仓库设为 Private。

---

如果上传过程中卡住，把 GitHub 页面截图发给我，我可以按你的页面一步一步告诉你点哪里。
