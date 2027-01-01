# 接入与数据

## 原生输入框

包名 `@miorin/dsh-draft-glossary`，组件 ID `dsh-draft-glossary`。
Web 客户端注入 `locale`、`slots`、`configForms`，使用 `conversation.input.right` 与 `plugins.bundle.config`，
不占用语音入口。
ACP 会话使用原生输入框，也从这里进入校对。键入、粘贴和听写都由宿主写入草稿。
插件订阅 `useInput`，在普通编辑状态下检查可编辑文字，输入法组字期间暂停。
Host 的 `POST /api/draft-glossary` 按会话解析词库（见[作用域与只读查询](#作用域与只读查询)），
客户端编译词条并在本地匹配。
草稿不进入请求。

当前 DSH 用两套 UTF-16 坐标表示引用。`draft` 展开成剪贴板文字，`insertText` 把每个芯片计为一个位置。
插件只读当前输入栏的 `[data-composer-input]` 节点，按段核对展开文字，将引用和引文排除在匹配与替换之外。
编辑时通过 DOM Range 与 CSS Custom Highlight 标记原文，不向可编辑内容插入节点，也不改写选区。
浏览器缺少高亮或悬停能力时仍可点计数按钮。无法核对投影、出现未知装饰节点或处于命令状态时跳过校对。
宿主升级时应复核输入框标记、引用投影和插入坐标。

采用前重新检查会话归属、词库版本、草稿修订号和当前文字。
同一行普通文字合并为一次 `insertText`，跨行和跨芯片时从右向左分段插入，保留原生撤销记录。
多段编辑没有单一事务，某段被宿主拒绝时停止后续操作，已经写入的段落可用编辑器撤销。
忽略记录仅在当前输入栏内存中保留，按未变的前后缀追踪同一处写法。
清空草稿或卸载输入栏会清除记录。

## 原位校对

原生会话、ACP 和纯文本工厂共用 `InPlaceReview`。
点计数按钮时，组件通过宿主的 React portal 在当前编辑器前紧邻的位置渲染 `[data-term-review]`，
暂时收起原节点，保留草稿和编辑器状态。
校对按钮和原文都在当前输入框内。切换写法只改预览，点「采用」或「应用」才写回。
按 Esc、关闭或再次点入口会收起对照。鼠标打开后焦点回到编辑器，键盘打开后回到仍存在的入口。
同一输入框一次只展示一份对照。原生输入框的润色处理中或已展开听写对照时，收起术语入口。
校对期间暂停同一输入框的润色和对照入口。
词库设置和共享授权仍沿用各自的确认流程。

## 自建纯文本输入框

边记部等自建编辑器通过 DSH 公开的组件工厂渲染同一套计数、预览和操作按钮。
在编辑器工具栏中调用以下接口，插件未安装或已停用时，宿主渲染空的回退内容。
普通 `textarea` 的文字没有可标记的 DOM Range，原位底纹和悬停只在原生输入框提供。

```ts
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    'dsh-draft-glossary.review': {
      scope: 'root'
      locale: 'dsh-draft-glossary'
      props: {
        contextId: string
        workspaceId: string | null
        text: string
        editor(): HTMLElement | null
        onReviewChange?(open: boolean): void
        read(): string | undefined
        replace(expected: string, next: string): boolean
      }
    }
  }
}

renderFactorySlot('dsh-draft-glossary.review', {
  contextId, workspaceId, text, read, replace,
  editor: () => inputRef.current,
  onReviewChange: setReviewingTerms,
}, { fallback: null })
```

`editor()` 必须返回当前编辑节点，节点未挂载或上下文失效时返回 `null`。
接入方升级时需同步提供此方法。校对期间保留原节点，避免把预览按钮放进可编辑内容。
可用 `onReviewChange` 在展开和收起时暂停或恢复表单提交、录音及测高。
带键盘快捷键的表单应把校对区内的 Enter 和 Esc 留给校对控件处理。

`contextId` 标识当前草稿。切换上下文或工作区时重新挂载，清空旧选择和忽略记录。
`workspaceId` 填写草稿所属工作区的 ID，全局填写 `null`，归属尚未确定时暂缓挂载。
Host 验证工作区是否存在。`text` 仅在本地用于匹配，应用前会复核词库版本和 `read()` 返回的实时文字。
编辑器离开原上下文、组字中或只读时，`read()` 返回 `undefined`。
`replace` 同步核对编辑器身份、实时文字与长度限制，再一次性提交整段替换，拒绝写入时返回 `false`。
选区、撤销和持久化由编辑器负责。

## 桌面输入浮窗

浮窗通过桌面输入 Host 调用 `POST /api/draft-glossary`，
用 `sessionId: ''` 和 `workspaceId: null` 执行 `resolve` 读取全局规则，执行 `check` 复核版本。
桌面输入 Host 将版本转换为不含路径的标识，面板在本地匹配，采用前复核版本和草稿。
普通校对不传草稿或选区，也不需要桌面听写授权。

## 本地校对步骤

`@miorin/text-morphisms/glossary` 负责规则分层、编译、匹配与个人参考筛选。
Host 提供生效规则、版本与 `baseEnabled`。客户端按版本编译一次，按原文片段扫描。
`scan(text)` 在同一次最长匹配中产生候选和占用区间。
`glossarySuggestionsMorphism` 将候选转为补丁，`spacedAcronymsMorphism` 从同一片段提取完整缩写，
跳过与占用区间相交的补丁。
草稿按起点汇总两步结果，两步均读取原文。`preselect` 只决定行内预览中每一处的初始写法。
移动焦点不改变选择，切换写法只更新预览，点「采用」或「应用」才写回草稿。

## 作用域与只读查询

口述润色在 Host 侧用 Cordis `serial` 按需请求视图。
每次查询只解析一次会话归属，按需合并和编译生效规则。
请求体只含作用域和所需视图。正文留在调用方，取消信号作为第二个参数传递。

```ts
import type { GlossaryRequest as BaseRequest, GlossaryViews as BaseViews } from '@miorin/text-morphisms/glossary'

type GlossaryRequest = BaseRequest & (
  | { desktop?: never; dictation?: boolean }
  | { desktop: true; sessionId: ''; workspaceId?: never; dictation: true }
)
type GlossaryViews = BaseViews & {
  readonly dictation?: (text: string) => readonly { start: number; end: number; from: string; to: string }[]
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'miorin/glossary/resolve'(request: GlossaryRequest, signal: AbortSignal): Promise<GlossaryViews | undefined>
  }
}

const views = await ctx.serial('miorin/glossary/resolve', {
  sessionId, workspaceId, acronyms: mergeEnabled, references: personalTermsEnabled, examples: useExamples,
  dictation: isSpeechInput,
}, signal)

// 桌面新听写只用本地纠错时的请求。
const desktopViews = await ctx.serial('miorin/glossary/resolve', {
  sessionId: '', desktop: true, dictation: true,
  acronyms: false, references: false, examples: false,
}, signal)
```

- `dictation` 只在实际听写时请求。`dictation(text)` 在本地扫描新识别的文字，按原文顺序返回每一处授权命中。
  `start`、`end` 是原文 UTF-16 左闭右开坐标，`from` 是对应原文，`to` 是替换内容。
  完整合并索引先处理长短语、屏蔽和循环，再按当前范围内明确授权的原词键筛选。
  推断的分写形式不继承授权。没有可用纠错时返回空数组。
  该视图不向模型发送文字或规则，也不授予外发权限。
- `acronyms` 包含生效缩写、停用掩码和 `protectedRanges(text)`。
  基础库开启时使用公共缩写、基础术语投影及当前范围内的目录规则，关闭时仅用当前范围内的目录规则。
  按 `global`、`workspace` 的顺序交给 `@miorin/cs-ai-acronyms` 合并。
- `references` 仅在用户开启额外参考时请求。
  `match(text)` 同步检查模型步实际输入，按规则去重后只取需修改的命中项。
  `vocabulary` 按本区目录的启用顺序收集 `selected`，按 `termKey` 去重，排除循环和本区屏蔽的键，最多返回 8 个。
  两类结果都带来源。调用方负责外发授权、发送范围与容量取舍。
- `examples` 独立按需请求。先处理本区目录，再处理全局来源，按 `exampleKey` 去重。
  本区合计保留最多 2 条 `pinned` 固定句。
  其余例句包括超额固定句和全局来源的固定句，都由 `search(text)` 按相关性检索，每次最多 3 条。

会话所属工作区由 Host 判定，附带的 `workspaceId` 必须与会话一致。
`workspaceRegistry` 未命中时，先用 `sessionPersistence.stat` 确认会话存在，再次查询仍无所属工作区时使用全局范围。
独立编辑器使用空 `sessionId`，指定工作区时传入已注册的 `workspaceId`。
身份无法核实或归属冲突时停止本次解析，避免用全局范围绕过接收选择。

| 请求范围 | `dictation: true` 可用的纠错 |
| --- | --- |
| 已核实的工作区 | 仅本区已授权的规则，从其他来源接收的共享词库不授予自动替换权限 |
| 桌面新听写 | 须同时满足 `sessionId: ''`、省略 `workspaceId` 和 `desktop: true`，按[桌面授权](#桌面听写授权)筛选 |
| 其他全局请求 | 无，即使桌面听写纠错已开启 |

全局范围（含桌面）不导出 `selected` 随附词或 `pinned` 固定句优先级。
独立编辑器省略工作区不会自动成为桌面输入。
只有桌面听写纠错查询传 `desktop`，在 Cordis 请求里传 `desktop: false` 或混用桌面和工作区身份都会返回 `invalid`。

插件加载时注册事件，没有提供方时 `serial` 返回 `undefined`，调用方可使用公共目录。
已注册但所需服务不可用时请求抛错。单个词库文件异常只暂停该来源。
空词库是合法结果。调用方按取消信号结束当前操作。

## 配置与文件源

插件不打开 `storageDomain`，也不提供在线词库更新、`draft_glossary` Agent 工具或听写候选收件箱。
Host 的 `.volatile()` 字段中，`baseEnabled` 默认开启，
单独控制内置离线基础词库（来源和许可见[第三方声明](../THIRD-PARTY-NOTICES.md)）。
目录选择使用 `sharing?: Sharing`。
仅当此字段尚未设置时，才读取旧字段 `paths: string[]`（默认 `[]`）。

### 当前配置档的授权

类型定义见 [sharing.ts](../src/lib/sharing.ts)。`Sharing.version` 固定为 `1`。
以下四个数组为必填项，`desktop` 为可选对象。

| 字段 | 含义 |
| --- | --- |
| `grants` | 有序的 `{ workspaceId, path, scope }`。同一工作区与物理目录只能有一项。`local` 只在本区生效，`shared` 另向全局共享 |
| `isolated` | 关闭接收的工作区 ID，独立于授权列表。空列表表示全部接收 |
| `external` | 不绑定工作区的独立共享目录，只提供全局能力 |
| `pending` | 待核对的旧路径，保留旧版主目录匹配和全局屏蔽语义。设置界面只允许从旧列表迁入和逐步移除 |
| `desktop` | `{ enabled: boolean; exceptions: string[] }`，未设置时停用桌面听写纠错 |

授权目录、独立目录和旧路径合计最多 64 个不同路径。
Host 从工作区默认环境读取主目录和附加目录，按工作区 ID 和目录成员关系核对授权。
标题、会话当前目录和路径前缀都不能确定归属。
工作区被删除后，其授权和接收偏好不再生效。移出环境的授权目录不参与解析。
这两项检查都不依赖清理操作已经写入配置。

Host 在启动时检查已有的 `sharing`，并监听 `domain/changed` 中工作区删除和环境更新事件。
清理只针对失效的工作区授权和接收偏好，保留 `external`、`pending` 和 `desktop`。
目录离线、词库损坏或环境暂时无法读取，都不能作为工作区已删除的依据。
工作区事件只在当前进程生效。插件停用期间，若同一工作区先移除目录又加回同一物理路径，启动时的目录清单看不出这段历史。
此时原授权仍在，可从「管理」撤回。

对每个接收方先筛选来源，再按物理目录去重。同一路径有本区授权和共享来源时保留本区权限。
旧项以规范化原路径匹配主目录，保留原有本区能力。仅物理位置相同的别名不自动取得本区权限。
除这些旧项外，全局来源在合并前去掉 `to: null` 屏蔽声明。
同级冲突时该键的目标置空，阻止低优先级写法生效。预览只列出生效层的冲突及相关路径。
用户可观察的结果见[合并规则与优先级](../DESIGN.md#合并规则与优先级)。

### 桌面听写授权

普通全局规则和动态例句按既有共享范围解析。桌面听写纠错另外要求 `desktop.enabled` 为 `true`。
设置页在用户确认后开启，授权覆盖所有已确认共享的 `shared` 和 `external` 来源，随目录增减及词库更新生效。
仅由 `pending` 提供的旧目录不能授权桌面纠错。
新增共享时，设置页在共享确认中说明对桌面听写的影响。

`desktop.exceptions` 保存 `termKey(from)` 生成的原词键，重复或未归一化的键无法通过校验。
一个键对所有来源生效，跳过该词的桌面自动替换，普通建议和原工作区的纠错保持不变。
停用时保留例外，目录暂不可用或撤回共享时也保留。
同一键的有效目标冲突时不自动替换，其他键仍可用。

### 读取词库

Host 读取所需目录的 `.dsh/glossary-extract/plan.json`，复核物理目标，并按文件的 `ino`、
`mtimeMs` 与 `size` 复用内存中的解析结果。
`DirectoryInfo.status` 区分 `ready`、`missing`、`unreadable`、`invalid` 与 `changed`。
`DirectoryInfo.stamp` 用于比较预览与提交时的文件状态，即使规则和例句数量未变也能识别文件更新。
手动选择目录可解析路径别名，已保存的物理目录不能跟随链接切换到新的目标。
格式无效的旧路径保留供移除，读取词库前即返回 `invalid`。

客户端把 `resolve` 返回的 `version` 原样传给 `check`。
该版本取决于当前工作区、基础库选择和筛选后各来源的路径、作用域、旧项标记及文件状态。
被接收开关排除的来源不会影响本次版本校验。
词库内容的版本、`Sharing.version` 和设置表单的修订号分别用于核对建议、识别配置格式和防止并发覆盖。

单个文件还需符合以下约束。

- `from === to && allowCollision === true` 的条目跳过自动大小写规则，但仍可作为 `selected` 目标。
- `from !== to` 且去除空白后为 1–3 字纯汉字的别名必须带 `evidence: 'user' | 'candidate'`。
- `dictation` 可省略或设为 `false`。
  设为 `true` 时必须有 `evidence: 'user'`、非空有效目标，且去除首尾空白后 `from !== to`。
  非布尔值或不符合条件的标注会使计划校验失败。
  授权标记单独保存在 Host，普通校对规则保持原有格式。
- `selected` 至多 8 个，须在 `rules` 中声明过目标写法且不被同键其他规则覆盖。
- `examples` 按规范化键去重，保留 `pinned: true`（最多 2 条）并经 `validateExamples` 校验。

## 设置预览和保存

`POST /api/draft-glossary` 接受 JSON 对象。
下列动作都只读，表中参数不含 `action`。

| `action` | 其他参数 | 返回结果 |
| --- | --- | --- |
| `resolve` | `sessionId`，可选 `workspaceId` | `{ workspaceId, version, rules, baseEnabled }` |
| `check` | `sessionId`、`workspaceId`、`version` | `{ workspaceId, version }`，过期返回 `409 changed` |
| `listWorkspaces` | 无 | `WorkspaceDiscoveryView`，列出全部工作区及目录，只加载已授权和待处理的词库 |
| `inspectDirectory` | `path` | `DirectoryInfo`，返回所选目录的路径、状态、各项数量和屏蔽词 |
| `prepareSharing` | `sharing` | 预检拟保存的完整授权，返回候选 `WorkspaceDiscoveryView`，包括各工作区超额的随附词和固定句 |
| `previewScope` | `workspaceId`，桌面与全局传 `null` | `ScopePreview`，显示当前来源、状态、冲突和可用数量 |

`listWorkspaces` 返回的 `sharing` 是 Host 规范化后的生效值。
尚未迁移时，Host 将旧 `paths` 投影到 `pending`，打开设置不写入任何字段。
工作区的 `paths` 则是环境目录，主目录排在首位。
`directories` 中每项的 `aliases` 列出指向该目录的待处理旧路径。

设置页区分可选的词和当前生效的数量。

- `listWorkspaces` 和 `prepareSharing` 返回的 `WorkspaceDiscoveryView.desktopTerms` 是
  `{ from: string; to: string; key: string }[]`，分别按当前设置和拟保存的设置列出合并后无冲突的候选纠错。
  停用时仍返回候选，设为「只提示」的词也保留。
  用 `key` 对照 `desktop.exceptions`，不要用当前候选覆盖暂时缺席的例外。
- `previewScope` 传 `workspaceId: null` 时，`ScopePreview.dictationCount` 是桌面实际生效的纠错总数。
  停用时为零，开启时排除冲突和例外。传工作区 ID 时只统计本区授权。
  `dynamicCount` 统计可检索的例句总数。
  预览不执行检索，也不请求模型。

`prepareSharing` 复核工作区身份与目录归属，要求新增或扩大共享的目录有可用词库。
同一物理目录的旧别名必须一起保留或一起移除，不能拆开迁移，也不能把新路径加入 `pending`。
预检可能返回 `changed`、`limit`、`duplicate`、`missingPlan`、`unreadable`、`invalid` 或 `unavailable`。
预检成功后仍需通过设置表单保存。

设置页从 `configForms.get('dsh-draft-glossary')` 读取配置，在预检前固定表单修订号。
用户确认范围、接收选择、桌面听写设置或迁移清单后，以该修订号调用一次 `ConfigForm.mutate`，同时提交以下两项。

```ts
[
  { op: 'set', path: ['sharing'], value: next },
  { op: 'set', path: ['paths'], value: [] },
]
```

`next` 包含新版标记、全部授权、接收偏好、桌面听写设置和未处理的旧项。
显式写入空数组可覆盖继承的旧列表。不要用 `unset` 恢复继承，也不要把本区目录反写到旧列表。
即使新版授权为空或校验失败，也不回退读取旧列表。
基础词库开关单独保存，迁移不修改该开关或其他设置。

并发冲突时保留草稿，按当前配置重新核对。
写入成功后刷新当前输入框，通过 `BroadcastChannel('dsh-draft-glossary')` 通知其他页面重新解析，消息里不带词库或草稿内容。
以上确认流程适用于插件设置界面。直接编辑配置档不经过这些交互。
