# 验证记录

所有词条、例句、工作区与会话均为临时构造样本，未访问真实模型、麦克风或个人配置。

## 单元与 Host 检查

`npm test` 覆盖 33 项常规测试。

- **文件源与缓存（`plan.json`）**：路径规范化（去掉 `.dsh/glossary-extract/plan.json` 后缀）、
  `mtimeMs:size` 热更新缓存、`allowCollision: true` 词条跳过自动大小写规则但保留为 `selected` 目标、
  `to: null` 规则屏蔽，以及非法短中文同音别名、未登记随附词、非法 `pinned` 字段的拒收校验。
- **配置与作用域**：Host `Config`（`baseEnabled` 与 `paths`）仅读取已加入目录；
  非当前目录之间同名冲突自动留空并剥离 `pinned` 标记；当前会话所属工作区若在 `paths` 中，
  其规则覆盖基础词库与其他目录，并激活自身的 `selected`（最多 8 个）与 `pinned` 固定句（最多 2 条）。
  未知会话或归属冲突按不可用拒绝。
- **共享改写与本地校对**：显式词条与分写缩写同时扫描原文，「打开 A P I 设置，
  查看 A P I」中显式别名占第一处，仅第二处建议合并。
  原样、停用与循环短语保护自身范围；引用芯片、表情与跨行文本的 UTF-16 坐标保持准确；草稿变化时拒绝套用旧选择；
  忽略记录随前后缀追踪单处出现。
- **悬浮建议**测试在聊天滚动区内挂载输入卡片，分别核对等待计时器、已显示的卡片与操作按钮。
  验证草稿滚动、输入、按键、鼠标按下或移出、页面滚动和窗口尺寸变化均可取消等待或收起卡片。
- **设置面板与多语言**：八种语言共享键名与占位符；
  `WorkspacePanel` 通过绑定 `this` 的 `ConfigForm` 方法读写 `baseEnabled` 与 `paths`，
  推荐工作区中已有 `plan.json` 的排在前面、缺失数据的禁点，支持手动校验加入与移除缺失目录。
- **跨插件 Cordis 集成**：在 `dsh-dictation-refine` 的 `test/glossary-integration.test.mts` 中挂载双方 Host 构建，
  核对 `miorin/glossary/resolve` 按同一作用域提供缩写、个人命中、`selected` 随附词与固定/动态例句，
  卸载或未注册时回退到 `undefined`。

## 实机 Web 页面与详情页截图

在工作区构建插件与共享截图工具后，以下脚本在一次性 `DSH_HOME` 与临时工作区中运行：

```sh
node scripts/verify-web.mts
node scripts/verify-web.mts --dark
node scripts/verify-web.mts --english
node ../../packages/dsh-plugin-shots/dist/cli.js --prebuilt --write scripts/shots.mts
```

- **中文浅色**：工作区预置未加入的 `.dsh/glossary-extract/plan.json`（含 `Sideby` 规则），
  初始输入「检查 github 上的项目，再看 github 和 typescript。
  单元侧试」仅出现 4 处基础词库标记。覆盖悬停忽略第一处、批量应用两处大小写调整、编辑器撤销、弹窗逐项采用、
  `@github` 文件芯片前后应用与保留芯片、带表情和空行的粘贴替换；打开设置页在「推荐工作区」将当前工作区「加入」后，
  回到会话输入「检查 sideby 面板」立即触发 `sideby → Sideby`；关闭包级开关后不再显示标记或入口。
- **深色窄屏（`390 × 844`）**：核对四行预览、取消勾选一项后应用、原生撤销与设置页渲染。
- **英文页面**：核对预览弹窗、`Base glossary`、`1 rules · 1 examples` 推荐工作区卡片与 `Overview` 标签页。
- **详情页截图**：重拍中英文明暗四张截图，
  目视核对 `main-light.png` 与 `main-en-light.png` 仅保留「采用 / 忽略此次」（`Accept / Ignore once`），
  不再出现已移除的停用按钮。
- 三轮 `verify-web.mts` 均通过，控制台、页面异常与失败资源记录为空。

## 长会话中的悬浮建议

另在隔离会话中预置 50 条消息，输入「检查 github 上的项目」，鼠标停在 `github` 上。
聊天滚动区包含固定在底部的输入卡片。
单凭滚动容器包含编辑器，无法判断标记词是否移动。

- 悬停约 68 毫秒时，聊天区向上滚动 92 像素。
  建议在悬停约 300 毫秒时出现。
- 卡片显示后，聊天区先向下、再向上各滚动 92 像素。
  原卡片仍显示，草稿、焦点和输入框位置均未变化。
  另一次滚动后点击「采用」，草稿中的 `github` 改为 `GitHub`。
- 换用多行草稿，分别在等待期和显示后滚动输入框内的草稿 30 像素。
  前者取消显示，后者收起卡片。继续输入、按 Escape 和将鼠标移出输入框与卡片也能关闭建议。

### 自动复跑滚动对照

在工作区根目录运行以下命令。第一条构建插件并执行常规页面检查和长会话回归，第二条只跑长会话回归。

```sh
node tools/dsh-verify-web.mts dsh-draft-glossary
node tools/dsh-verify-web.mts dsh-draft-glossary/verify-scroll
```

[滚动回归脚本](../scripts/verify-scroll.mts)在一次性工作区预置消息，使用真实鼠标事件命中高亮词。
脚本从鼠标移入时计时，核对实际滚动距离、输入框位移、草稿、焦点和建议的打开次数。
聊天区双向滚动后还会检查卡片是否仍为原节点，并点击「采用」核对草稿内容。

多行草稿的等待期对照多做一步。草稿滚动 30 像素后，在 300 毫秒等待期结束前滚回原位，让标记词回到静止的鼠标下方。
如果滚动没有取消计时，建议就会出现。
这样可以排除标记词移开后未命中造成的误判。
