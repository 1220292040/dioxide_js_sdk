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
    const senderAddr = user?.Address;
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
    const scopeName =
      scopeNameMap[scope] || String(scope || "global").toLowerCase();

    const req = {
      contract_with_scope: `${dappName}.${contractName}.${scopeName}`,
    };
    if (scopeName !== "global") {
      req.scope_key = addressOrNull;
    }

    console.log('========', req.contract_with_scope,
      req.scope_key,)

    try {
      const resp = await this.web3.dx.getContractState(
        req.contract_with_scope,
        req.scope_key,
      );
      console.log('resp', resp)
      return this._unwrap(resp);
    } catch (_err) {
      console.log(_err)
      return {}
    }
  }

  async get_transaction_block_by_height(shardId, height) {
    try {
      const resp = await this.web3.dx.getTransactionBlockByHeight(
        shardId,
        height,
      );
      return this._unwrap(resp);
    } catch (_err) {
      try {
        const resp = await this.web3.dx.transactionBlock({
          query_type: 0,
          shard_index: shardId,
          height,
        });
        return this._unwrap(resp);
      } catch (_err2) {
        return {};
      }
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
const app_contract_name = "AppContract";
const sdp_contract_name = "SDPMsg";
const am_contract_name = "AuthMsg";

let invoker = null;

async function sendUnorderedMsg() {
  // receiveDomain: {dapp02_name}, message:112233
  // receiver:[need to modify]
  title_info(
    `test sending msg from dapp01(${dapp_name}):AppContract to dapp02:AppContract`,
  );

  let txhash_sendMsg = null;
  txhash_sendMsg = await client.send_transaction(
    invoker,
    `${dapp_name}.${app_contract_name}.sendUnorderedMessage`,
    {
      receiverDomain: [101, 116, 104, 48, 49],
      receiver: [
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 113, 80, 167, 143, 206, 77, 250, 68,
        69, 151, 145, 59, 233, 105, 247, 253, 86, 203, 207, 65,
      ],
      message: [49, 49, 50, 50, 51, 51],
    },
    null,
    null,
    false,
    null,
    null,
    true,
    false,
  );

  if (!txhash_sendMsg) {
    console.log("✗ sendUnorderedMessage failed");
    process.exit(1);
  }
  console.log(`[app sendUnorderedMessage]txhash:${txhash_sendMsg}`);
}

async function sendOrderedMsg1to2() {
  title_info(
    `test sending msg from dapp01(${dapp_name}):AppContract to dapp02:AppContract`,
  );

  let txhash_sendMsg = null;
  txhash_sendMsg = await client.send_transaction(
    invoker,
    `${dapp_name}.${app_contract_name}.sendMessage`,
    {
      // TODO: 按你的目标链配置修改
      receiverDomain: [],
      receiver: [],
      message: [],
    },
    null,
    null,
    false,
    null,
    null,
    null,
    false,
  );

  if (!txhash_sendMsg) {
    console.log("✗ sendOrderedMessage failed");
    process.exit(1);
  }
  console.log(`[app sendOrderedMessage]txhash:${txhash_sendMsg}`);
}

async function checkApp01Status() {
  console.log("app01 status");
  const state = await client.get_contract_state(
    dapp_name,
    app_contract_name,
    Scope.Global,
    null,
  );
  console.log(JSON.stringify(state, null, 4));
}

async function getTxhashInfo() {
  console.log("txhash:zhyrzndchvhb9p9yw2954yp6crjcqjk819gd9hqd9yeggbw7rszg");
  const tx = await client.get_transaction(
    "zhyrzndchvhb9p9yw2954yp6crjcqjk819gd9hqd9yeggbw7rszg",
  );
  // TODO: 如果返回对象有 to_dict，请按实际接口调整
  console.log(JSON.stringify(tx, null, 4));
}

// Event: SendAuthMessage
async function findEventInBlock() {
  // TODO: 填入真实 txhash
  const refHash = "";
  const tx = await client.get_transaction(refHash);
  const block_height = tx?.Height;

  for (let i = block_height - 1; i < block_height + 4; i += 1) {
    console.log(`[block height: ${i}]`);
    const tx_block = await client.get_transaction_block_by_height(65535, i);

    const dis_relay_count = tx_block?.DispatchedRelayTxnCount;
    if (dis_relay_count !== 0) {
      const dis_relay = tx_block?.Transactions?.DispatchedRelays || [];
      for (const j of dis_relay) {
        console.log(`[dis_relay: ${j}]`);
        const relayTx = await client.get_transaction(j);
        // TODO: 如果返回对象有 to_dict，请按实际接口调整
        console.log(JSON.stringify(relayTx, null, 4));
      }
    }

    const out_relay_count = tx_block?.OutboundRelayTxnCount;
    if (out_relay_count !== 0) {
      const out_relay = tx_block?.Transactions?.OutboundRelays || [];
      for (const j of out_relay) {
        console.log(`[out_relay: ${j}]`);
        const relayTx = await client.get_transaction(j);
        // TODO: 如果返回对象有 to_dict，请按实际接口调整
        console.log(JSON.stringify(relayTx, null, 4));
      }
    }
  }
}

function to_int_array_from_bytes(byteArr) {
  const intArr = [];
  for (const b of byteArr) {
    intArr.push(b & 0xff);
  }
  return intArr;
}

function getEthAppIntArray() {
  // TODO: 按你的实际地址修改
  const eth_app_64_hex_bytes = "";
  console.log(
    "eth_app_int_array: ",
    to_int_array_from_bytes(Buffer.from(eth_app_64_hex_bytes, "hex")),
  );
}

async function main() {
  invoker = await client.from_key();
  await sendUnorderedMsg();
  await checkApp01Status();
}

main().catch((err) => {
  console.error(`Error: ${err.message || err}`);
  process.exit(1);
});
