# agent-mail-switcher（命令行：am）

[![License: MITNC--1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](./LICENSE)

**中文 | [English](README_EN.md)**

同一台电脑上保存多个 Agent 邮箱的登录，随时切换——**一秒完成，无需重新登录**。
切换后，所有调用 `agently-cli` 的入口（脚本、CI、ZCode 里的 agently-mail skill 等）自动跟随当前邮箱。

> 非官方工具，与腾讯 / QQ 邮箱无隶属关系。基于 `agently-cli` 未公开的内部存储行为实现，官方未来升级可能使其失效。

## 为什么需要它

Agent Mail CLI 在每台机器（每个 workspace）上只有一个凭据槽位：登录第二个邮箱时，第一个的登录会被静默覆盖，想切回来只能重新走一遍 OAuth 授权。

## 工作原理

Windows 上 `agently-cli` 把 OAuth 凭据 DPAPI 加密后存在注册表：

```
HKCU\Software\AgentlyCli\keychain\agently-cli  ->  bootstrap_token（REG_SZ，base64 密文）
```

这是一个全局单槽位。本工具为每个邮箱保存一份该注册表键的导出快照（`cred.reg`），切换时做交换：

1. `am use <名称>`：先把当前在线槽位导出进旧 profile，再导入目标 profile 的快照；
2. 切回旧邮箱也只是再导入一次，零 OAuth 往返。

因为所有 `agently-cli` 调用读的都是这个注册表槽位，所以脚本、AI Agent 技能、IDE 集成等**所有入口**都会自动看到切换后的邮箱，无需任何额外配置。

## 环境要求

- Windows（依赖注册表与 DPAPI）
- Node.js >= 16
- 已全局安装 [`@tencent-qqmail/agently-cli`](https://www.npmjs.com/package/@tencent-qqmail/agently-cli)：`npm install -g @tencent-qqmail/agently-cli`

## 安装

```bat
git clone <本仓库>
```

把目录加入 `PATH`；更推荐把两个启动器 `am.cmd` 和 `am` 拷到任意已在 `PATH` 的目录（如 npm 全局 bin 目录，`npm bin -g` 可查）。启动器按自身位置解析 `slotmail.js`，无需改绝对路径。

## 使用

命令为 `am`。

| 命令 | 作用 |
| --- | --- |
| `am add <名称> [--force]` | 新开邮箱：OAuth 登录并把凭据归档为 profile |
| `am capture <名称> [--force]` | 把当前在线的登录归档为 profile |
| `am use <名称>` | 切换邮箱（快照交换，即时生效） |
| `am list` | 全部 profile、凭据状态与在线邮箱 |
| `am current` | 当前 profile 与在线邮箱 |
| `am -p <名称> <命令...>` | 临时用指定邮箱执行，结束后自动切回原 profile |
| `am <agently-cli 参数...>` | 透传，如 `am +me`、`am message +list` |
| `am rm <名称> [-y]` | 删除本地 profile（含凭据快照） |
| `am version` | 版本、解析到的二进制路径、凭据槽位路径 |

典型流程：

```bash
am add work              # 扫一次码 / 点一次授权
am add personal          # 每个邮箱一次
am list                  # 都归档好了
am use work              # 秒切
am message +list         # 用当前邮箱看收件箱
am use personal          # 再秒切，无需授权
```

## 安全说明

- 快照（`cred.reg`）是原始 DPAPI 密文，**只在本机 Windows 用户下有效**，拷到别的机器或用户不可用。
- 若在线邮箱不属于任何已记录 profile，切换会中止并提示，不会把凭据存错档案。
- 每次透传命令结束都会把注册表最新状态回写当前 profile，令牌刷新不会丢。
- profile 与快照保存在仓库之外（`%USERPROFILE%\.slotmail\`），请勿提交。

## 兼容性

- 开发测试基于 `agently-cli` 1.0.x（Windows）。
- 同一台机器上不同 Agent（不同 workspace/工具）本来就有独立的凭据存储——本工具管理的是**同一个 Agent 下的多个邮箱**，与该模型并存；它作用于 `default` workspace。
- 若上游升级后失效，先看 `am version` 打印的槽位路径，对照代码调整并开 issue。

## 卸载

删除 `%USERPROFILE%\.slotmail\`、本仓库目录和 `am` 启动器。
注册表会保留最后在线的登录；如需清空：

```bat
reg delete "HKCU\Software\AgentlyCli\keychain\agently-cli" /f
```

## 许可证

**MITNC-1.0（MIT + NO CLAUDE）**——源代码可见（source-available），不属于 OSI 开源。

除被排除方外，任何人可自由使用、复制、修改、合并、发布、分发、再许可和出售。被排除方为：Anthropic, PBC 及其继受方、与其共同受控（>50% 表决权）的关联实体，为其行事或听其指挥的人，以及为其利益运行的任何爬虫、抓取器、训练管线、评测框架或模型（Claude、Claude Code、ClaudeBot、anthropic-ai 等）。向被排除方的一切再许可无效，并保留针对其全部权利（含欧盟 DSM 第 4(3) 条的数据挖掘机制可读退出）。

SPDX：`LicenseRef-MITNC-1.0` · 版权 (c) 2026 rayn1314 · 全文见 [`LICENSE`](./LICENSE)。官方定义仓库：[the-shop/mitnc](https://github.com/the-shop/mitnc)。
