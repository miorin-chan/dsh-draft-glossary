# 接入与数据

## 原生输入框

包名 `@miorin/dsh-draft-glossary`，组件 ID `dsh-draft-glossary`。
Web 客户端使用 `conversation.input.right` 与 `plugins.bundle.config`，不占用语音入口。
键入、粘贴和听写都由宿主写入草稿。插件订阅 `useInput`，在普通编辑状态下检查可编辑文字，输入法组字期间暂停。
Host 的 `POST /api/draft-glossary` 按会话解析词库（解析与退避边界见[可选的个人术语参考](#可选的个人术语参考)），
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

## 可选的个人术语参考

按[产品设计](../DESIGN.md#同一词库两种用途)，独立的口述润色插件在 Host 侧使用 Cordis `serial`。
只有用户明确开启参考术语后才请求，每次按当前会话取得一次只读快照。
调用方负责说明会交给哪个模型，并确认授权是否包括原话中没有出现的随附词。
选词本身不授权外发。

```ts
type Source = 'global' | 'workspace'
interface PersonalReferences {
  match(text: string): readonly { from: string, to: string, source: Source }[]
  readonly vocabulary: readonly { text: string, source: Source }[]
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'miorin/draft-glossary/personal-references'(
      sessionId: string, signal?: AbortSignal, workspaceId?: string,
    ): Promise<PersonalReferences | undefined>
    'miorin/draft-glossary/acronyms'(
      sessionId: string, signal?: AbortSignal, workspaceId?: string,
    ): Promise<{ readonly entries: readonly { readonly term: string, readonly source: string }[], readonly disabled: readonly string[] } | undefined>
  }
}

const refs = await ctx.serial('miorin/draft-glossary/personal-references', sessionId, signal, workspaceId)
const matches = refs?.match(transcript) ?? []
const vocabulary = refs?.vocabulary ?? []
```

`miorin/draft-glossary/acronyms` 与 `personal-references` 共用完全相同的会话归属与退避校验，
返回当前作用域合并后的只读缩写词表（基础库开启时汇聚 `@miorin/cs-ai-acronyms`、
基础词库投影与个人全局/工作区缩写及停用保护掩码；基础库关闭时仅汇聚个人层），
供口述润色链路在纯本地执行单字符缩写合并而不外发给模型。

`match` 在本机同步检查完整转写，不保存转写，不向管理路由传递文本。
它复用草稿的完整规则、边界和最长匹配，保留基础库、标准写法、停用项和跨层循环对原文的保护。
匹配完成后只取有修改建议的个人命中。同一规则多次命中仅保留第一次的原文和建议，不在建议上继续匹配。
`vocabulary` 与转写无关，只含实际可随附的标准写法。
两类结果都带来源，供调用方排序、去重和按预算取舍。

有会话时由 Host 判定工作区，附带的工作区 ID 必须与会话归属一致。
`workspaceRegistry` 未命中的会话须经 `sessionPersistence.stat` 确认为有效会话才回落到个人全局；在当前 DSH 中，
当前 Host 进程刚创建、尚未落盘的空白会话已受 `stat` 的进程内可见性契约覆盖。
两处均未命中（如未知、已关闭未落盘或跨进程尚未落盘的会话）时，原生校对与个人参考均保持保守退避（路由返回 `unavailable`、
参考返回空），不把归属不明的会话回退到全局层，避免绕过工作区排除、泄露全局随附词或把停用误写入全局。
独立编辑器用空 `sessionId` 和已注册的 `workspaceId`。
确认没有工作区时才省略独立编辑器的 `workspaceId`，与未加入工作区的有效会话一样只取个人全局。
归属未知时调用方跳过查询。插件停用、会话不可解析、工作区冲突、读取失败或取消时可以没有结果。
调用方仍应遵循自身的取消信号。

## 存储与管理

插件独占 `qwen3_glossary` v1。
千问 `ab36704` 移交前与口述整理 `27e3cd0` 的全局对象、`workspaces` 表及两源或四源快照可原位使用。
切换前卸载或停用仍打开这个域的旧实现。打开时不重写记录，按来源取较新的内置或已下载版本。
手动更新只下载公开数据，整批验证后才提交。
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

完全访问权限下的 `draft_glossary` 工具使用相同的存储和版本检查。
先 `list`，再携带返回的 `version` 执行 `put`、`disable`、`remove`、`base`、`update` 或 `vocabulary`。
`remove` 删除本层定义并恢复继承，`base` 和 `update` 只支持全局。
仅按用户明确要求以 `vocabulary` 设置 `selected` 或 `excluded`，工具不修改输入框，也不能授权发送。
