#!/usr/bin/env node
/* eslint-disable no-console */

const path = require("path");
const fs = require("fs");
const { Web3, NET } = require("@dioxide-js/dioxjs-nkp");
const KEY_FILE = path.resolve(__dirname, ".diox-key.json");
const DEFAULT_TIMEOUT_MS = 60_000;
const TXN_CONFIRMED_STATUS = new Set([
  "TXN_ARCHIVED",
  "TXN_CONFIRMED",
  "TXN_FINALIZED",
]);

function title_info(title) {
  const line = "=".repeat(22);
  console.log(`\n${line} ${title} ${line}`);
}

class DioxClient {
  constructor() {
    this.web3 = new Web3(NET.TEST);
  }

  async from_key() {
    if (!fs.existsSync(KEY_FILE)) {
      throw new Error(
        `Missing key file: ${KEY_FILE}. Run: node generate_key.js`,
      );
    }
    const key = JSON.parse(fs.readFileSync(KEY_FILE, "utf8"));
    if (!key?.PrivateKey || !(key?.Address || key?.address)) {
      throw new Error(`Invalid key file content: ${KEY_FILE}`);
    }
    return key;
  }

  async get_overview() {
    // TODO: 使用 @dioxide-js/dioxjs-nkp 实现节点概览查询
    const overview = await this.web3.dx.overview();

    return overview;
  }

  async get_transaction(hash) {
    // 某些 SDK 版本使用对象参数，某些使用直接字符串参数
    try {
      return await this.web3.dx.getTransactionByHash(hash);
    } catch (_err) {
      return {};
    }
  }

  _normalize_relay_hash(relayHash) {
    if (typeof relayHash !== "string") return relayHash;
    const idx = relayHash.lastIndexOf(":");
    if (idx === -1) return relayHash;
    const suffix = relayHash.slice(idx + 1);
    if (/^\\d+$/.test(suffix)) return relayHash.slice(0, idx);
    return relayHash;
  }

  is_tx_confirmed(tx) {
    const ret = tx?.ret ?? tx;
    const confirmState = ret?.ConfirmState;
    return TXN_CONFIRMED_STATUS.has(confirmState);
  }

  is_tx_success(tx) {
    const ret = tx?.ret ?? tx;
    return ret?.Invocation?.Status === "IVKRET_SUCCESS";
  }

  async is_tx_confirmed_with_relays(tx) {
    const root = tx?.ret ?? tx;
    const queue = [root?.Hash];
    while (queue.length > 0) {
      const curHash = this._normalize_relay_hash(queue.shift());
      const curTxWrap = await this.get_transaction(curHash);
      const curTx = curTxWrap?.ret ?? curTxWrap;
      if (!this.is_tx_confirmed(curTx)) return false;
      const relays = curTx?.Invocation?.Relays || [];
      for (const relayHash of relays) {
        queue.push(relayHash);
      }
    }
    return true;
  }

  async is_tx_success_with_relays(tx) {
    const root = tx?.ret ?? tx;
    const queue = [root?.Hash];
    while (queue.length > 0) {
      const curHash = this._normalize_relay_hash(queue.shift());
      const curTxWrap = await this.get_transaction(curHash);
      const curTx = curTxWrap?.ret ?? curTxWrap;
      if (!this.is_tx_success(curTx)) return false;
      const relays = curTx?.Invocation?.Relays || [];
      for (const relayHash of relays) {
        queue.push(relayHash);
      }
    }
    return true;
  }

  async get_all_relay_transactions(tx, detail = false) {
    if (!(await this.is_tx_confirmed_with_relays(tx))) return null;
    const root = tx?.ret ?? tx;
    const queue = [root];
    const out = [];

    while (queue.length > 0) {
      const cur = queue.shift();
      const relays = cur?.Invocation?.Relays || [];
      for (const relayHashRaw of relays) {
        const relayHash = this._normalize_relay_hash(relayHashRaw);
        if (detail) {
          const relayTxWrap = await this.get_transaction(relayHash);
          const relayTx = relayTxWrap?.ret ?? relayTxWrap;
          out.push(relayTx);
          queue.push(relayTx);
        } else {
          out.push(relayHashRaw);
          const relayTxWrap = await this.get_transaction(relayHash);
          queue.push(relayTxWrap?.ret ?? relayTxWrap);
        }
      }
    }
    return out;
  }

