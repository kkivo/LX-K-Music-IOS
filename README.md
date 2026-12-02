<h1 align="center">LX-K Music 移动版</h1>

<p align="center">
  <img src="doc/images/app-icon.png" width="160" alt="LX-K Music 图标">
</p>

<p align="center">
  <a href="https://github.com/kkivo/LX-K-Music-IOS/releases"><img src="https://img.shields.io/github/release/kkivo/LX-K-Music-IOS" alt="Release version"></a>
  <a href="https://github.com/kkivo/LX-K-Music-IOS/actions/workflows/ios-ipa.yml"><img src="https://github.com/kkivo/LX-K-Music-IOS/workflows/Build%20iOS%20IPA/badge.svg" alt="Build status"></a>
</p>

<p align="center">一个基于 React Native 开发的音乐软件（LX-K Music）</p>

<p align="center">
  <img src="doc/images/screenshot-mylist.jpg" width="240" alt="我的">
  <img src="doc/images/screenshot-songlist.jpg" width="240" alt="歌单详情">
  <img src="doc/images/screenshot-changelog.jpg" width="240" alt="更新日志">
  <br>
  <sub>我的 · 歌单详情 · 更新日志</sub>
</p>

## 说明

所用技术栈：

- React Native
- Redux

本项目是 [lx-music-mobile](https://github.com/lyswhut/lx-music-mobile) 的一个分支（fork），直接基于 [@1970905901/LX-Y-Music-IOS](https://github.com/1970905901/LX-Y-Music-IOS)（LX-Y Music 移动版，ios-adaptation 分支）继续开发；该上游又经由 [@Q-1515/lx-music-mobile](https://github.com/Q-1515/lx-music-mobile/tree/ios-adaptation)（ios-adaptation 分支）与 [@WalnutBai/lx-lxwalnut-music-mobile](https://github.com/WalnutBai/lx-lxwalnut-music-mobile/tree/main-debug)（main-debug 分支）适配而来。本项目**重点支持 iOS 平台**，并发布未签名（unsigned）IPA 供自签安装使用。

软件基础信息：

- **软件名称**：LX-K Music
- **软件 ID（包名 / Bundle ID）**：`com.LX-YMusic.shuhao`
- **版本号**：由 CI 在打包瞬间按 UTC 时间生成，格式为 `YYYYMMDDhhmm`（例如 `202612030100`）

已支持的平台：

- iOS（通过 GitHub Actions 自动构建未签名 IPA）

## 本版主要改动

界面与品牌：

- 应用名称改为 **LX-K Music**（系统桌面、关于页、协议弹窗、文件 App 内目录名同步更新）
- 全新应用图标（翡翠冰晶），重绘 9 个尺寸槽位
- 「关于」页重写：只保留当前版本、作者、上游致谢三项，移除推广与赞赏信息

歌单与下载：

- 歌单详情页导航栏新增「下载全部」与「筛选」入口，支持一键下载整张歌单（含二次确认）
- 全新筛选态：顶部全选/完成、行首单选圈、底部「收藏到歌单 / 下载 N / 删除」，操作期间底部导航与迷你播放器自动让位
- 歌曲列表显示「已下载」标识（位于徽标最前），播放页下载按钮在已下载时变为对勾
- 导入外部歌单链接时自动识别所属音源（网易云 / QQ 音乐 / 酷我 / 酷狗 / 咪咕），无需手动选择

离线与播放稳定性：

- 新增无网络模式：未下载歌曲自动置灰并阻止播放，顶部给出离线提示
- 修复离线时已下载歌曲仍走在线取链、导致无法播放的问题
- 修复部分歌曲卡在「链接获取中 / 缓冲中 / URL 已过期」的问题：对取到的播放地址做可用性校验，失效则丢弃缓存、降级音质并自动换源

其他：

- 设置页新增「更新日志」页，按日期卡片展示每个版本的改动
- 修复 iOS 上所有提示信息（Toast）不显示的问题（浮层窗口未绑定 UIWindowScene）
- 统一下载音质来源为「下载设置」，并在加入下载、批量下载时提示当前音质

## 致谢（上游项目）

本项目的构建离不开以下上游项目的支持与启发，特此感谢：

- [lx-music-mobile](https://github.com/lyswhut/lx-music-mobile)：上游原始项目
- [@Q-1515/lx-music-mobile](https://github.com/Q-1515/lx-music-mobile/tree/ios-adaptation)（ios-adaptation 分支）
- [@WalnutBai/lx-lxwalnut-music-mobile](https://github.com/WalnutBai/lx-lxwalnut-music-mobile/tree/main-debug)（main-debug 分支）
- [@1970905901/LX-Y-Music-IOS](https://github.com/1970905901/LX-Y-Music-IOS)：本项目直接来源（LX-Y Music 移动版）

## 下载与构建

- 未签名 IPA 由 GitHub Actions 自动构建，产物文件名格式为：

  ```
  LX-K Music-v<YYYYMMDDhhmm>-ios-unsigned.ipa
  ```

- 最新构建可在仓库的 **Releases**（推送到 `master` / `ios-adaptation` 时滚动更新 `latest` 预发布）或打 `v*` 标签时发布的正式 Release 中获取。
- 使用说明与常见问题请参阅上游项目的移动版文档。

> 注意：本项目**已移除软件内的「检查更新」功能**，不会在应用内提示版本更新。

本项目的原始发布地址只有 **GitHub**，其他渠道均为第三方转载发布，与本项目无关！

## 更新日志

软件内「设置 → 更新日志」按日期展示各版本改动。源码侧对应 `src/config/changelog.ts`，**每次改动都需要在该文件头部追加条目**；发布新版本时把 `doc/changelog/*.txt` 的要点人工归并进去，只保留最近 10 个版本。

## 目录结构

```
LX-K-Music-IOS/
├── .github/
│   ├── ISSUE_TEMPLATE/          # bug / feature 提交模板
│   └── workflows/               # CI：ios-ipa.yml（自动构建）、build-test、publish-version-info
├── config/
├── doc/
│   ├── changelog/               # 各版本更新日志原料
│   └── images/                  # README 图标与截图
├── ios/                         # iOS 原生工程
│   ├── LxMusicMobile/           # 主工程源码（含 AppDelegate.mm 及全部原生模块）
│   │   └── Images.xcassets/AppIcon.appiconset/
│   ├── LxMusicMobile.xcodeproj/
│   ├── LxMusicMobileTests/
│   └── Vendor/LXLibFLAC/        # FLAC 解码静态库（include/src）
├── patches/ios/
├── publish/
│   └── utils/
├── scripts/                     # 契约脚本（npm run sim / lint:i18n）
├── src/                         # RN 主源码（TS/TSX/JS）
│   ├── components/              # 通用组件（CheckBox、ChoosePath、PlayerBar 等）
│   ├── config/                  # 常量 / 默认设置 / changelog.ts
│   ├── core/                    # 核心逻辑
│   │   ├── baiduPan/ oneDrive/ webdavMusic/   # 网盘类
│   │   ├── music/ player/ search/ sync/        # 音乐 / 播放 / 搜索 / 同步
│   │   └── init/                # 初始化（deeplink / player / userApi / network）
│   ├── event/
│   ├── lang/
│   ├── navigation/              # 导航（react-native-navigation）
│   ├── plugins/
│   │   ├── player/              # 播放引擎 + 音效（drivers / adapters）
│   │   └── sync/client/         # 同步客户端
│   ├── resources/               # 字体 / 图片 / 媒体
│   ├── screens/
│   │   ├── Home/                # 首页
│   │   │   ├── Horizontal/ Vertical/
│   │   │   └── Views/           # 各功能页
│   │   │       ├── BaiduPan/ WebDAV/ OneDrive/    # 网盘
│   │   │       ├── Leaderboard/                   # 排行榜
│   │   │       ├── Search/ SongList/ Mylist/ ...
│   │   │       └── Setting/settings/              # 设置（含 Changelog / About）
│   │   ├── PlayDetail/          # 播放详情（Vertical / Horizontal）
│   │   └── AlbumDetail/ ArtistDetail/ SonglistDetail/ Comment/ DownloadManager/ SimilarSongs/
│   ├── store/                   # 状态管理（player / setting / list / user / theme / download / network）
│   ├── theme/themes/
│   ├── types/
│   └── utils/
│       ├── musicSdk/            # 各平台 SDK（bd / kg / kw / mg / tx / wy / yt / bilibili / qishui / git）
│       ├── nativeModules/       # 原生桥接封装（cache.ts / utils.ts / ...）
│       └── data/ hooks/ simplify-chinese-main/
├── app.json  babel.config.js  metro.config.js  tsconfig.json
├── index.js  shim.js  test.js
├── package.json  package-lock.json  .nvmrc  .ncurc.js  .eslintrc.cjs
├── Gemfile                     # Ruby / CocoaPods 依赖
├── dependencies-patch.js       # 依赖补丁（含原生 RNN / SwiftAudio 修复）
├── CHANGELOG.md  FAQ.md  README.md  LICENSE
```

## 数据同步服务

从 v1.0.0 起，上游发布了一个独立的[数据同步服务](https://github.com/lyswhut/lx-music-sync-server#readme)。如果你有服务器，可以将其部署到服务器上作为私人多端同步服务使用。

## 贡献代码

本项目欢迎 PR，但为了 PR 能顺利合并，需要注意以下几点：

- 对于添加新功能的 PR，建议在提交 PR 前先创建 Issue 进行说明，以确认该功能是否确实需要；
- 对于修复 bug 的 PR，请提供修复前后的说明及重现方式；
- 对于其他类型的 PR，则适当附上说明。

## 项目协议

本项目基于 [Apache License 2.0](https://github.com/kkivo/LX-K-Music-IOS/blob/master/LICENSE) 许可证发行，以下协议是对于 Apache License 2.0 的补充，如有冲突，以以下协议为准。

---

*词语约定：本协议中的“本项目”指 LX-K Music 移动版项目；“使用者”指签署本协议的使用者；“官方音乐平台”指对本项目内置的包括酷我、酷狗、咪咕等音乐源的官方平台统称；“版权数据”指包括但不限于图像、音频、名字等在内的他人拥有所属版权的数据。*

### 一、数据来源

1.1 本项目的各官方平台在线数据来源原理是从其公开服务器中拉取数据（与未登录状态在官方平台 APP 获取的数据相同），经过对数据简单地筛选与合并后进行展示，因此本项目不对数据的合法性、准确性负责。

1.2 本项目本身没有获取某个音频数据的能力，本项目使用的在线音频数据来源来自软件设置内“自定义源”设置所选择的“源”返回的在线链接。例如播放某首歌，本项目所做的只是将希望播放的歌曲名、艺术家等信息传递给“源”，若“源”返回了一个链接，则本项目将认为这就是该歌曲的音频数据而进行使用，至于这是不是正确的音频数据本项目无法校验其准确性，所以使用本项目的过程中可能会出现希望播放的音频与实际播放的音频不对应或者无法播放的问题。

1.3 本项目的非官方平台数据（例如“我的列表”内列表）来自使用者本地系统或者使用者连接的同步服务，本项目不对这些数据的合法性、准确性负责。

### 二、版权数据

2.1 使用本项目的过程中可能会产生版权数据。对于这些版权数据，本项目不拥有它们的所有权。为了避免侵权，使用者务必在 **24 小时内** 清除使用本项目的过程中所产生的版权数据。

### 三、音乐平台别名

3.1 本项目内的官方音乐平台别名为本项目内对官方音乐平台的一个称呼，不包含恶意。如果官方音乐平台觉得不妥，可联系本项目更改或移除。

### 四、资源使用

4.1 本项目内使用的部分包括但不限于字体、图片等资源来源于互联网。如果出现侵权可联系本项目移除。

### 五、免责声明

5.1 由于使用本项目产生的包括由于本协议或由于使用或无法使用本项目而引起的任何性质的任何直接、间接、特殊、偶然或结果性损害（包括但不限于因商誉损失、停工、计算机故障或故障引起的损害赔偿，或任何及所有其他商业损害或损失）由使用者负责。

### 六、使用限制

6.1 本项目完全免费，且开源发布于 GitHub 面向全世界人用作对技术的学习交流。本项目不对项目内的技术可能存在违反当地法律法规的行为作保证。

6.2 **禁止在违反当地法律法规的情况下使用本项目。** 对于使用者在明知或不知当地法律法规不允许的情况下使用本项目所造成的任何违法违规行为由使用者承担，本项目不承担由此造成的任何直接、间接、特殊、偶然或结果性责任。

### 七、版权保护

7.1 音乐平台不易，请尊重版权，支持正版。

### 八、非商业性质

8.1 本项目仅用于对技术可行性的探索及研究，不接受任何商业（包括但不限于广告等）合作及捐赠。

### 九、接受协议

9.1 若你使用了本项目，即代表你接受本协议。

---

**作者**：素菜 · **项目地址**：https://github.com/kkivo/LX-K-Music-IOS
