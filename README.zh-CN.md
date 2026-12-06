# memux

[English](README.md) · 简体中文

**换一个编程助手，继续用同一份项目记忆。**

在 Claude Code 里记下项目决策，换到 Codex 后继续查用。memux 把项目决策和个人偏好保存在本地 Markdown 文件里。接入的编程助手启动新会话时，会读到简短的记忆索引，需要时可以搜索具体内容。memux 无需后台服务或模型 API。

支持 **Claude Code、Codex CLI、Google Antigravity、Pi 和 OMP**。

[快速开始](#快速开始) · [支持的工具](#支持的工具) · [命令速查](#命令速查) · [恢复工具配置](#恢复工具配置)

![memux 封面，两个终端连接到同一份文档](assets/memux-cover.webp)

## 快速开始

### 1. 从源码安装

需要 Git 和 Node.js 20 或更高版本。

```sh
git clone https://github.com/runningZ1/memux.git
cd memux
npm ci
npm run build
npm link
memux --version
```

npm 上的同名 `memux` 包属于另一个项目。请使用上面的源码安装命令。

### 2. 保存和搜索项目记忆

在需要记录记忆的 Git 仓库目录运行以下命令。这个示例可以在接入编程助手之前独立运行。

```sh
memux init
memux save --scope project --topic architecture --summary "配置文件使用原子写入" --content "在目标目录下先写入临时文件，然后重命名替换目标文件。"
memux search "原子写入" --scope project
memux open --scope project
```

搜索结果会显示「配置文件使用原子写入」以及匹配的 Markdown 片段。`memux open` 会打印当前项目的记忆目录，其中的 `topics/architecture.md` 保存这条决策。

### 3. 接入编程助手

如果已安装 Claude Code 和 Codex，可以先预览配置变更，再接入并检查。`takeover` 会先备份涉及的文件，再更新工具的指令、启动钩子及相应的记忆设置。使用其他工具时，把命令里的标识换成[支持的工具](#支持的工具)所列的标识。

```sh
memux takeover claude codex --dry-run
memux takeover claude codex
memux doctor
```

在同一个仓库目录启动新的编程助手会话，问「这个项目应该怎么更新配置文件？」预期回答是先在目标目录写入临时文件，再重命名替换目标文件。如果 Codex 提示使用 `/hooks` 信任启动钩子，信任后再启动新会话。

## 记忆如何共享

| 范围 | 适合记录 | 使用方式 |
| --- | --- | --- |
| `global` | 写作偏好、常用命令、跨项目约定 | 所有项目可用 |
| `project` | 架构决策、项目约定、排查记录 | 当前项目可用 |

两种范围都用 `MEMORY.md` 保存索引，用 `topics/*.md` 保存详细内容。项目通常按 Git `origin` 地址识别。共享同一 `origin` 的 Git 工作树使用同一份项目记忆。没有 `origin` 时按项目的实际路径识别。默认存储目录是 `~/.memux`，可通过 `MEMUX_HOME` 指定其他绝对路径。

会话启动时，钩子或扩展读取记忆索引。编程助手可以用 `memux search` 检索详细内容，再用 `memux save` 保存新的决策。

## 支持的工具

| 工具 | 命令标识 | 启动时如何读取 |
| --- | --- | --- |
| Claude Code | `claude` | `settings.json` 中的 `SessionStart` 钩子 |
| Codex CLI | `codex` | `hooks.json` 中的 `SessionStart` 钩子 |
| Google Antigravity | `antigravity` | Antigravity 和 Gemini CLI 各自的 `SessionStart` 钩子 |
| Pi | `pi` | TypeScript 扩展 |
| OMP | `omp` | TypeScript 扩展 |

各工具的配置文件、原生记忆设置和导入规则见[英文配置参考](README.md#supported-hosts)。

## 命令速查

| 命令 | 用途 |
| --- | --- |
| `memux init` | 初始化存储目录、记忆索引和共享技能 |
| `memux takeover <工具> --dry-run` | 预览接入变更 |
| `memux import <工具> --dry-run` | 预览从工具原生记忆导入的内容和归属 |
| `memux save --help` | 查看保存记忆所需的范围、主题、摘要与正文参数 |
| `memux search "查询词"` | 搜索中英文记忆 |
| `memux context --brief` | 读取全局和当前项目的记忆索引 |
| `memux open --scope project` | 打印项目记忆目录 |
| `memux status` | 查看当前项目、已接入工具及记忆数量 |
| `memux doctor` | 检查存储和工具配置 |
| `memux prune --scope project` | 列出值得检查的过期或重复主题 |
| `memux eject <工具>` | 从备份恢复工具配置 |

原生记忆导入会按内容去重。保存和导入都会检查凭据等敏感内容，默认阻止写入命中的内容。可用 `--redact` 在写入前替换命中的值。完整选项和退出码见[英文命令参考](README.md#commands)。

## 恢复工具配置

```sh
memux eject claude codex --dry-run
memux eject claude codex
```

memux 根据接入前的快照恢复原始文件，并移除接入时创建的相应文件。已保存的 Markdown 记忆仍可通过 memux 查阅。需要恢复所有已接入工具时，可以使用 `memux eject --all`。

## 问题反馈

遇到配置问题时，可运行 `memux doctor` 查看诊断信息，也可以在 [GitHub Issues](https://github.com/runningZ1/memux/issues) 提交问题或功能建议。

项目使用 [MIT 许可证](LICENSE)。
