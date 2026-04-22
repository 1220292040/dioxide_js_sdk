#!/usr/bin/env node
/* eslint-disable no-console */

const fs = require("fs");
const path = require("path");
const { Web3, NET } = require("@dioxide-js/dioxjs-nkp");

const KEY_FILE = path.resolve(__dirname, ".diox-key.json");

async function main() {
  if (fs.existsSync(KEY_FILE)) {
    const keyObj = JSON.parse(fs.readFileSync(KEY_FILE, "utf8"));
    console.log("Key file already exists.");
    console.log(`Path: ${KEY_FILE}`);
    console.log(`Address: ${keyObj?.Address ?? keyObj?.address ?? "Unknown"}`);
    return;
  }

  const web3 = new Web3(NET.TEST);
  const keyObj = await web3.dx.generateKey();
  fs.writeFileSync(KEY_FILE, JSON.stringify(keyObj, null, 2), "utf8");

  console.log("Generated new key and saved.");
  console.log(`Path: ${KEY_FILE}`);
  console.log(`Address: ${keyObj?.Address ?? keyObj?.address ?? "Unknown"}`);
}

main().catch((err) => {
  console.error(`generate_key failed: ${err.message || err}`);
  process.exit(1);
});