  async wait_for_transaction_confirmed(txHash, timeout = DEFAULT_TIMEOUT_MS) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const txWrap = await this.get_transaction(txHash);
      const tx = txWrap?.ret ?? txWrap;
      if (await this.is_tx_confirmed_with_relays(tx)) return true;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    return false;
  }

  async get_committed_head_height() {
    try {
      const resp = await this.web3.dx.getCommittedHeadHeight();
      // console.log('============', resp)
      const ret = resp?.ret ?? resp ?? {};
      return Number(ret?.HeadHeight ?? ret?.headHeight ?? ret);
    } catch (_err) {
      console.log(_err)
    }
  }

  async wait_blocks_after_deploy(deltaBlocks = 25, pollMs = 3000) {
    const startHeight = await this.get_committed_head_height();
    while (true) {
      const curHeight = await this.get_committed_head_height();
      if (curHeight - startHeight >= deltaBlocks) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }

  async wait_for_dapp_deployed(txHash, timeout = DEFAULT_TIMEOUT_MS) {
    if (!(await this.wait_for_transaction_confirmed(txHash, timeout))) {
      return false;
    }
    const txWrap = await this.get_transaction(txHash);
    const tx = txWrap?.ret ?? txWrap;
    if (!(await this.is_tx_success_with_relays(tx))) {
      return false;
    }
    const relays = await this.get_all_relay_transactions(tx, true);
    for (const relay of relays || []) {
      if (relay?.Function === "core.coin.address.deposit") {
        return false;
      }
    }
    return true;
  }

  async mint_dio(deployer, amount, sync = true, timeout = DEFAULT_TIMEOUT_MS) {
    // TODO: 使用 @dioxide-js/dioxjs-nkp 实现 mint_dio
    const composeResp = await this.web3.tx.compose({
      function: "core.coin.mint",
      args: { Amount: amount },
      sender: deployer?.Address,
    });

    const signResp = await this.web3.tx.sign({
      sk: [deployer?.PrivateKey],
      txdata: composeResp.TxData,
    });

    const sendResp = await this.web3.tx.send({
      txdata: signResp.TxData,
    });

    console.log(JSON.stringify(sendResp));

    const txHash = sendResp?.Hash;
    if (sync) {
      const ok = await this.wait_for_transaction_confirmed(txHash, timeout);
      if (!ok) throw new Error(`mint timeout: ${txHash}`);
    }
    return txHash;
  }

  async create_dapp(
    deployer,
    dappName,
    deposit,
    sync = true,
    timeout = DEFAULT_TIMEOUT_MS,
  ) {
    // TODO: 使用 @dioxide-js/dioxjs-nkp 实现 create_dapp
    // 返回格式需与 Python 对齐：[result, ok]
    const composeResp = await this.web3.tx.compose({
      function: "core.delegation.create",
      args: { Type: 10, Name: dappName, Deposit: deposit },
      sender: deployer?.Address,
    });

    const signResp = await this.web3.tx.sign({
      sk: [deployer?.PrivateKey],
      txdata: composeResp.TxData,
    });

    const sendResp = await this.web3.tx.send({
      txdata: signResp.TxData,
    });

    const txHash = sendResp?.Hash;
    const ok = sync ? await this.wait_for_dapp_deployed(txHash, timeout) : null;
    return [txHash, ok];
  }

  async deploy_contracts({
    dapp_name,
    deployer,
    contracts,
    compile_time,
    mint_hash,
  }) {
    // TODO: 使用 @dioxide-js/dioxjs-nkp 实现 deploy_contracts
    // 返回 deploy tx hash
    const resp = await this.web3.tx.sendWithSK({
      privatekey: deployer?.PrivateKey,
      function: "core.delegation.deploy_contracts",
      delegatee: `${dapp_name}:dapp`,
      args: {
        code: contracts.code,
        cargs: contracts.cargs,
        time: compile_time,
      },
    });

    await this.wait_blocks_after_deploy(25);
    return resp?.Hash;
  }

  async get_contract_info(dappName, contractName) {
    // TODO: 使用 @dioxide-js/dioxjs-nkp 实现 get_contract_info
    const resp = await this.web3.dx.getContractInfo(
      `${dappName}.${contractName}`,
    );

    return resp;
  }

  async send_transaction(deployer, func, args, is_sync) {
    // TODO: 使用 @dioxide-js/dioxjs-nkp 实现 send_transaction
    const composeResp = await this.web3.tx.compose({
      function: func,
      args,
      sender: deployer?.Address,
    });

    const signResp = await this.web3.tx.sign({
      sk: [deployer?.PrivateKey],
      txdata: composeResp.TxData,
    });

    const sendResp = await this.web3.tx.send({
      txdata: signResp.TxData,
    });

    return sendResp;
  }
}

