# 远程桌面登录方式改造（feat/macos12，0.1.186-x3）

## 需求
1. 增加密码凭证支持
2. 增加公钥凭证支持（按「用已有 SSH 密钥登录」实现；主机公钥改为可选）
3. 去掉私钥凭证的强制要求（不再必须填主机公钥；SSH 别名模式保持不变）
4. 支持通过 Tailscale 网络连接（`100.x.y.z` 或 MagicDNS 名直接填在「主机」栏）

## 改动文件
| 文件 | 改动 |
|---|---|
| `server/remote-cua.ts` | `identity` 从单一形状改为 `RemoteCuaIdentity` 联合类型：`password`（`SSH_ASKPASS` + `SSH_ASKPASS_REQUIRE=force`，去掉 `BatchMode`，`PubkeyAuthentication=no`）和 `key`（`-i` + `IdentitiesOnly`，`BatchMode=yes`）。两种模式都把凭证写进 `mkdtemp` 私有目录（0600），`stop()` 时删除。`hostKey` 可选：填了就写临时 `known_hosts` 并 `StrictHostKeyChecking=yes`；不填则用服务器 `~/.ssh/known_hosts`。 |
| `server/remote-desktop-profiles.ts` | `cua` schema 新增 `auth: "alias" \| "password" \| "key"`、`password`；`hostKey` 改为可选。新增 `cuaAuthOf()`（旧数据无 `auth` 时按有无 `privateKey` 推断为 `key`/`alias`）和 `cuaIdentity()`（把保存的 profile 转成连接凭证）。`save()` 在 host/port/username/auth 任一变化时丢弃旧凭证，防止密码或密钥跟着账号漂移。密码和 VNC 一样走 `encryptBrowserState` 加密存储。summary 新增 `auth`、`passwordConfigured`。**存储时只有密码模式写入 `auth`**，别名和私钥模式不写（见下节）。 |
| `server/host/remote-desktops.ts` | 新增 `savedCuaConfig()`：有 identity 的 profile 自己连，没有的走服务器 ssh 配置（和部署配置的行为一致）。`target()` 改用它。 |
| `server/remote-cua.test.ts` | 新增 4 个用例：密码模式（无 BatchMode、密码不在命令行和 env 里、文件权限、known_hosts 内容）、密钥模式（BatchMode、`-i` 文件权限）、别名模式、`stop()` 清理临时目录。 |
| `src/components/RemoteDesktopSettings.tsx` | 「使用 SSH 密钥」勾选框改为「登录方式」下拉：SSH 别名 / 密码 / SSH 密钥。密码模式显示用户名、端口、密码、主机公钥（可选）；密钥模式显示用户名、端口、私钥、主机公钥（可选）。编辑时已保存的密码/密钥不要求重填。 |
| `src/locales/en.json`、`src/locales/zh.json` | 新增 7 个翻译键：`remoteDesktop.auth`、`authAlias`、`authPassword`、`authKey`、`passwordHint`、`keyHint`、`hostKeyOptional`。其他语言缺键时回退英文。 |

## 存储格式与回滚
`remote-desktops.json.enc` 的 schema 是 `.strict()`：旧版本遇到不认识的键会整文件解析失败，`/api/config` 和 `/api/remote-desktops` 随之报错。所以 x3 保存 profile 时：

- **密码模式**：写入 `auth: "password"` + 加密的 `password`。x2 不认识这两个键。
- **别名 / 私钥模式**：不写 `auth`，x3 按「有 `privateKey` 即密钥，否则别名」推断，和写出来的效果完全一致。x2 能原样读取。

因此：

- 回滚到 x2 **之前**，如果在 x3 下保存过密码模式的 Mac，先在 x3 的远程桌面设置里删掉它（或把它的登录方式改成 SSH 别名），否则 x2 读不了整个 profile 文件。部署脚本的重启失败自动回滚不受影响：那时还没有任何 x3 保存的密码 profile。
- 其他数据（`bots.json`、`groups.json`、`routines.json`、消息库、数据格式标记）x3 没有改动写法。

## 验证命令
```sh
pnpm typecheck
pnpm vitest run remote-cua remote-desktop.e2e remote-desktop-panel.test src/locales data-format bot-patch-queue store-read-ratchet file-size-ratchet computer-selection
pnpm lint && pnpm i18n:check
pnpm build:server && pnpm exec vite build && node scripts/build-npm-package.mjs
node scripts/smoke-packaged-server.mjs
```

`src/components/remote-desktop-panel.focus.test.ts` 和 `remote-desktop-panel.open.test.ts` 不在门禁里：这两个 happy-dom 测试通过 `importOriginal()` 加载完整的真实 store，在本机（Node 22.21.1 + Vite 7.3.8）上于加载阶段报 `Cannot bundle built-in module "node:sqlite"`，在没有 x3 改动的 x2 代码树上同样失败。实际服务端包在 Node 24 下通过旧版数据升级、重启和回滚验证。

## 通过 Tailscale 网络连接

在「主机」栏填写目标 Mac 的 Tailscale 地址或 MagicDNS 名称，连接仍使用 OpenSSH。密码和私钥模式要求校验主机公钥。可在设置中填写公钥，或由连接发起方预先将公钥加入 `~/.ssh/known_hosts`。
