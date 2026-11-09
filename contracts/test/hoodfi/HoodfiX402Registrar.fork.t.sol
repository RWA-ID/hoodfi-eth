// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test, console2} from "forge-std/Test.sol";

import {HoodfiX402Registrar} from "src/hoodfi/HoodfiX402Registrar.sol";

interface IUsdg {
    function balanceOf(address) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

interface IRegistryView {
    function ownerOf(uint256) external view returns (address);
    function addr(bytes32) external view returns (address);
    function addr(bytes32, uint256) external view returns (bytes memory);
    function registrars(address) external view returns (bool);
    function baseNode() external view returns (bytes32);
}

/// @notice Forks LIVE Robinhood Chain: deploys HoodfiX402Registrar against the live registrar
///         and real USDG, and buys a name with a real EIP-3009 signature. Proves the USDG
///         domain/typehash match and measures gas. Nothing is broadcast.
///         Skipped cleanly when ROBINHOOD_RPC_URL is unset.
contract HoodfiX402RegistrarForkTest is Test {
    address constant REGISTRAR = 0x56be5565acc823f4195c2cf3b9046C083633209a;
    address constant REGISTRY = 0xf2bABA012244bdD7445129597350054E1B3aEe5C;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant HOODFI_SAFE = 0x837Fa2d033f1F7275452D780a5E54Eda903C1330;
    bytes32 constant TWA_TYPEHASH = keccak256(
        "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    HoodfiX402Registrar internal x402;
    bool internal forkEnabled;
    // Salted key: a deterministic test address can hold real dust on a fork.
    uint256 internal buyerKey = uint256(keccak256("hoodfi.x402.fork.buyer.2026-11-08"));
    address internal buyer;

    function setUp() public {
        string memory rpc = vm.envOr("ROBINHOOD_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        forkEnabled = true;
        vm.createSelectFork(rpc);
        buyer = vm.addr(buyerKey);
        x402 = new HoodfiX402Registrar(REGISTRAR, HOODFI_SAFE);
        deal(USDG, buyer, 20e6);
    }

    function _label() internal view returns (string memory) {
        // Unique per fork block so a re-run never collides with a real registration.
        return string.concat("x402fork", vm.toString(block.number));
    }

    function test_Fork_BuyNameWithRealUsdgSignature() public {
        if (!forkEnabled) return;
        string memory label = _label();
        (uint256 price, uint8 status, bool available) = x402.quote(label);
        assertEq(status, 0, "label free on the live registry");
        assertTrue(available);
        assertEq(price, 3e6, "live 4+ char price");

        bytes32 nonce = keccak256(abi.encode(label, "nonce"));
        HoodfiX402Registrar.Authorization memory a = HoodfiX402Registrar.Authorization(
            buyer, price, block.timestamp - 1, block.timestamp + 600, nonce, 0, 0, 0
        );
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                IUsdg(USDG).DOMAIN_SEPARATOR(),
                keccak256(abi.encode(TWA_TYPEHASH, buyer, address(x402), price, a.validAfter, a.validBefore, nonce))
            )
        );
        (a.v, a.r, a.s) = vm.sign(buyerKey, digest);

        uint256 buyerBefore = IUsdg(USDG).balanceOf(buyer);
        uint256 gasBefore = gasleft();
        vm.prank(makeAddr("x402fi.facilitator.fork"));
        x402.registerWithAuthorization(label, a);
        uint256 gasUsed = gasBefore - gasleft();
        console2.log("registerWithAuthorization gas:", gasUsed);

        bytes32 node = keccak256(abi.encodePacked(IRegistryView(REGISTRY).baseNode(), keccak256(bytes(label))));
        assertEq(IRegistryView(REGISTRY).ownerOf(uint256(node)), buyer, "buyer owns the live NFT");
        assertEq(IRegistryView(REGISTRY).addr(node), buyer, "coinType 60 -> buyer");
        assertEq(
            keccak256(IRegistryView(REGISTRY).addr(node, x402.coinType())),
            keccak256(abi.encodePacked(buyer)),
            "Robinhood coinType -> buyer"
        );
        assertEq(buyerBefore - IUsdg(USDG).balanceOf(buyer), price, "charged exactly the price");
        assertEq(IUsdg(USDG).balanceOf(address(x402)), 0, "contract keeps nothing");
        assertTrue(IUsdg(USDG).authorizationState(buyer, nonce), "authorization consumed");
        assertFalse(IRegistryView(REGISTRY).registrars(address(x402)), "never a registrar");
        assertLt(gasUsed, 600_000, "gas sanity");
    }
}
