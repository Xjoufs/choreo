# GitHub 协作与发布说明

> 仓库地址：<https://github.com/Xjoufs/choreo>
>
> 本文档面向非 CLI 用户，所有操作均可用图形界面完成。
>
> **⚠️ 不要将任何密码、Token 或私人账号信息写入本仓库。**

---

## 目录

1. [所需账号](#1-所需账号)
2. [GitHub Desktop 操作流程](#2-github-desktop-操作流程)
3. [分支与 Pull Request 工作流](#3-分支与-pull-request-工作流)
4. [Expo Go 本地测试](#4-expo-go-本地测试)
5. [EAS Build 打包测试版](#5-eas-build-打包测试版)
6. [Web 预览方案](#6-web-预览方案)
7. [发布方式对比](#7-发布方式对比)
8. [现在做什么 / 以后做什么](#8-现在做什么--以后做什么)

---

## 1. 所需账号

| 平台 | 用途 | 需要注册 | 费用 |
|------|------|----------|------|
| **GitHub** | 代码托管、版本管理、协作 | 是 | 免费 |
| **Expo** | 云端构建、测试分发 | 是 | 免费版可用 |
| **Apple Developer** | 发布到 App Store（iOS） | 上架时才需 | ¥688/年 |
| **Google Play Console** | 发布到 Google Play（Android） | 上架时才需 | $25/次 |

> 目前只需要 **GitHub** 和 **Expo** 账号。Apple Developer 和 Google Play 账号留到正式发布时再注册。

---

## 2. GitHub Desktop 操作流程

### 2.1 安装与克隆

1. 下载安装 [GitHub Desktop](https://desktop.github.com/)。
2. 打开后点击 **Sign in to GitHub.com**，用你的 GitHub 账号登录。
3. 登录后点击 **Clone a Repository from the Internet**。
4. 在 URL 标签页输入：`https://github.com/Xjoufs/choreo`
5. 选择本地保存位置，点击 **Clone**。

### 2.2 拉取最新代码（Pull）

每次开始工作前：

1. 打开 GitHub Desktop，确认当前分支是你要工作的分支（通常是 `main`）。
2. 点击顶部工具栏的 **Fetch origin**（如果有新提交，按钮会变为 **Pull origin**）。
3. 点击 **Pull origin**，将远程最新代码拉取到本地。

### 2.3 提交修改（Commit）

1. 在本地用编辑器修改代码后，GitHub Desktop 左侧会列出所有变更文件。
2. 勾选你想要提交的文件（通常全选）。
3. 在底部 **Summary** 框内写一句修改说明（中文即可，如"修复舞蹈列表滚动问题"）。
4. 可选在 **Description** 框内写更详细的说明。
5. 点击 **Commit to main**（如当前在功能分支，按钮显示为 Commit to 对应分支名）。

### 2.4 推送远程（Push）

1. 提交后，点击顶部工具栏的 **Push origin**。
2. 等待推送完成。推送成功后你的修改就同步到了 GitHub 远程仓库。

### 2.5 日常循环

```
拉取 → 修改 → 提交 → 推送
(Pull)  (Edit)  (Commit)  (Push)
```

每次开始前先拉取，避免冲突。若有冲突，GitHub Desktop 会提示你手动解决。

---

## 3. 分支与 Pull Request 工作流

### 3.1 为什么用分支

- `main` 分支保持稳定可运行。
- 每个新功能或修复都在独立分支上开发，互不干扰。
- 通过 **Pull Request (PR)** 审查后再合并到 `main`。

### 3.2 创建分支

在 GitHub Desktop 中：

1. 点击顶部 **Current Branch** → **New Branch**。
2. 输入分支名，建议格式：`feature/功能名` 或 `fix/问题名`（例如 `feature/dance-editor`）。
3. 点击 **Create Branch**。
4. 点击 **Publish branch** 将新分支推送到远程。

### 3.3 在分支上开发

1. 确保 GitHub Desktop 当前分支是你创建的分支。
2. 按 [2.2-2.4](#2-github-desktop-操作流程) 流程拉取 → 修改 → 提交 → 推送。
3. 所有提交都在该分支上累积。

### 3.4 创建 Pull Request

1. 推送完分支后，GitHub Desktop 会弹出提示，点击 **Create Pull Request**。
2. 浏览器自动打开 GitHub 的 PR 页面。
3. 确认：
   - **base**: `main`（目标分支）
   - **compare**: 你的功能分支
   - 填写标题和说明
4. 点击 **Create Pull Request**。
5. 可将 PR 链接发给协作者审查。

### 3.5 审查与合并

1. 协作者可在 GitHub PR 页面查看代码差异并评论。
2. 各方确认无误后，点击 **Merge pull request** → **Confirm merge**。
3. 合并后可以在 GitHub Desktop 切回 `main`，拉取最新代码。

### 3.6 给协作者的权限

1. 在 GitHub 网页打开仓库：https://github.com/Xjoufs/choreo
2. 点击 **Settings** → **Collaborators** → **Add people**。
3. 输入对方的 GitHub 用户名或邮箱，发送邀请。
4. 对方接受邀请后即可 clone、创建分支、提交 PR。

---

## 4. Expo Go 本地测试

### 4.1 安装 Expo Go

- **iOS**：在 App Store 搜索 "Expo Go" 安装。
- **Android**：在 Google Play 搜索 "Expo Go" 安装。

### 4.2 启动本地开发

在项目根目录打开终端（PowerShell）：

```powershell
npm.cmd run start
```

或用 VS Code 内置终端，在项目文件夹中运行上述命令。

启动后终端显示二维码。

### 4.3 在手机上测试

1. 手机和电脑连接到同一 Wi-Fi 网络。
2. 手机打开 **Expo Go** App。
3. **iOS**：用系统相机扫终端二维码；**Android**：用 Expo Go 的 Scan QR Code 功能扫描。
4. 等待打包完成，App 就会在手机上运行。
5. 每次修改代码后保存，Expo Go 会自动热重载（无需重新扫码）。

### 4.4 局限

- Expo Go 无法使用原生模块（如部分蓝牙、后台定位等）。
- 性能接近真机，适合功能验证。
- 无需苹果开发者账号即可在 iPhone 上测试。

---

## 5. EAS Build 打包测试版

### 5.1 安装 EAS CLI

```powershell
npm.cmd install -g eas-cli
```

### 5.2 登录 Expo

```powershell
npx.cmd eas login
```

按提示输入 Expo 账号和密码。登录后：

```powershell
npx.cmd eas whoami
```

确认显示你的用户名。

### 5.3 配置构建

首次运行以下命令生成 `eas.json` 构建配置文件：

```powershell
npx.cmd eas build:configure
```

按照提示选择平台（Android / iOS / All）。

### 5.4 构建测试版

**Android 测试包（APK）：**

```powershell
npx.cmd eas build --platform android --profile preview
```

构建完成后会生成下载链接，可发送给测试人员安装。

**iOS 测试包（IPA — 需要 Apple Developer 账号）：**

```powershell
npx.cmd eas build --platform ios --profile preview
```

构建完成后会生成 TestFlight 内测链接。

### 5.5 分发测试版

- **Android**：构建成功后，EAS 会提供 `.apk` 或 `.aab` 下载链接。发链接给测试者即可，测试者需要在安装时允许"未知来源应用"。
- **iOS**（需 Apple Developer 账号）：EAS 自动上传到 TestFlight，测试者通过 **TestFlight** App 安装。

---

## 6. Web 预览方案

本项目包含 `react-native-web`，支持直接发布为 Web 站点。

### 6.1 本地 Web 预览

```powershell
npm.cmd run web
```

浏览器自动打开 `http://localhost:8081`，可在电脑上直接操作查看效果。

### 6.2 发布到线上

**方案一：Expo 自带托管（最简单）**

```powershell
npx.cmd expo export --platform web
npx.cmd eas deploy
```

Expo 会自动分配一个公开 URL（如 `choreo-xxx.expo.app`），可直接分享给任何人。

**方案二：GitHub Pages（免费）**

1. 在 `choreo` 仓库 Settings → Pages → Source 选择 GitHub Actions。
2. 在项目根目录添加 `.github/workflows/web.yml` 部署工作流（需要后续配置）。
3. 每次推送到 `main` 自动构建并部署到 `https://Xjoufs.github.io/choreo`。

**方案三：Vercel / Netlify（专业免费）**

- 注册 Vercel 或 Netlify，导入 GitHub 仓库。
- 设定构建命令：`npx expo export --platform web`，输出目录：`dist`。
- 每次推送自动部署，自动分配域名。

> 目前建议用 **方案一 Expo 托管** 或 **方案三 Vercel**，无需配置 Apple/Google 开发者账号即可让所有人访问 Web 版。

---

## 7. 发布方式对比

| 方式 | 谁可以用 | 安装方式 | 适用阶段 | 需要账号 |
|------|----------|----------|----------|----------|
| **Expo Go** | 开发者 + 协作者 | 扫码运行 | 日常开发、功能验证 | Expo（免费） |
| **EAS 测试包（Android）** | 外部测试者 | 下载 APK 安装 | 功能稳定后内测 | Expo（免费） |
| **EAS 测试包（iOS）** | 外部测试者 | TestFlight | 功能稳定后内测 | Expo + Apple Developer |
| **Web 预览** | 任何人 | 浏览器打开链接 | 快速分享、原型展示 | Expo（免费）或 Vercel |
| **App Store** | 所有 iOS 用户 | App Store 下载 | 正式发布 | Apple Developer |
| **Google Play** | 所有 Android 用户 | Google Play 下载 | 正式发布 | Google Play Console |

### 日常推荐顺序

```
开发阶段 → Expo Go 扫码测试
          ↓
功能验证完成 → EAS 打包发给朋友内测
          ↓
确定要上架 → 注册 Apple Developer / Google Play
          ↓
           → App Store / Google Play 正式发布
```

除了正式发布前，任何时候想快速分享效果都可以直接发 **Web 预览链接**。

---

## 8. 现在做什么 / 以后做什么

### 现在（当前阶段）

1. ✅ **注册 GitHub 账号** — 已完成。
2. ✅ **clone 仓库到本地** — 已完成。
3. 🔲 **安装 GitHub Desktop** — 如未安装请下载安装并用 GitHub 登录。
4. 🔲 **安装 Expo Go 到手机** — 日常测试用。
5. 🔲 **在本地跑 `npm.cmd run web` 验证项目能启动**。
6. 🔲 **继续开发**：每次用 GitHub Desktop 拉取 → 修改 → 提交 → 推送。
7. 🔲 **分享仓库链接给协作者**：https://github.com/Xjoufs/choreo
8. 🔲 **添加协作者**：GitHub 仓库 Settings → Collaborators → Add people。

### 功能验证完成后

1. 🔲 **用 EAS 打包**给朋友内测（Android 免费，iOS 需开发者账号）。
2. 🔲 **用 Expo 托管或 Vercel 发布 Web 版**，让任何人都能访问。

### 正式发布时

1. 🔲 **注册 Apple Developer**（¥688/年）— 发布到 App Store。
2. 🔲 **注册 Google Play Console**（$25/次）— 发布到 Google Play。
3. 🔲 **配置 App 图标、截图、描述等**。
4. 🔲 **通过 EAS Submit 提交到商店审核**。

> 不到正式发布那一步，**不需要**花任何钱买开发者账号。

---

## 附录：常见问题

**Q：提交代码后 GitHub 网页上看不到？**
A：检查是否执行了 **Push**（推送）。Commit 只是保存在本地，Push 才会同步到远程。

**Q：多人同时修改了同一个文件怎么办？**
A：GitHub Desktop 会提示"冲突"。解决方式：在编辑器中看到类似 `<<<<<<<` 的标记，把不需要的部分删掉，保留正确的代码，然后重新 Commit。

**Q：不想让别人看到 Web 预览怎么办？**
A：Expo 托管默认是公开链接。如果只需要私密分享，可以在本地用 `npm.cmd run web` 只在局域网内测试；或后续配置 EAS Update 的私有通道。

**Q：eject / prebuild 是什么？需要做吗？**
A：当前项目用 Expo 托管工作流，**不需要** eject。需要原生模块时用 `npx expo prebuild`（但会生成原生代码目录），建议在确实需要时才执行。

---

> 本文档由 T-026 任务生成。如有更新需求请同步修改。
