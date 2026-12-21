# 接入与数据

## 原生输入框

包名 `@miorin/dsh-draft-glossary`，组件 ID `dsh-draft-glossary`。
Web 客户端使用 `conversation.input.right` 与 `plugins.bundle.config`，不占用语音入口。
键入、粘贴和听写都由宿主写入草稿。插件订阅 `useInput`，在普通编辑状态下检查可编辑文字，输入法组字期间暂停。
Host 的 `POST /api/draft-glossary` 按会话解析词库，客户端编译词条并在本地匹配。
草稿不进入请求。

DSH `0.3.0-rc.4` 用两套 UTF-16 坐标表示引用。
`draft` 展开成剪贴板文字，`insertText` 把每个芯片计为一个位置。
插件只读当前输入栏的 `[data-composer-input]` 节点，按段核对展开文字，将引用和引文排除在匹配与替换之外。
通过 DOM Range 与 CSS Custom Highlight 标记原文，不插入节点，也不改写选区。
浏览器缺少高亮或悬停能力时仍可点计数按钮。无法核对投影、出现未知装饰节点或处于命令状态时跳过校对。
其他插件自建的编辑器没有自动接入。
宿主升级时应复核输入框标记、引用投影和插入坐标。

采用前重新检查会话归属、词库版本、草稿修订号和当前文字。
同一行普通文字合并为一次 `insertText`，跨行和跨芯片时从右向左分段插入，保留原生撤销记录。
多段编辑没有单一事务，某段被宿主拒绝时停止后续操作，已经写入的段落可用编辑器撤销。
忽略记录仅在当前输入栏内存中保留，按未变的前后缀追踪同一处写法。
清空草稿或卸载输入栏会清除记录。

## 可选的个人术语参考

在独立插件的 Host 侧使用 Cordis `serial`。只有用户明确开启参考术语后才请求，每次使用当前会话 ID。
调用方负责说明这些词条会随文本交给哪个模型。
以前的开关或词库存在本身都不代表用户同意外发。

```ts
declare module '@deepseek-ai/cordis' {
  interface Events {
    'miorin/draft-glossary/terms'(sessionId: string, signal?: AbortSignal): Promise<readonly { from: string, to: string }[] | undefined>
  }
}

const terms = await ctx.serial('miorin/draft-glossary/terms', sessionId, signal) ?? []
```

插件停用、会话不可解析、读取失败或取消时可以没有结果。
调用方仍应遵循自身的取消信号。每对原写法和首选写法都是用户数据。
读取结果只包含当前会话所用的有效个人词条，工作区同名覆盖全局，跳过基础库、停用项和跨层循环。
未加入工作区的有效会话只取个人全局。
接口不接受工作区路径，也不接收草稿。

## 存储与管理

插件独占 `qwen3_glossary` v1。
千问 `ab36704` 移交前与口述整理 `27e3cd0` 的全局对象、`workspaces` 表及两源或四源快照可原位使用。
切换前卸载或停用仍打开这个域的旧实现。打开时不重写记录，按来源取较新的内置或已下载版本。
手动更新只下载公开数据，整批验证后才提交。
来源和许可见[第三方声明](../THIRD-PARTY-NOTICES.md)。

`to: null` 遮盖继承项。停用本层自定义词条时可另存 `previous` 以恢复原值。
客户端管理与完全访问权限下的 `draft_glossary` 工具使用相同的版本检查。
工具先 `list`，再携带返回的 `version` 执行 `put`、`disable`、`remove`、`base` 或 `update`。
`remove` 删除本层定义并恢复继承，后两项只支持全局。
工具不会修改输入框。
