// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script, console2} from "forge-std/Script.sol";

import {HoodfiX402Registrar} from "src/hoodfi/HoodfiX402Registrar.sol";

interface IRegistryCheck {
    function registrars(address) external view returns (bool);
}

/// @notice Deploys HoodfiX402Registrar on Robinhood Chain, owned by the HoodFi Names Safe from
///         the constructor: the deployer never holds any power over it.
///
///   Dry run (no broadcast):
///     forge script scripts/DeployX402Registrar.s.sol --rpc-url $ROBINHOOD_RPC_URL
///   Deploy (Hector runs this):
///     forge script scripts/DeployX402Registrar.s.sol --rpc-url $ROBINHOOD_RPC_URL --broadcast --private-key <deployer>
///
/// Afterwards: NEVER call registry.addRegistrar() on it.
contract DeployX402Registrar is Script {
    address constant REGISTRAR = 0x56be5565acc823f4195c2cf3b9046C083633209a;
    address constant REGISTRY = 0xf2bABA012244bdD7445129597350054E1B3aEe5C;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    /// HoodFi Names Safe (2-of-3). Hector's choice for this contract's owner, 2026-11-08.
    address constant HOODFI_SAFE = 0x837Fa2d033f1F7275452D780a5E54Eda903C1330;

    function run() external returns (HoodfiX402Registrar x402) {
        require(block.chainid == 4663, "Robinhood Chain only");

        vm.startBroadcast();
        x402 = new HoodfiX402Registrar(REGISTRAR, HOODFI_SAFE);
        vm.stopBroadcast();

        // Post-deploy checks: fail the script loudly if anything is off.
        require(x402.owner() == HOODFI_SAFE, "owner must be the HoodFi Safe");
        require(address(x402.registrar()) == REGISTRAR, "registrar");
        require(address(x402.registry()) == REGISTRY, "registry");
        require(address(x402.usdg()) == USDG, "usdg");
        require(x402.coinType() == 2147488311, "coinType");
        require(!IRegistryCheck(REGISTRY).registrars(address(x402)), "must never be a registrar");

        console2.log("HoodfiX402Registrar:", address(x402));
        console2.log("owner (HoodFi Safe):", x402.owner());
    }
}
