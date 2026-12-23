# 接入与数据

## 原生输入框

包名 `@miorin/dsh-draft-glossary`，组件 ID `dsh-draft-glossary`。
Web 客户端使用 `conversation.input.right` 与 `plugins.bundle.config`，不占用语音入口。
键入、粘贴和听写都由宿主写入草稿。插件订阅 `useInput`，在普通编辑状态下检查可编辑文字，输入法组字期间暂停。
Host 的 `POST /api/draft-glossary` 按会话解析词库（见[作用域与只读查询](#作用域与只读查询)），
客户端编译词条并在本地匹配。
草稿不进入请求。

当前 DSH 用两套 UTF-16 坐标表示引用。`draft` 展开成剪贴板文字，`insertText` 把每个芯片计为一个位置。
插件只读当前输入栏的 `[data-composer-input]` 节点，按段核对展开文字，将引用和引文排除在匹配与替换之外。
通过 DOM Range 与 CSS Custom Highlight 标记原文，不插入节点，也不改写选区。
浏览器缺少高亮或悬停能力时仍可点计数按钮。无法核对投影、出现未知装饰节点或处于命令状态时跳过校对。
宿主升级时应复核输入框标记、引用投影和插入坐标。

采用前重新检查会话归属、词库版本、草稿修订号和当前文字。
同一行普通文字合并为一次 `insertText`，跨行和跨芯片时从右向左分段插入，保留原生撤销记录。
多段编辑没有单一事务，某段被宿主拒绝时停止后续操作，已经写入的段落可用编辑器撤销。
忽略记录仅在当前输入栏内存中保留，按未变的前后缀追踪同一处写法。
清空草稿或卸载输入栏会清除记录。

## 自建纯文本输入框

ACP 和边记部可通过 DSH 公开的组件工厂渲染同一套计数、预览和操作按钮。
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
        read(): string | undefined
        replace(expected: string, next: string): boolean
      }
    }
  }
}

renderFactorySlot('dsh-draft-glossary.review', { contextId, workspaceId, text, read, replace }, { fallback: null })
```

`contextId` 标识当前草稿。切换上下文或工作区时重新挂载，清空旧选择和忽略记录。
`workspaceId` 填写草稿所属工作区的 ID，全局填写 `null`，归属尚未确定时暂缓挂载。
Host 验证工作区是否存在。`text` 仅在本地用于匹配，应用前会复核词库版本和 `read()` 返回的实时文字。
编辑器离开原上下文、组字中或只读时，`read()` 返回 `undefined`。
`replace` 同步核对编辑器身份、实时文字与长度限制，再一次性提交整段替换，拒绝写入时返回 `false`。
选区、撤销和持久化由编辑器负责。

## 本地校对步骤

`@miorin/text-morphisms/glossary` 负责规则分层、编译、匹配与个人参考筛选。
Host 提供生效规则、版本与 `baseEnabled`。客户端按版本编译一次，按原文片段扫描。
`scan(text)` 在同一次最长匹配中产生候选和占用区间。
`glossarySuggestionsMorphism` 将候选转为补丁，`spacedAcronymsMorphism` 从同一片段提取完整缩写，
跳过与占用区间相交的补丁。
草稿按起点汇总两步结果。两步均读取原文，`preselect` 只决定预览初始勾选。
`meta.ruleKey` 决定停用键。例如停用 `A P I` 仍可校对 `api` 的大小写，停用基础库的 `IP 地址` 则指向原词条 `IP地址`。

## 作用域与只读查询

口述润色在 Host 侧用 Cordis `serial` 按需请求视图。
每次查询只解析一次会话归属，按需合并和编译生效规则。
请求体只含作用域和所需视图。正文留在调用方，取消信号作为第二个参数传递。

```ts
import type { GlossaryRequest, GlossaryViews } from '@miorin/text-morphisms/glossary'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'miorin/glossary/resolve'(request: GlossaryRequest, signal: AbortSignal): Promise<GlossaryViews | undefined>
  }
}

