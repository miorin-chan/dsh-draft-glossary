# 接入与数据

## 原生输入框

包名 `@miorin/dsh-draft-glossary`，组件 ID `dsh-draft-glossary`。
Web 客户端注入 `locale`、`slots`、`configForms`，使用 `conversation.input.right` 与 `plugins.bundle.config`，
不占用语音入口。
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
草稿按起点汇总两步结果，两步均读取原文，`preselect` 只决定预览初始勾选。

## 作用域与只读查询

口述润色在 Host 侧用 Cordis `serial` 按需请求视图。
每次查询只解析一次会话归属，按需合并和编译生效规则。
请求体只含作用域和所需视图。正文留在调用方，取消信号作为第二个参数传递。

```ts
import type { GlossaryRequest as BaseRequest, GlossaryViews as BaseViews } from '@miorin/text-morphisms/glossary'

type GlossaryRequest = BaseRequest & { dictation?: boolean }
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
```

- `dictation` 只在实际听写时请求。`dictation(text)` 在本地扫描新识别的文字，按原文顺序返回每一处授权命中。
  `start`、`end` 是原文 UTF-16 左闭右开坐标，`from` 是对应原文，`to` 是替换内容。
  完整合并索引先处理长短语、屏蔽和循环，再按当前工作区明确标注的输入键筛选。
  推断的分写形式不继承授权。当前工作区未启用或无授权规则时返回空数组。
  该视图不向模型发送文字或规则，也不授予外发权限。
- `acronyms` 包含生效缩写、停用掩码和 `protectedRanges(text)`。
  基础库开启时使用公共缩写、基础术语投影及已启用目录规则，关闭时仅用已启用目录规则。
  按 `global`、`workspace` 的顺序交给 `@miorin/cs-ai-acronyms` 合并。
- `references` 仅在用户开启额外参考时请求。
  `match(text)` 同步检查模型步实际输入，按规则去重后只取需修改的命中项。
  `vocabulary` 仅在当前会话所属工作区也在 `Config.paths` 中时包含其 `selected` 词条（最多 8 个）。
  两类结果都带来源。调用方负责外发授权、发送范围与容量取舍。
- `examples` 独立按需请求。当前工作区在 `Config.paths` 中时保留最多 2 条 `pinned` 固定句，
  其余已启用目录的例句一律作为动态句参与 `search(text)` 检索。

会话所属工作区由 Host 判定，附带的 `workspaceId` 必须与会话一致。
`workspaceRegistry` 未命中的会话须经 `sessionPersistence.stat` 确认为有效会话才按全局合并视角解析。
独立编辑器用空 `sessionId` 和已注册的 `workspaceId`；未指定工作区时仅按全局合并视角解析，不导出随附词或固定句。

插件加载时注册事件，没有提供方时 `serial` 返回 `undefined`，调用方可使用公共目录。
已注册但服务不可用、读取失败或作用域冲突时请求抛错。
空目录是合法结果。调用方按取消信号结束当前操作。

## 配置与文件源

插件不打开任何 `storageDomain`，也不提供在线词库更新、`draft_glossary` Agent 工具或听写候选收件箱。
Host 仅导出两个 `.volatile()` 配置字段：

- `baseEnabled: boolean`（默认 `true`）：开关内置离线基础词库（来源和许可见[第三方声明](../THIRD-PARTY-NOTICES.md)）。
- `paths: string[]`（默认 `[]`）：允许读取的目录路径（最多 64 个）。

每次查询或版本校验都从磁盘 `stat` 对应目录的 `.dsh/glossary-extract/plan.json`，按 `mtimeMs` 与 `size` 命中内存缓存。
文件变更或缺失会立刻改变 `version` 并让旧版 `check` 返回 `409`。
解析 `plan.json` 时：

- `from === to && allowCollision === true` 的条目跳过自动大小写规则，但仍可作为 `selected` 目标。
- `from !== to` 且去除空白后为 1–3 字纯汉字的别名必须带 `evidence: 'user' | 'candidate'`。
- `dictation` 可省略或设为 `false`。
  设为 `true` 时必须有 `evidence: 'user'`、非空有效目标，且去除首尾空白后 `from !== to`。
  非布尔值或不符合条件的标注会使计划校验失败。
  授权标记单独保存在 Host，普通校对规则保持原有格式。
- `selected` 至多 8 个，须在 `rules` 中声明过目标写法且不被同键其他规则覆盖。
- `examples` 按规范化键去重，保留 `pinned: true`（最多 2 条）并经 `validateExamples` 校验。

`POST /api/draft-glossary` 仅接受四类 JSON 请求：

| `action` | 行为 |
| --- | --- |
| `resolve` | 返回 `{ workspaceId, version, rules, baseEnabled }`。 |
| `check` | 校验 `{ sessionId, workspaceId, version }`，过期返回 `409 changed`。 |
| `listWorkspaces` | 返回 `{ base, added, recommended }`，供设置页展示基础库条数、已启用目录状态与推荐 DSH 工作区。 |
| `validatePath` | 规范化路径并校验 `.dsh/glossary-extract/plan.json` 有效，缺失或非法返回 `400 missingPlan`。 |

设置页通过 DSH 原生 `configForms.get('dsh-draft-glossary')` 读写 `baseEnabled` 与 `paths`，
保存后触发 `BroadcastChannel('dsh-draft-glossary')` 通知所有已挂载的输入框刷新。
