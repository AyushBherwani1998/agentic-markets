// SPDX-License-Identifier: MIT
// Compiles Uniswap's PoolManager (pinned to solc 0.8.26) so tests can deploy it with
// deployCode("out/PoolManager.sol/PoolManager.json", ...) without importing it into 0.8.30 code.
pragma solidity 0.8.26;

import {PoolManager} from "v4-core/PoolManager.sol";
