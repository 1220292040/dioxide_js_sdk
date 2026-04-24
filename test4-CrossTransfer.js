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

  _unwrap(resp) {
    return resp?.ret ?? resp ?? {};
  }

  _normalize_relay_hash(relayHash) {
    if (typeof relayHash !== "string") return relayHash;
    const idx = relayHash.lastIndexOf(":");
    if (idx === -1) return relayHash;
    const suffix = relayHash.slice(idx + 1);
    if (/^\d+$/.test(suffix)) return relayHash.slice(0, idx);
    return relayHash;
  }

  async get_transaction(hash) {
    try {
      return this._unwrap(await this.web3.dx.getTransactionByHash(hash));
    } catch (_err) {
      try {
        return this._unwrap(await this.web3.dx.transaction({ hash }));
      } catch (_err2) {
        return {};
      }
    }
  }

  is_tx_confirmed(tx) {
    const ret = this._unwrap(tx);
    return TXN_CONFIRMED_STATUS.has(ret?.ConfirmState);
  }

  async is_tx_confirmed_with_relays(tx) {
    const root = this._unwrap(tx);
    const queue = [root?.Hash];
    while (queue.length > 0) {
      const curHash = this._normalize_relay_hash(queue.shift());
      const curTx = await this.get_transaction(curHash);
      if (!this.is_tx_confirmed(curTx)) return false;
      const relays = curTx?.Invocation?.Relays || [];
      for (const relayHash of relays) queue.push(relayHash);
    }
    return true;
  }

  async wait_for_transaction_confirmed(txHash, timeout = DEFAULT_TIMEOUT_MS) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const tx = await this.get_transaction(txHash);
      if (await this.is_tx_confirmed_with_relays(tx)) return true;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    return false;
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
      global: "global",
      shard: "shard",
      address: "address",
    };
    const scopeName = scopeNameMap[scope] || "global";

    const req = {
      contract_with_scope: `${dappName}.${contractName}.${scopeName}`,
    };
    if (scopeName !== "global") {
      req.scope_key = addressOrNull;
    }

    try {
      const resp = await this.web3.dx.getContractState(
        req.contract_with_scope,
        req.scope_key,
      );
      return this._unwrap(resp);
    } catch (_err) {
      console.log(_err);
      return {};
    }
  }

  async get_all_relay_transactions(tx, detail = false) {
    const root = this._unwrap(tx);
    if (!(await this.is_tx_confirmed_with_relays(root))) return null;

    const queue = [root];
    const out = [];
    while (queue.length > 0) {
      const cur = queue.shift();
      const relays = cur?.Invocation?.Relays || [];
      for (const relayHashRaw of relays) {
        const relayHash = this._normalize_relay_hash(relayHashRaw);
        if (detail) {
          const relayTx = await this.get_transaction(relayHash);
          out.push(relayTx);
          queue.push(relayTx);
        } else {
          out.push(relayHashRaw);
          const relayTx = await this.get_transaction(relayHash);
          queue.push(relayTx);
        }
      }
    }
    return out;
  }

  async get_events_by_transaction(txHash) {
    const tx = await this.get_transaction(txHash);
    const relays = await this.get_all_relay_transactions(tx, true);
    const ret = [];
    for (const relay of relays || []) {
      if (String(relay?.Mode || "").includes("TMF_EXTERNAL")) {
        ret.push(relay);
      }
    }
    return ret;
  }
}

const client = new DioxClient();

const dapp_name = "Demo636";
const app_contract_name = "CrossTransfer";
const am_contract_name = "AuthMsg";

// TODO: 填入真实私钥
let invoker = null;

async function crossTransfer() {
  // receiveDomain: eth01
  // receiver: 0x000000000000000000000000000000000000007300d00014
  // message:123
  title_info(
    `test sending msg from dapp01(${dapp_name}):AppContract to dapp02:AppContract`,
  );

  const stateBefore = await client.get_contract_state(
    dapp_name,
    app_contract_name,
    Scope.Address,
    invoker?.Address,
  );
  const balanceBefore = stateBefore?.State?.balance;
  console.log(`[CrossTransfer balance before]balance:${balanceBefore}`);

  const txhash = await client.send_transaction(
    invoker,
    `${dapp_name}.${app_contract_name}.crossTransfer`,
    {
      receiverDomain: [101, 116, 104, 48, 49],
      receiver: [
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 115, 0, 208, 0, 1,
      ],
      amount: 123,
    },
    null,
    null,
    false,
    null,
    null,
    true,
    true,
  );
  console.log(`[CrossTransfer sendUnorderedMessage]txhash:${txhash}`);

  // check balance
  const stateAfter = await client.get_contract_state(
    dapp_name,
    app_contract_name,
    Scope.Address,
    invoker?.Address,
  );
  const balanceAfter = stateAfter?.State?.balance;
  console.log(`[CrossTransfer balance after]balance:${balanceAfter}`);

  const event = await client.get_events_by_transaction(txhash);
  title_info("parse event");
  console.log(event?.[0]?.Input);
}

async function faucet() {
  title_info("faucet to address");
  const tx = await client.send_transaction(
    invoker,
    `${dapp_name}.${app_contract_name}.faucet`,
    {},
    null,
    null,
    false,
    null,
    null,
    null,
    false,
  );
  console.log(`[FAUCET]txhash:${tx}`);
}

async function main() {
  invoker = await client.from_key("");
  await faucet();
  await crossTransfer();
}

main().catch((err) => {
  console.error(`Error: ${err.message || err}`);
  process.exit(1);
});
