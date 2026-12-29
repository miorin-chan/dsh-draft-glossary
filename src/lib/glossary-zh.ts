// Offline reviewed Chinese technical alias and mixed-script term helpers.
const ambiguous = new Set('神经网路 数据解构 数理结构 反向转播 围服务 达模型 过你和 西语言 狗语言 购语言 西佳佳 服务气 分布市'.split(' '))
const han = /^\p{Script=Han}+$/u

function check(ok: unknown): asserts ok {
  if (!ok) throw Object.assign(new Error('Invalid technical glossary'), { code: 'update' })
}

// Published phonetic spellings are reviewed with the plugin. Allow a snapshot
// to add only a one-character typo of a reviewed long Chinese term.
export function reviewedAliases(aliases: Record<string, string>, reviewed: Record<string, string>) {
  const targets = new Set(Object.values(reviewed))
  const approved = Object.entries(aliases).filter(([from, to]) => {
    if (Object.hasOwn(reviewed, from)) {
      check(reviewed[from] === to)
      return true
    }
    if (!targets.has(to) || !han.test(from) || !han.test(to) || ambiguous.has(from)) return false
    const chars = [...from], target = [...to]
    return chars.length >= 4 && chars.length === target.length && chars.filter((c, i) => c !== target[i]).length === 1
  })
  const words = Object.fromEntries(approved)
  check(approved.length >= 60 && approved.length <= 1000 && words['给特哈布'] === 'GitHub'
    && words['正则表答式'] === '正则表达式' && words['单元侧试'] === '单元测试')
  return words
}

// Restrict the catalogue to technical phrases. An isolated IP, Go, Mac or AI
// has insufficient context. Prefer the established spelling for shared names.
const prefixes = new Set(`AI IP ID Git SSH CPU Android HTTP SQL UI IDE GPU Mac API JSON TypeScript Node Windows SDK
  Web Linux Java VPN macOS Docker Python DNS BIOS NFC SSD USB HTML HTTPS MAC IT Win GUI PC iOS UX Bluetooth V8 HDMI
  RGB PNG RAM ROM PDF URL XML CSS GitHub UEFI PIN OTP SVG AVL NoSQL DDoS FTP JPEG GIF IoT LAN WAN TCP UDP HDD ASCII
  HDR VGA APK ARM CLI VM OCR SVN Chromium Chrome LoongArch`.split(/\s+/))
const keyboard = /^(?:Alt|Tab|CapsLock|Home|Space|End|Shift|Ctrl|Option|Enter|Return|Backspace|Delete|Control|Cmd|Command|Esc|Fn|Eject)键$/u
const exceptions = new Set(['C语言', 'Go语言', 'C盘', 'U盘', 'B站'])
const excluded = new Set(['AI垃圾', 'AI短剧', 'HTML代码'])

export function mixedName(name: unknown) {
  if (typeof name !== 'string' || excluded.has(name)) return false
  const prefix = /^([A-Za-z][A-Za-z0-9]{1,19})\p{Script=Han}{1,8}$/u.exec(name)?.[1]
  return (prefix !== undefined && prefixes.has(prefix)) || keyboard.test(name) || exceptions.has(name)
}
