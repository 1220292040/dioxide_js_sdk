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

const Scope = {
  Global: 0,
  shard: 1,
  Address: 2,
};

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

  async get_transaction(hash) {
    try {
      return await this.web3.dx.getTransactionByHash(hash);
    } catch (_err) {
      try {
        return await this.web3.dx.transaction({ hash });
      } catch (_err2) {
        return {};
      }
    }
  }

  _normalize_relay_hash(relayHash) {
    if (typeof relayHash !== "string") return relayHash;
    const idx = relayHash.lastIndexOf(":");
    if (idx === -1) return relayHash;
    const suffix = relayHash.slice(idx + 1);
    if (/^\d+$/.test(suffix)) return relayHash.slice(0, idx);
    return relayHash;
  }

  is_tx_confirmed(tx) {
    const ret = tx?.ret ?? tx;
    const confirmState = ret?.ConfirmState;
    return TXN_CONFIRMED_STATUS.has(confirmState);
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
      for (const relayHash of relays) queue.push(relayHash);
    }
    return true;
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

  async deploy_contracts({ dapp_name, delegator, contracts, compile_time }) {
    const codes = [];
    const cargs = [];

    const entries = Object.entries(contracts || {});
    if (entries.length === 0) {
      throw new Error("contracts parameter is required and cannot be empty");
    }

    for (const [contractPath, carg] of entries) {
      const normalizedPath = path.normalize(contractPath);
      const source = fs.readFileSync(normalizedPath, "utf8");
      codes.push(source);
      if (carg == null) cargs.push("");
      else cargs.push(JSON.stringify(carg));
    }

    // console.log('delegator', {
    //   code: codes,
    //   cargs,
    //   time: compile_time,
    // },)

    const resp = await this.web3.tx.sendWithSK({
      privatekey: delegator?.PrivateKey,
      function: "core.delegation.deploy_contracts",
      delegatee: `${dapp_name}:dapp`,
      args: {
        code: codes,
        cargs,
        time: compile_time,
      },
    });

    console.log('resp', resp)
    await this.wait_blocks_after_deploy(25);

    return resp?.Hash;
  }

  async get_contract_info(dappName, contractName) {
    return this.web3.dx.getContractInfo(`${dappName}.${contractName}`);
  }

  async send_transaction(
    user,
    func,
    args,
    tokens = null,
    isn = null,
    is_delegatee = false,
    delegatee = null,
    gas_price = null,
    gas_limit = null,
    is_sync = false,
    timeout = DEFAULT_TIMEOUT_MS,
  ) {
    const senderAddr = user?.Address || user?.address || "";
    const composeReq = {
      function: func,
      args,
      sender: senderAddr,
    };

    if (tokens) composeReq.tokens = tokens;
    if (isn !== null && isn !== undefined) composeReq.isn = isn;
    if (is_delegatee && delegatee) composeReq.delegatee = delegatee;
    if (gas_price !== null && gas_price !== undefined) {
      composeReq.gasprice = gas_price;
    }
    if (gas_limit !== null && gas_limit !== undefined) {
      composeReq.gaslimit = gas_limit;
    }

    const composeResp = await this.web3.tx.compose(composeReq);
    const signResp = await this.web3.tx.sign({
      sk: [user?.PrivateKey],
      txdata: composeResp.TxData,
    });
    const sendResp = await this.web3.tx.send({
      txdata: signResp.TxData,
    });

    const txHash = sendResp?.Hash;
    if (is_sync) {
      const ok = await this.wait_for_transaction_confirmed(txHash, timeout);
      if (!ok) throw new Error(`transaction timeout: ${txHash}`);
    }
    return txHash;
  }

  async get_contract_state(dappName, contractName, scope, addressOrNull) {
    const scopeNameMap = {
      [Scope.Global]: "global",
      [Scope.shard]: "shard",
      [Scope.Address]: "address",
    };
    const scopeName = scopeNameMap[scope] || "global";
    const req = {
      contract_with_scope: `${dappName}.${contractName}.${scopeName}`,
    };
    if (scopeName !== "global") {
      req.scope_key = addressOrNull;
    }

    try {
      return await this.web3.dx.getContractState(
        req?.contract_with_scope,
        req?.scope_key,
      );
    } catch (_err) {
      console.log(_err)
      return {};
    }
  }
}

async function main() {
  const client = new DioxClient();

  const dapp_name = "Demo636";
  const app_contract_name = "CrossTransfer";
  const sdp_contract_name = "SDPMsg";

  const deployer = await client.from_key("");

  title_info("deploy CrossTransfer contract 1 in CC_01");
  const contracts = {
    [path.join("CrossTransfer.gcl")]: {
      _owner: deployer?.Address,
    },
  };

  try {
    const deploy_tx_hash = await client.deploy_contracts({
      dapp_name,
      delegator: deployer,
      contracts,
      compile_time: 10,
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

  title_info("verify deployment");
  const app_contract_info = await client.get_contract_info(
    dapp_name,
    app_contract_name,
  );
  console.log(`[App in CC_01(${dapp_name})] contract info`);
  // 可选：打印详情
  // console.log(JSON.stringify(app_contract_info, null, 2));

  // setup App contract
  title_info("setup CrossTransfer contract");
  const sdp_contract_info = await client.get_contract_info(
    dapp_name,
    sdp_contract_name,
  );
  const sdp_cid = sdp_contract_info?.ContractVersionID;
  const sdp_address = `0x${BigInt(sdp_cid).toString(16).toUpperCase().padStart(16, "0")}:contract`;

  await client.send_transaction(
    deployer,
    `${dapp_name}.${app_contract_name}.setProtocol`,
    { _protocolContractId: sdp_cid, _protocolAddress: sdp_address },
    null,
    null,
    false,
    null,
    null,
    true,
    true,
  );

  console.log("app01 status");
  const state = await client.get_contract_state(
    dapp_name,
    app_contract_name,
    Scope.Global,
    null,
  );
  // TODO: 如果返回对象有 to_dict，请按实际接口调整
  console.log(JSON.stringify(state, null, 4));
}

main().catch((err) => {
  console.error(`Error: ${err.message || err}`);
  process.exit(1);
});
