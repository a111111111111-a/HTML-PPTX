# HTML 演示编辑器 · WPS 风格（Python）

一个用 **Python 标准库** 写的本地 HTML PPT 编辑器：在浏览器里用类似 WPS 演示的界面，直接打开、编辑、保存、放映当前目录里的 HTML 幻灯片工程。

不依赖任何第三方包，不上传文件，只监听 `127.0.0.1` 本机回环地址。

> **Windows 免安装版**：到 [Releases](https://github.com/a111111111111-a/HTML-PPTX/releases) 下载 `HTML-PPTX.exe` 双击即可使用，不需要安装 Python。


---

## 目录

- [快速开始](#快速开始)
- [它认识哪些 HTML 演示](#它认识哪些-html-演示)
- [功能一览](#功能一览)
- [第三方样式 / 动效库兼容（特效选项卡）](#第三方样式--动效库兼容特效选项卡)
- [快捷键](#快捷键)
- [编辑与放映为什么可以兼得](#编辑与放映为什么可以兼得)
- [数据安全与备份](#数据安全与备份)
- [服务端管理台与账号（0.1.1 起）](#服务端管理台与账号011-起)
- [自动更新（Windows exe）](#自动更新windows-exe)
- [项目结构](#项目结构)
- [测试](#测试)
- [已知限制](#已知限制)

---

## 快速开始

**环境要求**：Python 3.10+（Windows / macOS / Linux 均可），浏览器推荐 Edge / Chrome 120+。

> **0.1.1 起：编辑网页需要登录，且不再有任何目录选择 / 账号管理入口。** 账号与演示目录都在**本机服务端管理台** `http://127.0.0.1:<端口>/admin` 里管理（首次没有账号时启动会自动打开该页面）；编辑器里只保留「服务端设置的当前演示目录」和「重新扫描」。详见 [服务端管理台与账号](#服务端管理台与账号)。

### 启动时输入路径

```powershell
python html_ppt_editor.py
```

不传目录时，启动后会先在终端提示输入要编辑的路径：

```
──────────────────────────────────────────────────────────────
  HTML 演示编辑器 · 启动
──────────────────────────────────────────────────────────────
  当前目录：C:\Users\Lenovo\Documents\deepseek-harness\default-workspace
  请输入要编辑的 HTML 演示所在目录（直接回车使用当前目录）
  可以输入文件夹路径，也可以输入某个 .html 文件的路径；输入 q 退出。

  路径 > C:\Users\Lenovo\Desktop\1
```

- **直接回车** = 扫描当前目录；可输入 / 粘贴任意目录路径（前后带引号也行，`~`、`%USERPROFILE%` 等会展开）；
- 也可以直接输入某个 **`.html` 文件**（如 `…\deck-3k\index.html`）：会扫描它所在目录，并**在网页里直接打开这份演示**；
- 输入错误会重新提示，输入 `q` 退出；
- **网页端不再提供目录选择**（路径输入框、浏览文件夹、选择其他目录、账号管理都已从编辑网页删掉）；编辑器只显示服务端设置的当前演示目录，打开该目录下的文稿。
- 要添加 / 切换演示目录：在运行本机的**服务端管理台** `http://127.0.0.1:<端口>/admin` 中操作（见 [服务端管理台与账号](#服务端管理台与账号)）。普通用户不能切目录，`/api/root`、`/api/listdirs`、`/api/admin/*` 对普通账号返回 403；
- 启动时输入的路径是**初始演示目录**（会加入管理台的目录列表并被设为当前）；之后管理台可以添加更多目录并切换当前目录。
- 也可以跳过提示，直接在命令行给参数：

```powershell
python html_ppt_editor.py "C:\Users\Lenovo\Desktop\1"
python html_ppt_editor.py "C:\Users\Lenovo\Desktop\1\deck-3k\index.html"   # 直接打开这份演示
python html_ppt_editor.py --ask                                          # 给了参数也强制提示
python html_ppt_editor.py "C:\Users\Lenovo\Desktop\1" --port 8765 --no-browser
```

启动后终端会打印地址（默认优先 `8765`，被占用会自动换一个空闲端口）、发现的演示摘要，并自动打开浏览器。

Windows 也可以直接 **双击 `启动HTML演示编辑器.bat`**（会进入上面的路径提示）；把任意文件夹或 `.html` 文件拖到 bat 上，则用该路径直接启动、跳过提示。

> 扫描目录只会被**只读扫描**；只有点击「保存」时才会写回你正在编辑的那一份文稿。

---

## 它认识哪些 HTML 演示

参考目录里就同时存在三种形态，本编辑器全部支持：

| 形态 | 识别方式 | 参考目录里的例子 | 保存时做什么 |
|---|---|---|---|
| **多文件工程** `multi` | 目录含 `index.html`（里面有 `window.DECK_MANIFEST`）+ `slides/*.html` | `deck-3k/`（2880×1620，15 页）；`design-demos/dir-1..3`（1920×1080） | 写回 `slides/*.html`，并更新 `index.html` 里的 `DECK_MANIFEST`（顺序 / 标签 / 新文件 / 删页） |
| **单文件离线版** `single` | 单个 HTML 内有 `window.EMBEDDED_SLIDES`、`window.SHARED_CSS`、`window.DECK_MANIFEST` | `初二十五班…_3K离线版.html`（2880×1620）、`…_4K离线版.html`（3840×2160） | 重建 `EMBEDDED_SLIDES` / `DECK_MANIFEST` 并写回同一个 HTML |
| **单页 HTML** `page` | 其余 `.html` | — | 直接写回，按 1 页处理（不支持增删页） |

解析细节：

- 自动从 `index.html` / 外壳里读取画布尺寸：`window.DECK_WIDTH` / `DECK_HEIGHT` 或 `var W = 2880, H = 1620;`；
- `DECK_MANIFEST` 同时兼容两种写法：标准 JSON，以及 `design-demos/dir-*` 中的宽松 JS 字面量（未加引号的 key、单引号、尾逗号、注释）；
- 扫描时自动跳过 `.git`、`node_modules`、`__pycache__`、`.ppt-editor-backups` 和隐藏目录；编辑器自身的页面用 `<meta name="generator" content="html-ppt-editor-shell">` 标记后不会被误当成演示；
- 当扫描目录本身就是一份多文件工程时（例如把 `deck-3k` 当根目录），该文稿的 ID 为 `.`，同样可编辑。

---

## 功能一览

### 主页（选择文稿）

- 自动扫描服务端设置的当前演示目录（含子目录）的 HTML 演示，卡片显示**第一页真实缩略预览**、类型、页数、画布尺寸、文件大小、修改时间；
- 主页只**只读显示当前演示目录**（由服务端管理台设置）和「重新扫描」按钮；**没有路径输入框 / 浏览文件夹 / 选择其他目录 / 账号管理**；
- 只有 1 份文稿时会自动打开；URL 记住当前 `#deck=…&slide=…`，刷新页面不丢位置；目录被管理台切换后，刷新页面可见新目录的演示。


### 编辑器（WPS 演示风格三栏布局）

- **顶部标题栏**：返回 / 文稿标题 / 保存状态（已保存 · 未保存 · 保存中 · 保存失败）/ 历史备份 / 保存 / 放映；
- **功能区（Ribbon）**：`开始`、`插入`、`特效`、`放映`、`视图` 五个选项卡，分组、分隔线、图标按钮与 WPS 演示的“开始”页签布局类似；
- **左侧**：幻灯片缩略图列表（可拖拽排序、可切换）、`大纲` 页签（按页列出文字，可搜索并点击定位）、底部「新建幻灯片 / 复制当前页」；
- **中间**：真正的幻灯片画布（原生 2880×1620 / 3840×2160 等比缩放，不是截图），带选择框、8 个缩放控制点、上一页 / 下一页悬浮按钮、缩放比例显示；
- **右侧**：`对象属性`（字体 / 字号 / 颜色 / 对齐 / 填充 / 位置大小 / 选择父级 / 删除）与 `幻灯片`（页面标签 / 页面背景 / 文稿信息 / 复制 / 删除）；
- **底部状态栏**：文稿类型、页码、画布尺寸、当前选中信息、缩放滑杆、适应窗口。


### 能编辑什么

- **文字**：单击选中文本块（标题内的 `mark-yellow` 强调 span 仍视为整个标题），**再次单击或双击进入文字编辑**（直接在画布上带光标改字、换行），`Esc` 结束；改动即时生效。
- **字体**：字体（思源宋体 / 思源黑体 / 微软雅黑 / 等线 / 宋体 / 黑体 / 楷体 / 手写体 / Archivo Narrow / Georgia / Arial / Times New Roman）、字号（输入框 + `A+` / `A−`）、**B** / *I* / <u>U</u> / ~~S~~、文字颜色、填充 / 高亮色、左中右 / 两端对齐、行距、字间距。
- **对象**：`上移一层` / `下移一层`（改 z-index）、`选择父级`、`清除格式`（清文字/填充内联样式）、`删除对象`、方向键 1px 微调（Shift 为 10px）。
- **移动**：在画布上直接**拖动**对象，内部用 CSS `translate` 记录偏移，不破坏原有网格 / 弹性布局。
- **缩放**：选中对象后拖动 **8 个控制点**（含四角 / 四边）改变宽高，支持内容盒 / 边框盒换算。
- **位置与大小**：右侧输入 `X / Y / W / H`（画布像素）；「还原位置」「还原尺寸」移除对应内联样式。
- **幻灯片**：新建空白页（自动沿用当前主题背景色、文字色、字体、强调色与共享 CSS 链接，得到类似 WPS 的「新页面」）、复制当前页、删除、上移 / 下移、拖拽缩略图排序；修改页面标签（显示在缩略图与放映进度上）。
- **插入**：文本框、矩形、图片（Base64 内嵌，离线可用）、分隔线；也可「替换图片」。
- **背景**：给当前 `body` 设置 / 移除内联背景色。
- **撤销 / 重做**：文字、样式、移动、缩放、增删改排序幻灯片等全部可撤销（内容历史最多 80 步，结构历史 50 步）。
- **大纲 / 搜索**：左侧「大纲」页签按页提取可读文字（最多约 28 条 / 页），输入关键词过滤，点击结果跳到对应页并选中对应元素。
- **预览当前页**（放映选项卡）：以模态框运行当前页的真实脚本与交互，显示**未保存**的最新内容；`Esc` 关闭。
- **放映**：`F5` 保存后在新标签页用参考演示**原有的外壳**（`index.html` / 离线单文件）全屏放映；`Shift+F5` 从当前页开始。原有倒计时、触控画板、翻牌、视频、翻页等交互完全保留。
- **历史备份**：标题栏的时钟图标可列出旧版本并一键恢复（恢复前还会自动再备份一次当前状态）。


---

## 第三方样式 / 动效库兼容（特效选项卡）

功能区新增了 **`特效`** 选项卡，用来把常见的外部样式 / 动效库接进普通 HTML 幻灯片（不需要 React、不需要构建工具）：


### Vanilla-Tilt.js（3D 倾斜）

- **引入当前页**：把 Vanilla-Tilt 1.8.1（MIT）**内联**进当前页 `<body>` 末尾（约 9 KB 的脚本，离线可用，不依赖 CDN）；
- 选中任意对象 → **应用到选中**：给该元素写上 `data-tilt`、`data-tilt-max="12"`、`data-tilt-speed="400"`、`data-tilt-glare`、`data-tilt-max-glare="0.25"`、`data-tilt-perspective="900"`、`data-tilt-scale="1.02"`；再点一次（按钮变为「移除 3D 倾斜」）移除这些属性；
- 脚本放在 body 末尾，Vanilla-Tilt 会自动 `init(document.querySelectorAll("[data-tilt]"))`；在「预览当前页」或放映时，鼠标移上去即可看到透视倾斜 + 眩光。
- 也兼容你自己写的其他 Vanilla-Tilt 用法（`new VanillaTilt(...)`、`data-tilt-*` 属性都原样保留）。


### Liquid Glass（液态玻璃 / glassmorphism）

- `github.com/bilalgursen/liquid-glass` 原版是一套 **React 19 + Tailwind CSS v4 + shadcn** 的 WebGL 控件（按钮 / 开关 / 滑块是折射 WebGL 镜头）；普通静态 HTML 无法直接加载它那种 `.tsx` 组件；
- 因此编辑器内置了一套 **纯 CSS 兼容层**：给选中对象加上 `data-liquid-glass`，并在当前页 `<head>` 注入一份 `<style data-ppt-effect="liquid-glass">` —— `backdrop-filter: blur(22px) saturate(175%)`、半透明渐变、镜面高光 `::before`、圆角、内阴影与悬停浮起；不需要 React / Tailwind，任意 HTML 都能用；
- 选中对象 → **Liquid Glass 卡片 → 应用到选中**；再点一次（按钮变为「移除玻璃效果」）移除属性（样式表留在页里，不影响别的元素）。
- 这是**视觉兼容层**，不是原版 WebGL 折射组件；如需原版 React 控件需另外搭建 React 19 环境（本编辑器不负责）。


### 自定义样式 / 脚本注入（支持「这种」其他库）

点 **自定义样式 / 脚本 → 打开注入窗口…**，可以把任意第三方库或自己的代码片段加到当前页：

| 输入 | 注入方式 |
|---|---|
| 样式表 URL（可多个） | `<link rel="stylesheet" href="…">` 插入 `<head>` |
| 脚本 URL（可多个） | `<script src="…" defer></script>` 插入 `<body>` 末尾 |
| 自定义 CSS 代码 | `<style data-ppt-custom="css">…</style>` 插入 `<head>`（立即生效） |
| 自定义 JS 代码 | `<script data-ppt-custom="js">…</script>` 插入 `<body>` 末尾（预览 / 放映时运行） |
| HTML 片段 | 原样插入 `<body>` 末尾（放置第三方组件挂载点等） |

例如 AOS / anime.js / GSAP / particles.js / three.js / 各种 CSS 动效库，都可以用「脚本 URL + 自定义 CSS / JS」或直接把库代码贴进文本框的方式接入。

### 兼容性说明（写进保存流程，不靠运行时「打补丁」）

- 编辑器写回 HTML 时会**原样保留**：`<script src="…">`（本地 / CDN）、`type="module"`、`<script type="importmap">`、`<link rel="stylesheet">`、`<style>` 里的 `@property` / `@supports` / `@keyframes`、`data-*` 属性（`data-tilt*`、`data-liquid-glass`、`data-aos` 等）、自定义元素、`<svg>` / `<canvas>` / `<video>`；只移除编辑器自己注入的 `data-ppt-editor-*` 属性和临时样式。
- 编辑视图仍然**暂停脚本与动画**（只显示静态布局，方便改字）；`data-tilt` / `data-liquid-glass` 等运行效果会在「预览当前页」或放映时出现。
- 离线提示：Vanilla-Tilt 是内联进页面的，不需要网络；Liquid Glass 样式是内联 CSS；自定义的 URL 资源需要放映环境能访问（离线时请把库下载到 HTML 同目录，再填相对路径）。
- 特效是直接写进**当前页** HTML 的（保存后保留，放映时不再依赖编辑器）；每次应用 / 移除 / 注入都可以 `Ctrl+Z` 撤销。

---

## 快捷键

| 操作 | 快捷键 |
|---|---|
| 保存 | `Ctrl + S` |
| 撤销 / 重做 | `Ctrl + Z` / `Ctrl + Y`（或 `Ctrl + Shift + Z`） |
| 从第一页放映 | `F5` |
| 从当前页放映 | `Shift + F5` |
| 上一页 / 下一页 | `PageUp` / `PageDown` |
| 选中对象 | 画布上单击 |
| 进入文字编辑 | 再次单击同一元素，或双击；选中状态下按 `Enter` |
| 结束编辑 / 取消选中 | `Esc` |
| 删除选中对象 | `Delete` / `Backspace`（非编辑状态） |
| 微调选中对象位置 | 方向键；`Shift` = 10px |
| 复制当前页 | `Ctrl + D` |
| 加大 / 减小字号 | `Ctrl` + `+` / `Ctrl` + `−` |
| 加粗 / 斜体 / 下划线 | `Ctrl + B` / `Ctrl + I` / `Ctrl + U`（对选中对象整块生效） |
| 缩放画布 | `Ctrl` + 鼠标滚轮（或底部滑杆 / 视图选项卡） |

> 带 `Ctrl` 的快捷键在按钮 / 链接获得焦点时仍然有效；当输入框正在编辑时只保留 `Ctrl + S`。

---

## 编辑与放映为什么可以兼得

HTML PPT 的页内常常有脚本（倒计时、白板画板、翻牌、视频层……）。本编辑器的做法：

1. **编辑时暂停脚本**：把 `<script>` 替换成注释占位再放进编辑 iframe，同时注入 `animation:none; transition:none` 与编辑器专用样式。这样倒计时不会自动跑、按钮不会被误触，画面保持稳定，可以安心编辑。
2. **保存时原样还原**：把 iframe 的 DOM 克隆后：
   - 移除编辑器注入的 `<base>` / 共享样式 / 编辑样式；
   - 移除 `contenteditable`、`spellcheck`、所有 `data-ppt-editor*` 属性；
   - 按占位编号把原始 `<script>…</script>` 一字不差地放回原位置（包括脚本里的 `<\/script>` 字符）。
3. **单文件离线版**：编辑时把 `window.SHARED_CSS` 注入到每页；保存时剥离注入内容，再用与参考构建脚本相同的方式重写 `window.EMBEDDED_SLIDES = [...]`（对 `</` 做 `<\/` 转义，避免 `<script>` 被提前闭合）和 `window.DECK_MANIFEST = [...]`。
4. **多文件工程**：写回 `slides/xx.html`；把 `window.DECK_MANIFEST` 数组替换为更新后的清单（标签、顺序、新文件名）。新增页面的文件名由服务器分配；被删除 / 被替换的旧文件先备份再移出 `slides/`。
5. **放映**使用参考演示原有的外壳与全部交互逻辑；点「放映」前会自动保存（若有未保存修改），所以不需要额外导出页面。

> 保存后的 HTML 是浏览器 `outerHTML` 序列化结果（自闭合标签、属性引号风格可能与原文细微不同），但 DOM 语义与渲染等价，`<style>`、`<script>`、类名、内联样式都保留。

---

## 数据安全与备份

- **只监听本机** `127.0.0.1`；所有 POST（保存、切换目录、恢复备份）都需要页面启动时下发的随机 `X-Editor-Token`。
- **路径限制**：`/raw/`、`/api/save` 等接口按解析后的真实路径校验，必须落在当前扫描目录 / `slides` 目录内，拒绝 `..` 逃逸。
- **登录保护**：除登录状态 / health / 静态页面外，所有 API 与 `/raw/` 都需要登录会话；账号与协作数据在 `.html-ppt-editor/`。
- **网页端目录选择已删除 + 目录管理只在服务端管理台**：编辑网页没有路径输入 / 目录浏览 / 切换目录；`/api/root`、`/api/listdirs` 以及全部 `/api/admin/*` 都要求**本机管理员**（回环地址 + Host 为 localhost / 127.0.0.1 + admin 角色），普通账号返回 403。添加 / 浏览 / 激活目录只能在 `/admin` 管理台里做。
- **`/raw/` 仍限制在当前演示目录内**（按真实解析路径校验，拒绝 `..` 与越界符号链接）；当前演示目录由管理台设置，启动时传入的目录为初始值。
- `GET /api/bootstrap` 返回当前 `root`（管理台激活的演示目录）与 `rootName`；编辑器主页只读显示该目录，不再提供编辑入口。
- **每次保存前自动备份**被覆盖的文件到：
  `<扫描目录>/.ppt-editor-backups/<YYYYMMDD-HHMMSS>/…`（保留相对目录结构，最近 24 份）。
- **原子写**：同目录临时文件 + `os.replace`，避免写一半的 HTML。
- **历史备份弹窗**：标题栏时钟图标 →「恢复此版本」；恢复前再把当前状态备份一份，所以恢复也可以反悔。
- 有未保存修改时，返回主页、切换目录、关闭/刷新页面都会二次确认；标题栏和浏览器标签会提示未保存（`●`）。
- 备份目录以 `.` 开头，不会被扫描器当成演示。

---

> **安全公告**：`0.1.0` 与 `0.1.0.test` 存在目录访问边界漏洞（网页路径选择可浏览启动目录之外的本机文件），已下架；请使用 `0.1.1` 及以上。详见 [SECURITY.md](SECURITY.md)。

---

## 服务端管理台与账号（0.1.1 起）

从 0.1.1 起，网页需要**登录**后使用；**账号与演示目录只在运行本机的服务端管理台管理**，编辑网页不再提供任何目录选择或账号管理入口。

### 服务端管理台 `/admin`

- 地址：`http://127.0.0.1:<端口>/admin`（启动时终端会打印；**首次运行还没有账号时会自动在浏览器打开**）。
- **仅本机可访问**：`/admin` 与 `/api/admin/*` 会校验请求来自本机回环且 `Host` 是 `localhost` / `127.0.0.1`；远程端打不开管理台，也不能建号 / 改目录。
- **首次使用**：管理台显示「首次使用 · 创建管理员账号」表单（用户名 / 显示名称 / 密码），创建后进入管理台。
- 功能：
  - **👥 账号管理**：账号列表、创建新账号（成员 / 管理员）、重置密码、删除账号；
  - **📁 演示目录**：查看当前激活目录、添加目录（直接输入路径，或用「浏览…」目录浏览器浏览任意目录 / 驱动器）、**设为当前**、移除（不会删磁盘文件）；列表保存在 `.html-ppt-editor/settings.json`；
  - **📝 操作日志**：查看最近的账号操作日志。
- 管理台右上角「打开编辑器 ↗」可跳到编辑网页；编辑器标题栏对**本机管理员**也会显示「管理台 ↗」链接。
- 编辑器首页只读显示当前演示目录；管理员在管理台「设为当前」后，用户刷新编辑网页即可看到新目录的演示文稿。

### 登录与账号

- 编辑网页 `/`：直接显示登录表单；还没有账号时只提示去本机服务端管理台创建（网页里没有注册 / 建号表单）。
- 密码使用 PBKDF2-HMAC-SHA256（20 万轮 + 随机盐）保存；登录会话是 `HttpOnly; SameSite=Strict` 的 Cookie，默认 30 天。
- 数据保存在启动目录的隐藏目录 `.html-ppt-editor/`：`users.json`（账号）、`sessions.json`（会话）、`audit.log`（操作日志）、`collab.json`（讨论 + 批注/备注）、`settings.json`（管理台目录列表）；不会被演示扫描器当成文稿。
- 未登录时 `/api/*`（除 `/api/auth/status`、`/api/health`）与 `/raw/*` 都返回 `401`。

### 操作日志（按账号记录修改）

- 记录在 `<启动目录>/.html-ppt-editor/audit.log`，每行一条 JSON：`time / ts / user / action / detail`。
- 覆盖：`save`（账号、deck、页数、页标签、客户端摘要 `summary`、备份名）、`discussion.add` / `discussion.delete`、`annotation.add` / `annotation.delete`、`backup.restore`、`root.switch`、`auth.login` / `auth.login.fail` / `auth.logout`、`admin.user.create` / `admin.user.password` / `admin.user.delete`。
- 服务端管理台「📝 操作日志」显示最近 100 条；`GET /api/audit?limit=…`（本机管理员）可读取。

### 讨论区

- 编辑器右侧「讨论」标签页：当前文稿的讨论列表（所有登录账号可见），发表时可勾选「引用当前页」；自己的消息（或管理员）可以删除。

### 批注框 / 备注框（WPS 风格，旁边显示，放映时不显示）

- 编辑器右侧「批注」标签页：选择「批注框」或「备注框」，写内容后点「添加」（Ctrl+Enter 也行）。
- 「批注框」可勾选「关联当前选中对象」；卡片底部显示锚点（标签 + 摘要），点击可重新选中该对象；对象已变化时会提示无法定位。
- 批注 / 备注 / 讨论保存在独立的 `collab.json` 里，**不写进幻灯片 HTML**，因此**放映时不显示**，只在编辑器侧栏显示。

---

## 自动更新（Windows exe）

打包后的 `HTML-PPTX.exe` 自带自动更新；源码运行 / 非 Windows 不会启用（不会替换自身）。

- 运行中的 exe **每 180 秒（3 分钟）** 检查一次 GitHub Releases 列表；
- **版本比较规则**：数字核心大者更新（`0.1.0` < `0.1.1` < `0.2.0.test` < `0.2.0`）；数字核心相同时 **`test` < 无后缀 < `beta`**（例如 `0.1.0.test` < `0.1.0` < `0.1.0.beta`）；
- 发现更高版本 → 下载该 Release 的 `HTML-PPTX.exe`，并用同名 `.sha256` 资产校验；
- 校验通过后启动“更新助手”：**等旧进程退出 → 用新 exe 覆盖旧 exe → 带上旧的扫描目录、实际端口、最近打开的文稿重新启动**（同 URL、同路径，无需重新输入路径）；
- **避免丢改动**：网页会向本地服务上报“是否有未保存修改”与心跳。检测到有未保存修改时，先等你保存（或关闭页面）后再自动重启；
- 更新状态可从 `GET /api/update` 查看：`idle` / `checking` / `downloading` / `ready` / `restarting` / `error`，另含 `clientDirty` / `clientHeartbeatAge`；
- 更新日志：终端里的 `[更新] ...`；助手日志在 `%TEMP%\html-pptx-updater.log`（以及 `html-pptx-update-helper.log`）。

细节：

- 从 GitHub 的 `releases` 列表中按上面的版本规则选最大的非草稿发布（不依赖 GitHub 的 “latest” 标签，因此标了 prerelease 的 beta 也会被看到）；使用 ETag 条件请求减少 API 配额消耗；
- 校验不通过 / 下载失败只记录错误，不会替换旧版本；
- 调试用环境变量：`PPT_EDITOR_UPDATE_URL`（覆盖 Releases 列表 URL）、`PPT_EDITOR_UPDATE_INTERVAL`、`PPT_EDITOR_UPDATE_INITIAL_DELAY`、`PPT_EDITOR_UPDATE_DISABLE=1`；
- `0.1.0.test` 是旧版（没有自动更新模块），需要手动下载一次 `0.1.0` 或更新版本；从 `0.1.0` 起后续版本可自动更新。

> 验证：用两个真实 exe（旧 `0.1.0` + 假 GitHub 发布的 `0.1.1`）模拟完整流程，成功发现 / 下载 / SHA-256 校验 / 更新助手覆盖 exe / 重启；重启后版本 `0.1.1`，`root`、`--port`、`--open-deck` 均继承，且验证了 `dirty=true` 时暂缓重启、`dirty=false` 后约 11 秒完成重启，重启后不会重复更新循环。

---

## 项目结构

```
html_ppt_editor.py            入口（命令行）
ppt_editor/
  __init__.py                 版本号
  decks.py                    文档发现 / 解析 / 保存 / 备份 / 恢复（纯逻辑，无 HTTP 依赖）
  server.py                   本地 HTTP 服务 + JSON API + Range 静态文件 + 登录校验 + 管理台 API / 目录管理
  collab.py                   账号 / 会话 / 操作日志 / 讨论区 / 批注与备注（.html-ppt-editor/）
  updater.py                  GitHub 自动更新：版本比较 / 下载校验 / 更新助手 / 重启交接
web/
  index.html                  编辑器的 HTML 骨架（SVG 图标、功能区、面板、模态框；已无目录选择 / 账号管理）
  admin.html                  服务端管理台（仅本机 /admin：账号管理 · 目录管理 · 操作日志，内联 CSS/JS）
  app.css                     WPS 风格界面样式
  app.js                      编辑器全部前端逻辑（原生 JS，无构建步骤）
  vendor/vanilla-tilt.min.js  内置 Vanilla-Tilt 1.8.1（MIT），供「特效」内联注入
tests/
  test_ppt_editor.py          44 个 unittest 测试（解析 / 发现 / 保存 / 备份 / HTTP API / 启动路径 / 自动更新 / 目录边界 / 登录与协作 / 参考结构）
  cdp.mjs                     Chrome DevTools Protocol 极简客户端（Node 24 内置 WebSocket）
  sandbox.mjs                 从参考目录复制 E2E 沙盒（tests/_e2e_root，自动生成，不随仓库提交）
  e2e_smoke.mjs               冒烟：主页 → 打开 deck-3k → 截图
  e2e_interact.mjs            47 项交互断言：选中 / 编辑 / 撤销 / 保存 / 拖动 / 新增页 / 预览 / 单文件版…
  e2e_design_demo.mjs         设计稿宽松 manifest 的编辑 + 保存
  e2e_backup.mjs              保存备份 → 历史弹窗 → 恢复
  e2e_effects.mjs             主页无目录选择 → 直接打开子目录设计稿 → 特效：Vanilla-Tilt / Liquid Glass / 自定义注入
  e2e_activity.mjs            编辑 → /api/update.clientDirty=true → 保存 → false（自动更新等待保存用）
  e2e_collab.mjs              服务端管理台（建管理员 / 建号 / 目录添加·激活·浏览 / 日志）+ 编辑器无目录选择 + 登录 / 批注 / 讨论
SECURITY.md                   安全公告（0.1.0 / 0.1.0.test 下架说明）
启动HTML演示编辑器.bat         Windows 双击启动（启动提示输入路径）
```

**Python 依赖**：无（标准库）。**前端依赖**：无（无 npm、无 CDN、无框架）。

### HTTP API 速览

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/auth/status` | 登录状态（`authenticated` / `user` / `needsSetup` / `isLocal` / `canManageUsers`） |
| POST | `/api/auth/login` · `/api/auth/setup` · `/api/auth/logout` | 登录 / 首次创建管理员（仅本机）/ 退出（Cookie 会话） |
| GET/POST | `/api/admin/users` | 账号列表 / 创建账号（本机管理员）；`/api/admin/users/password`、`/api/admin/users/delete` 同理 |
| GET/POST | `/api/admin/directories` | 目录列表 / 添加目录（本机管理员）；`/api/admin/directories/activate` 设为当前、`/api/admin/directories/remove` 移除 |
| GET | `/api/admin/listdirs?path=…` | 管理台目录浏览器（本机管理员，可浏览任意目录 / 驱动器） |
| GET | `/api/collab?deck=…` | 该文稿的讨论与批注 / 备注 |
| POST | `/api/discussions` · `/api/discussions/delete` | 发表 / 删除讨论 |
| POST | `/api/annotations` · `/api/annotations/delete` | 添加 / 删除批注框 · 备注框（可带 anchor） |
| GET | `/api/audit?limit=…` | 操作日志（本机管理员） |
| GET | `/api/bootstrap` | token、扫描目录、文稿摘要列表、`initialDeck`、当前 `user` 与权限 |
| GET | `/api/deck?id=…` | 读取整份文稿（含每页 HTML、共享 CSS、`baseUrl`/`shellUrl`） |
| POST | `/api/save` | 保存 `{id, slides:[{label, html, file}]}` |
| GET | `/api/slide-preview?id=…&index=…` | 单页独立预览文档（供卡片缩略图等） |
| GET | `/api/listdirs?path=…` | 旧目录接口：仅本机管理员（编辑网页已不再调用） |
| POST | `/api/root` | 旧切换目录接口：仅本机管理员（编辑网页已不再调用；管理台用 `/api/admin/directories/activate`） |
| GET | `/api/backups?id=…` | 历史备份列表 |
| POST | `/api/backup/restore` | 恢复某个备份 |
| GET | `/api/update` | 自动更新状态（state / latest / message / clientDirty / clientHeartbeatAge） |
| POST | `/api/activity` | 网页上报 `{dirty}` 与心跳（自动更新重启前等待保存用） |
| GET | `/raw/<path>` | 读取扫描目录内文件（支持 Range，用于视频） |

---

## 测试

### 单元 / 集成测试（44 个）

```powershell
python -m unittest discover -s tests -v
```

覆盖：JS 字面量 / manifest 解析（JSON 与宽松写法）、画布尺寸与标题提取、发现与排除规则、多文件工程加载与保存回环（重排 / 新页 / 删除 / 备份）、单文件离线版保存回环（`EMBEDDED_SLIDES`/`SHARED_CSS`/`</script>` 转义）、页类型保存、路径穿越拒绝、备份清理与恢复、HTTP API（token 校验、根切换、预览、Range、恢复、`initialDeck`、内置 Vanilla-Tilt 脚本可读）、启动路径解析 / 提示重试 / .html 文件定位、**自动更新**（版本顺序 `test < 无后缀 < beta`、数字大者更新、资产选择、本地 HTTP 模拟下载与 SHA-256 校验、`/api/activity` 心跳与 `build_restart_args` 继承参数）、以及参考目录 `C:\Users\Lenovo\Desktop\1` 的只读结构检查（目录不存在时自动跳过）。

### 浏览器端到端测试（Edge + CDP，无第三方依赖）

E2E 会在 `tests/_e2e_root/` 建一份从参考目录复制的**沙盒副本**（约 8.7 MB），所有写操作只发生在沙盒里；脚本每次运行会先重建沙盒。

```powershell
# 终端 1：启动端到端测试服务（8765 端口）
python html_ppt_editor.py tests/_e2e_root --no-browser --port 8765

# 终端 2：需要 Node 24（内置 WebSocket / fetch）与 Microsoft Edge
node tests/e2e_interact.mjs       # 47/47 通过：选中→编辑→撤销→保存→字号→拖动→新增页→预览→单文件版
node tests/e2e_design_demo.mjs    # 宽松 manifest 设计稿编辑保存
node tests/e2e_backup.mjs         # 保存备份 → 历史恢复 → 自动备份
node tests/e2e_effects.mjs        # 13/13：主页无目录选择 → 子目录设计稿 → 特效选项卡 → Tilt / Glass / 自定义注入
node tests/e2e_activity.mjs       # 编辑后 clientDirty=true → 保存后 false（自动更新重启前的等待依据）
node tests/e2e_collab.mjs         # 21/21：服务端管理台建管理员/建号/目录管理/日志 + 编辑器无目录选择 + 登录/批注/讨论
node tests/e2e_smoke.mjs          # 截图（docs/screenshots）
```

也可以在另一个目录运行（用 `EDITOR_URL` 指向服务）：`EDITOR_URL=http://127.0.0.1:8765/ node tests/e2e_interact.mjs`。

**本次开发实际结果**：`Ran 44 tests … OK`；`e2e_collab` 21/21（服务端管理台 UI 首次建管理员 → 建号 alice → 添加目录 / 设为当前 / 浏览 / 切回 → 编辑器无目录选择 → 批注/备注/讨论 → alice 保存 → 普通成员调目录接口 403 → `audit.log` 记录 → 批注不写进 HTML）；`e2e_interact` 47/47、`e2e_design_demo` 全部通过、`e2e_backup` 6/6、`e2e_effects` 13/13；自动更新用「旧 0.1.0 + 假 GitHub 0.1.1」真实 exe 模拟验证通过。

---

## 已知限制

- 编辑视图**不执行脚本**，因此依赖脚本生成的内容不参与编辑；倒计时 / 画板 / 翻牌 / 视频等请在「预览当前页」或「放映」中使用。
- 文字编辑是元素级 `contenteditable`：字体 / 字号 / 颜色等作用于**选中的整块元素**，不支持对一段文字里的几个字单独加粗（可用源码或原工具做）。
- 这是 HTML 元素的 WPS 风格编辑器，不是通用网页设计器：它修改选中元素的内联样式 / 文本 / 属性，不能重排原有 Grid/Flex 布局；复杂 `transform` 动画请使用参考演示原有的放映外壳。
- 单文件离线版与多文件工程是两份独立文件：编辑 `deck-3k` 不会自动同步到 `…_3K离线版.html`。要改离线版，直接在主页打开它；或改完后用参考的 `scripts/build_offline_3k.py` 重新构建。
- 不支持从空白新建一个多文件工程（可以复制参考工程目录后编辑）；普通单页 HTML 不能增删页。
- 保存后的 HTML 为浏览器 `outerHTML` 序列化结果（空白、自闭合标签、属性引号风格可能变化），渲染语义不变。
- 备份保留最近 24 份；更早的会被自动清理。
- 同时打开多个编辑器标签页编辑同一文件时，最后一次保存生效（没有文件级锁）。建议一次只开一个。
- 4K 单文件离线版首次加载 / 保存较慢（每页约 0.8 MB HTML），属于浏览器解析体积带来的正常耗时。
- 「特效」中的 **Liquid Glass 是纯 CSS 兼容层**（`backdrop-filter` 等），不是 `bilalgursen/liquid-glass` 原版的 React WebGL 折射组件；原版需要 React 19 + Tailwind v4 + shadcn 环境。Vanilla-Tilt 是内联的官方 1.8.1 脚本。
- 特效在**编辑视图**里只显示静态样式（脚本暂停）；`data-tilt` 的 3D 倾斜 / 自定义 JS 要在「预览当前页」或放映里看效果。
- 带 3D `transform` / 旋转的元素：编辑画布按静态（未运行脚本时）布局显示，选择框 / 拖动 / 缩放按此时包围盒计算；运行脚本后由库自己接管 transform。
- 自定义注入的外部 URL 需要放映环境能联网；离线请把库放到 HTML 同目录并使用相对路径，或把代码贴进自定义 CSS / JS 文本框。
