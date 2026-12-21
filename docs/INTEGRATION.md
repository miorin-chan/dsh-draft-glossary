# 接入与数据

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
