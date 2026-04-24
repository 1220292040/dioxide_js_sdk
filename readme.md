# SDK Demo 运行说明

本文档说明 `sdk-demo` 目录下 JS 脚本的完整运行流程（`test0` 到 `test4`），以及每一步需要先改的参数。

## 1. 项目目标

该 Demo 主要演示以下链上流程：

1. 初始化跨链基础合约（`AuthMsg`、`SDPMsg` 等）
2. 部署业务合约（`AppContract`、`CrossTransfer`）
3. 绑定协议关系（业务合约 -> SDP）
4. 发送跨链消息（有序/无序）
5. 做跨链转账与事件查询

## 2. 目录与脚本

- `generate_key.js`：生成并保存统一测试账号到 `.diox-key.json`
- `test0-SetupCrosschain.js`：基础跨链环境搭建（mint / create dapp / deploy base contracts / 绑定协议）
- `test1-AppContractSetup.js`：部署 `AppContract` 并绑定 `SDPMsg`
- `test2-AppContractPassingMsg.js`：通过 `AppContract` 发送跨链消息并查询状态/区块中继
- `test3-TransferContractSetup.js`：部署 `CrossTransfer` 并绑定 `SDPMsg`
- `test4-CrossTransfer.js`：`faucet + crossTransfer` 流程与事件查询

## 3. 环境准备

在 `sdk-demo` 目录执行：

```bash
npm install
```

依赖：

- Node.js（建议 >= 18）
- `@dioxide-js/dioxjs-nkp`

## 4. 一次性初始化账号

执行：

```bash
node generate_key.js
```

会生成：

- `.diox-key.json`

说明：

- `test0`/`test2` 使用该文件读取私钥与地址。
- `test1`/`test3`/`test4` 中 `DioxAccount.from_key("...")` 会从环境变量 `DIOX_ADDRESS` 读取地址（你也可以直接改脚本中的地址字段）。

## 5. 运行前必须修改的参数

请先统一配置，否则会出现部署失败、权限不足、余额不足、调用目标错误等问题。

### 5.1 统一 dApp 名称

请确保以下脚本中的 `dapp_name` 指向同一个 dApp（建议统一改成例如 `CC_01`(没有被创建过的dApp名称)）：

- `test0-SetupCrosschain.js`
- `test1-AppContractSetup.js`
- `test2-AppContractPassingMsg.js`
- `test3-TransferContractSetup.js`
- `test4-CrossTransfer.js`

### 5.2 私钥与地址

- `test0` / `test2` / `test1` / `test3` / `test4`: 使用 `.diox-key.json`（无需再填私钥）

### 5.3 合约构造参数/跨链参数

- `test1`: `contracts` 里的 `_owner`
- `test3`: `contracts` 里的 `_owner`
- `test2`: `receiverDomain` / `receiver` / `message`
- `test4`: `receiverDomain` / `receiver` / `amount`

## 6. 推荐运行顺序

在 `sdk-demo` 目录按顺序执行：

```bash
node test0-SetupCrosschain.js
node test1-AppContractSetup.js
node test2-AppContractPassingMsg.js
node test3-TransferContractSetup.js
node test4-CrossTransfer.js
```

### Step A: 基础链路初始化（test0）

- 检查节点连接
- mint 测试币（已内置确认等待逻辑）
- create dapp（已内置确认与 relay 成功检查逻辑）
- 部署基础合约并绑定 `AuthMsg`/`SDPMsg`

### Step B: 部署 AppContract（test1）

- 部署 `AppContract.gcl`
- 调用 `setProtocol` 绑定 `SDPMsg`
- 打印合约状态与 `ContractVersionID`

### Step C: AppContract 发消息（test2）

- `sendUnorderedMsg()`
- `checkApp01Status()`
- 可选：`sendOrderedMsg1to2()`、`findEventInBlock()`、`getTxhashInfo()`

### Step D: 部署 CrossTransfer（test3）

- 部署 `CrossTransfer.gcl`
- 调用 `setProtocol` 绑定 `SDPMsg`
- 打印状态

### Step E: CrossTransfer 资金流（test4）

- `faucet()` 给地址注入余额
- `crossTransfer()` 发起跨链转账
- 查询前后 `balance` 与事件

## 7. 常见问题排查

### 7.1 `source code counts not equal to cargs counts`

`deploy_contracts` 中 `args.code.length` 必须等于 `args.cargs.length`。

### 7.2 `invalid argument` / `err:10002`

检查：

- 请求是否为 `POST`
- `privatekey` 是否为空
- JSON 是否合法（无尾逗号、字符串引号正确）

### 7.3 交易超时 `transaction timeout`

可能原因：

- 余额不足（先 mint）
- dApp/合约名不一致
- `receiverDomain` / `receiver` 参数错误
- 节点延迟导致确认慢

### 7.4 状态查询为空

检查 `scope` 与 `scope_key`：

- `global` 不需要 `scope_key`
- `address` 需要正确地址（通常是 `...:ed25519`）

## 8. 安全建议

- `.diox-key.json` 和私钥不要提交到仓库。
- 若私钥曾在日志/聊天中明文出现，建议立即更换。