const views = await ctx.serial('miorin/glossary/resolve', {
  sessionId, workspaceId, acronyms: mergeEnabled, references: personalTermsEnabled, examples: useExamples,
}, signal)
```

- `acronyms` 包含生效缩写、停用掩码和 `protectedRanges(text)`。
  基础库开启时使用公共缩写、基础术语投影及个人层，关闭时仅用个人层。
  按 `global`、`workspace` 的顺序交给 `@miorin/cs-ai-acronyms` 合并。
  缩写步骤用 `resolveRef('acronyms', 'active')` 取得该视图，每次在当步实际输入中定位保护区间。
- `references` 仅在用户开启额外参考时请求。
  `match(text)` 同步检查模型步实际输入，按规则去重后只取需修改的个人命中。
  `vocabulary` 包含用户选定、在当前范围可随附的标准写法，即使正文未提到也可返回。
  两类结果都带来源。调用方负责外发授权、发送范围与容量取舍。
- `examples` 独立按需请求。`pinned` 最多两句，`search(text)` 返回最多三条动态句，两者仅含文本。
  工作区固定句优先，未获名额的全局固定句不参与动态检索。

会话所属工作区由 Host 判定，附带的 `workspaceId` 必须与会话一致。
`workspaceRegistry` 未命中的会话须经 `sessionPersistence.stat` 确认为有效会话才使用个人全局。
独立编辑器用空 `sessionId` 和已注册的 `workspaceId`。
确认没有工作区时省略 `workspaceId`，归属待定时暂缓查询。

插件加载时注册事件，首次查询才打开词库。
没有提供方时 `serial` 返回 `undefined`，调用方可使用公共目录。
已注册但服务不可用、读取失败或作用域冲突时请求抛错。
空目录是合法结果，保留用户的停用选择。Cordis 会跳过 `null` 或 `false`，因此两者都无法表示提供方故障。
调用方按取消信号结束当前操作。

## 存储与管理

插件独占 `qwen3_glossary` v1，个人全局使用全局对象，工作区使用 `workspaces` 表。
按来源取较新的内置或已下载版本。手动更新只下载公开数据，整批验证后才提交。
来源和许可见[第三方声明](../THIRD-PARTY-NOTICES.md)。

每层最多 1,000 条规则。`to: null` 遮盖继承项。停用本层自定义词条时可另存 `previous` 以恢复原值。
`selected` 保存本层明确选择的标准写法，个人全局至多 2 个，工作区至多 8 个。
`excluded` 只用于工作区，最多保存 1,000 个排除的全局写法。
两字段缺失时按空数组读，旧记录原样保留。
比较名称时折叠 ASCII 大小写和水平空白，选词时要求与本层目标写法一致。
停用保留原选择及其名额，恢复后可再次生效。
删除或改写最后一个对应目标时清除该选择，新写法须另选。

合并规则后，只有本层仍有效的目标才能随附。
工作区先取，再按全局选择顺序补足 8 个，跳过排除、停用、循环和同名冲突。
排除只影响全局随附词，不停用匹配规则。
全局暂时取消一个词后再选回，原工作区排除仍有效。

客户端向 `POST /api/draft-glossary` 发送 JSON，先以 `action: 'list'` 和 `workspaceId`（全局为 `null`）取版本。
保存时携带当前 `version` 和本层完整 `rules`。
例如在空工作区登记 `Atlas` 并随附它，可提交以下请求体。

```ts
const body = { action: 'save', workspaceId, version, rules: [{ from: 'Atlas', to: 'Atlas' }], selected: ['Atlas'] }
```

`selected`、`excluded` 传数组替换本层名单，传空数组清空，省略则保留仍有关联的偏好。
管理响应中的 `globalSelected` 列出工作区可管理的全局选择，`vocabulary` 给出合并后的实际名单。
版本冲突或校验失败时整次拒绝，不写入部分修改。

`list` 同时返回本层 `examples`、继承来源 `globalExamples` 和工作区排除键 `excludedExamples`。
`saveExamples` 携带 `workspaceId`、`version` 和完整的 `examples`、`excludedExamples` 数组，全局排除项传空数组。
例句只接受 `text` 和可选的 `pinned: true`。
存储时去掉首尾空白，比较时再做 NFC 规范化并合并连续普通空格。
同层键唯一，工作区同键覆盖全局句。
例句与词条共用版本，分开保存。

`draft_glossary` 使用相同的存储和版本检查。工作区内修改模式可直接查询当前工作区的规则和本地选词。
受限模式下，工作区结果省略继承项和全局名单。
其余操作通过宿主逐次审批，只有 `allowed-once` 放行本次请求。
完全访问模式直接执行。授权等待期间切换工作区或词表版本变化会令本次写入失效。
先 `list`，再携带返回的 `version` 执行 `put`、`disable`、`remove`、`base`、`update` 或 `vocabulary`。
`remove` 删除本层定义并恢复继承，`base` 和 `update` 只支持全局。
仅按用户明确要求以 `vocabulary` 设置 `selected` 或 `excluded`，工具不修改输入框，也不能授权发送。
用 `listExamples` 读取本层例句，按用户要求合并改动后，以 `saveExamples` 携带版本和本层完整例句数组保存。
工作区工具不返回继承句与排除键，保存时保留原有排除项。

## 工作区听写候选

同一条管理路由接受下列操作。候选与例句在同一个工作区记录中原子保存，使用独立版本，按同一写队列合并。
普通词表、例句列表和润色视图都不返回候选。

| 操作 | 范围与结果 |
| --- | --- |
| `candidateStatus` | 按 `workspaceId` 和可选的 `sessionId` 查询 `enabled`，默认关闭。 |
| `collectCandidates` | 携带工作区和实际会话 ID。提交前复核归属和开关，一批最多 24 句。`accepted` 包含新增和证据升级。 |
| `listCandidates` | 返回工作区、候选 `version`、开关和带 ID 的候选。 |
| `reviewCandidates` | 按版本一次处理互斥的 `accept`、`reject` ID 数组。接收时仅追加未重复的动态句，超限整批拒绝。管理页也可设置 `enabled`。 |

单条只含 `text`、`source`（`raw` 或 `polished`）、`edits` 和 `restored`。
两个数组都用终稿 UTF-16 左闭右开区间，删除记为空区间。
来源表示用户后续编辑前的基线。凭据等敏感内容按特征过滤，无法保证识别所有敏感信息。
同键候选优先保留有手改或主动换回的版本，最多 100 条。
列表满时保留已有项。

智能体工具只开放 `scope=workspace` 的 `listCandidates` 和 `reviewCandidates`，不提供采集和开关操作。
列表只返回候选及版本。审阅提交该版本和选中的 ID，返回新版本与 `remaining`。
宿主按整批授权，冲突后须重读。