async function main() {
  const client = new DioxClient();

  title_info("check node connection");
  try {
    const overview = await client.get_overview();
    if (overview) {
      console.log("Connected to node");
      console.log(`Block height: ${overview.HeadHeight ?? "Unknown"}`);
    } else {
      process.exit(1);
    }
  } catch (e) {
    console.log(`Error: Cannot connect to Dioxide node - ${e.message || e}`);
    process.exit(1);
  }

  const dapp_name = "Demo636";

  // get the account which creates dapp01 and dapp02 to deploy app on them
  const deployer = await client.from_key();

  // create another account which will be the owner of app contract in dapp01 and dapp02
  title_info("create an account");
  const invoker = await client.from_key();

  // mint
  title_info("mint some tokens");
  await client.mint_dio(deployer, 10n ** 18n);
  // await new Promise((resolve) => setTimeout(resolve, 10_000));

  // create dapp
  title_info("create dapp");
  console.log(`Creating dapp: ${dapp_name}`);
  const [createTxHash, createOk] = await client.create_dapp(
    deployer,
    dapp_name,
    10n ** 12n,
  );

  if (createTxHash && createOk) {
    console.log(JSON.stringify({ txHash: createTxHash, ok: createOk }));
  } else {
    console.log("Failed to create dapp");
    process.exit(1);
  }

  // deploy base contracts
  title_info("deploy contracts");
  const dir_interfaces = path.resolve("./interfaces");
  const dir_lib = path.resolve("./lib");
  const contracts_dir = path.resolve(".");

  const contractFiles = [
    path.join(dir_interfaces, "IAuthMessage.gcl"),
    path.join(dir_interfaces, "IContractUsingSDP.gcl"),
    path.join(dir_interfaces, "ISDPMessage.gcl"),
    path.join(dir_interfaces, "ISubProtocol.gcl"),
    path.join(dir_lib, "am", "AMLib.gcl"),
    path.join(dir_lib, "sdp", "SDPLib.gcl"),
    path.join(dir_lib, "utils", "BytesToTypes.gcl"),
    path.join(dir_lib, "utils", "SizeOf.gcl"),
    path.join(dir_lib, "utils", "TLVUtils.gcl"),
    path.join(dir_lib, "utils", "TypesToBytes.gcl"),
    path.join(dir_lib, "utils", "Utils.gcl"),
    path.join(contracts_dir, "AuthMsg.gcl"),
    path.join(contracts_dir, "SDPMsg.gcl"),
  ];

  const contracts = contractFiles.map((filePath) =>
    fs.readFileSync(filePath, "utf8"),
  );
  const deployerAddress = deployer?.address ?? deployer?.Address;
  const invokerAddress = invoker?.address ?? invoker?.Address;
  if (!deployerAddress || !invokerAddress) {
    throw new Error(
      `invalid account address: deployer=${deployerAddress}, invoker=${invokerAddress}`,
    );
  }

  const cargs = Array(contracts.length).fill("");
  cargs[contracts.length - 2] = JSON.stringify({
    _owner: deployerAddress,
    _relayer: invokerAddress,
  });
  cargs[contracts.length - 1] = JSON.stringify({
    _owner: deployerAddress,
  });

  const contractsPayload = {
    code: contracts,
    cargs,
  };
  if (contractsPayload.code.length !== contractsPayload.cargs.length) {
    throw new Error(
      `code/cargs length mismatch: ${contractsPayload.code.length} vs ${contractsPayload.cargs.length}`,
    );
  }

  try {
    const deploy_tx_hash = await client.deploy_contracts({
      dapp_name,
      deployer,
      contracts: contractsPayload,
      compile_time: 20,
    });
    if (deploy_tx_hash) {
      console.log(`✓ Deploy transaction: ${deploy_tx_hash}`);
    } else {
      console.log("Deploy failed");
      process.exit(1);
    }
  } catch (e) {
    console.log(`Deploy error: ${e.message || e}`);
    process.exit(1);
  }

  const AuthMsg_contract_info = await client.get_contract_info(
    dapp_name,
    "AuthMsg",
  );
  const SDPMsg_contract_info = await client.get_contract_info(
    dapp_name,
    "SDPMsg",
  );

  title_info("check contract info");
  console.log(AuthMsg_contract_info);
  console.log(SDPMsg_contract_info);

  const am_contract_name = "AuthMsg";
  const sdp_contract_name = "SDPMsg";

  // setup SDP contract, bind AM contract
  title_info("setup SDP contract");
  const am_cid = AuthMsg_contract_info?.ContractVersionID;
  const am_address = `0x${BigInt(am_cid).toString(16).toUpperCase().padStart(16, "0")}:contract`;
  await client.send_transaction(
    deployer,
    `${dapp_name}.${sdp_contract_name}.setAmContract`,
    { _amContractId: am_cid, _amAddress: am_address },
    { is_sync: false },
  );
  console.log(`[SDP]Bind AM contract: ${am_address}`);

  title_info("regist dioxide domain");
  await client.send_transaction(
    deployer,
    `${dapp_name}.${sdp_contract_name}.setLocalDomain`,
    { domain: [100, 105, 111, 120, 48, 49] },
    { is_sync: false },
  );
  console.log(
    `[SDP]Regist dioxide domain: [100,105,111,120,48,49](${JSON.stringify([100, 105, 111, 120, 48, 49])})`,
  );

  // setup AM contract, bind SDP contract
  title_info("setup AM contract");
  const sdp_cid = SDPMsg_contract_info?.ContractVersionID;
  const sdp_address = `0x${BigInt(sdp_cid).toString(16).toUpperCase().padStart(16, "0")}:contract`;
  await client.send_transaction(
    deployer,
    `${dapp_name}.${am_contract_name}.setProtocol`,
    { protocolID: sdp_cid, protocolAddress: sdp_address, protocolType: 0 },
    { is_sync: false },
  );
  console.log(`[AM]Bind SDP contract: ${sdp_address}`);
}

main().catch((err) => {
  console.error(`Error: ${err.message || err}`);
  process.exit(1);
});
