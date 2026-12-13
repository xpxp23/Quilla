# Quilla 桌面重构与验收

本次以 [quilla-ux-round2 的 f4a3e0e](https://github.com/xpxp23/Quilla/commit/f4a3e0e7874e5c6777676874fd660791bc7325d8) 为基线。核对时，公开仓库默认分支 main 位于 [5adf405](https://github.com/xpxp23/Quilla/commit/5adf4051f9401ac0b87d03fb374ee1743b7519f7)。工作分支包含 main，另有 5 个提交。旧工作区从 547e566 快进了 36 个提交。

本地验收时使用的 0.15.0 预览包保留在 dist-desktop 下。正式版使用独立的 0.16.0 版本号，从 [GitHub Releases](https://github.com/xpxp23/Quilla/releases/tag/v0.16.0) 下载。Windows 和银河麒麟桌面 V10 SP1 程序均为 x86_64 架构。

## 从写作开始

无最近会话时，启动页可以直接输入，也可以选择每日笔记、会议纪要或项目计划。已有会话时保留原来的自动恢复行为。通过左上角主菜单的“从模板新建…”随时返回模板页，已有文档仍保留在原标签里。模板被插入后属于未保存内容。启动页上的说明不会进入文档、导出或恢复草稿。

- Ctrl+N 新建空白文档，Ctrl+O 打开文件，Ctrl+P 快速切换最近文件与工作区文档。
- 侧栏搜索可以在当前文档和工作区间切换。当前文档包含未保存的文本。工作区检索使用磁盘索引，可用空格组合多个关键词，或加入 #项目 等标签。
- 搜索框中按向下键选择结果，回车跳到命中行。先显示 40 条，可以继续展开，最多返回 500 处匹配。
- 未选择固定主题时跟随系统外观。已有用户手动选定的主题保留。
- 多个窗口的任务栏标题会显示文件名和未保存标记。导出时使用点击命令那一刻的文档快照。

## 设计与边界

| 模块 | 改动与原因 |
| --- | --- |
| src/components/start-page.ts | 欢迎页与 CodeMirror 文本分离。切换文档只移动最近文件的选中标记，复用已有行。 |
| src/components/disk-sync.ts 与 tabs-manager.ts | 每次读取绑定标签、路径和已存基线。旧请求晚到时丢弃，保存过程中收到变更则等保存结束后重读。已编辑的内容保留并提示冲突。 |
| src-tauri/src/safe_io.rs | Windows 在同一规范化父目录中创建临时文件并完成替换。新增超过常见路径长度限制的中文路径测试，覆盖新建、替换和拒绝覆盖。 |
| src-tauri/src/watcher.rs | 以窗口和目录区分监听事件。180 毫秒内合并连续变化，最长等待 900 毫秒。写盘后仍接收同路径上的外部更新。目录变化也会核对已打开的子文档。 |
| src-tauri/src/search/ | 每个工作区独立维护快照，索引中的路径与未改动文档共享。先取最短的候选集合，再验证正文。英文连续三字符和中文单字、双字用于筛选，更短英文查询退回扫描。 |
| src/components/workspace-search.ts | 用当前编辑器快照分段扫描。输入法组合期间暂停，过期请求不更新列表。侧栏隐藏时延后刷新，结果按需增加。 |
| src/components/publish-document.ts | HTML、Word、海报、公众号复制和 PDF 共用一套渲染入口，导出操作触发后才加载。 |
| scripts/build-kylin-focal-container.sh | 打包前用 JavaScriptCore 检查生产模块，并运行 Rust 测试。构建后核对动态依赖与未解析符号。 |

工作区树目前最多显示 3,500 项，树和初始索引最多向下遍历 8 层。文件树与索引跳过隐藏目录和附件目录，索引另外遵循 Git 忽略规则。实际内容很大的资料库仍可能占用明显内存。磁盘冲突检查无法锁定外部编辑器最后一次检查与替换之间的写入。重要资料仍应保留备份。

## 复验方式

在 Windows 上安装 Node、pnpm、Rust MSVC 构建工具和 WebView2。浏览器回归需要安装 Python Playwright 和对应浏览器。测试会在本机回环地址启动自己的 Vite 服务，结束时关闭。测试中的桌面文件选择和写盘由受控样例代替。

```powershell
pnpm install --frozen-lockfile
pnpm test
pnpm build
python -m pip install playwright==1.66.0
python -m playwright install chromium webkit
pnpm test:browser
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
cargo build --locked --manifest-path src-tauri/Cargo.toml --release --features custom-protocol --bin quilla
python tests/large-document-browser.py --samples 7
```

在 Linux 的项目根目录中执行下列命令。较新 glibc 的宿主需要 Docker。V10 SP1 构建入口会在适用时选择 Ubuntu 20.04 容器。容器内的 JavaScriptCore 会解析所有生产模块，遇到不支持的语法即停止构建。

```bash
bash tests/kylin-packaging.sh
pnpm build:kylin
cat dist-kylin/ABI-VERIFICATION-REPORT.txt
```

本轮在 Windows 上交叉链接 Linux 程序，使用 Ubuntu 20.04 的 x86_64 系统库，再在独立的 QEMU 虚拟机中运行项目打包脚本和原生测试。虚拟机使用 Linux 5.4、glibc 2.31、GTK 3、WebKitGTK 4.0、libsoup 2.4、中文字体与 Xvfb。已对照解包后的 DEB 和便携版主程序，检查桌面入口，并从 DEB 解包目录运行程序。用键盘在中文文件中输入、保存，随后由另一个进程追加文字，核对窗口自动更新。没有在宿主系统安装 DEB。

## 真机验收范围

Windows 已检查桌面程序启动、恢复会话、主菜单、模板页、原生窗口标题、标签切换与退出。自动化测试覆盖长中文路径、CRLF、保存时切换标签、文件冲突、分屏、图像隔离、搜索、导出快照与输入法组合事件。

麒麟仍需在目标 V10 SP1 机器上确认实际 CPU、glibc、WebKitGTK 版本，以及 UKUI 任务栏分组、搜狗或 Fcitx 中文候选、缩放、显卡和打印机。出现白屏时可试用桌面菜单中的兼容渲染模式，或运行 quilla --safe-render。ARM64、龙芯及 glibc 2.28 的机器不适用本次 x86_64 安装包。
