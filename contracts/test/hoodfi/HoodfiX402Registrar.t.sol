// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";

import {L2Registry} from "src/L2Registry.sol";
import {L2RegistryFactory} from "src/L2RegistryFactory.sol";
import {HoodfiRegistrar} from "src/hoodfi/HoodfiRegistrar.sol";
import {HoodfiX402Registrar} from "src/hoodfi/HoodfiX402Registrar.sol";
import {MockUsdg3009} from "./mocks/MockUsdg3009.sol";

contract HoodfiX402RegistrarTest is Test {
    L2Registry public registry;
    HoodfiRegistrar public registrar;
    HoodfiX402Registrar public x402;
    MockUsdg3009 public usdg;

    address public admin = makeAddr("admin");
    address public safe = makeAddr("hoodfiSafe");
    address public treasury = makeAddr("treasury");
    address public facilitator = makeAddr("x402fiFacilitator");

    uint256 internal buyerKey = 0xB0B;
    address internal buyer;
    uint256 internal otherKey = 0xBAD;

    uint256[4] internal PRICES_WEI = [uint256(0.0082 ether), 0.0055 ether, 0.0027 ether, 0.0016 ether];

    function setUp() public {
        vm.warp(1_800_000_000);
        buyer = vm.addr(buyerKey);

        vm.startPrank(admin);
        L2RegistryFactory factory = new L2RegistryFactory(address(new L2Registry()));
        registry = L2Registry(factory.deployRegistry("hoodfi.eth"));
        registrar = new HoodfiRegistrar(address(registry), treasury, makeAddr("signer"), PRICES_WEI, admin);
        registry.addRegistrar(address(registrar));
        usdg = new MockUsdg3009();
        registrar.setUsdc(address(usdg));
        vm.stopPrank();

        x402 = new HoodfiX402Registrar(address(registrar), safe);
        usdg.mint(buyer, 100e6);
    }

    /*//////////////////////////////////////////////////////////////
                                HELPERS
    //////////////////////////////////////////////////////////////*/

    struct Auth {
        address from;
        address to;
        uint256 value;
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    function _sign(uint256 key, address from, address to, uint256 value, bytes32 nonce) internal view returns (Auth memory a) {
        a = Auth(from, to, value, block.timestamp - 1, block.timestamp + 600, nonce, 0, 0, 0);
        bytes32 structHash = keccak256(
            abi.encode(usdg.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdg.DOMAIN_SEPARATOR(), structHash));
        (a.v, a.r, a.s) = vm.sign(key, digest);
    }

    function _authFor(uint256 value, bytes32 nonce) internal view returns (Auth memory) {
        return _sign(buyerKey, buyer, address(x402), value, nonce);
    }

    function _toArg(Auth memory a) internal pure returns (HoodfiX402Registrar.Authorization memory) {
        return HoodfiX402Registrar.Authorization(a.from, a.value, a.validAfter, a.validBefore, a.nonce, a.v, a.r, a.s);
    }

    function _register(string memory label, Auth memory a) internal {
        vm.prank(facilitator);
        x402.registerWithAuthorization(label, _toArg(a));
    }

    function _node(string memory label) internal view returns (bytes32) {
        return keccak256(abi.encodePacked(registry.baseNode(), keccak256(bytes(label))));
    }

    /*//////////////////////////////////////////////////////////////
                               HAPPY PATH
    //////////////////////////////////////////////////////////////*/

    function test_NotARegistrar() public view {
        assertFalse(registry.registrars(address(x402)), "must never be a registrar");
    }

    function test_ImmutablesComeFromTheRegistrar() public view {
        assertEq(address(x402.usdg()), address(usdg));
        assertEq(address(x402.registry()), address(registry));
        assertEq(x402.coinType(), registrar.coinType());
        assertEq(x402.owner(), safe);
    }

    function test_Register_BuyerOwnsNamePaidOnceContractKeepsNothing() public {
        _register("agentname", _authFor(3e6, bytes32(uint256(1))));

        assertEq(registry.ownerOf(uint256(_node("agentname"))), buyer, "buyer owns the NFT");
        assertEq(usdg.balanceOf(buyer), 97e6, "buyer paid exactly $3");
        assertEq(usdg.balanceOf(treasury), 3e6, "HoodFi treasury got the full price");
        assertEq(usdg.balanceOf(address(x402)), 0, "contract keeps nothing");
        assertEq(usdg.balanceOf(facilitator), 0, "submitter gets nothing");
    }

    /// The step that cannot be skipped. Delete the two setAddr lines in the contract and this
    /// fails with the contract's own address in the records.
    function test_AddrRecordsPointAtBuyerNotContract() public {
        _register("agentname", _authFor(3e6, bytes32(uint256(1))));
        bytes32 node = _node("agentname");
        assertEq(registry.addr(node), buyer, "coinType 60");
        assertEq(keccak256(registry.addr(node, registrar.coinType())), keccak256(abi.encodePacked(buyer)), "chain coinType");
        assertTrue(registry.addr(node) != address(x402));
    }

    function test_Register_EveryTierAtItsPriceWhenShortsOpen() public {
        vm.prank(admin);
        registrar.openShorts();
        string[4] memory labels = ["a", "ab", "abc", "abcd"];
        uint256[4] memory prices = [uint256(15e6), 10e6, 5e6, 3e6];
        usdg.mint(buyer, 100e6);
        for (uint256 i; i < 4; i++) {
            (uint256 q,, bool ok) = x402.quote(labels[i]);
            assertEq(q, prices[i]);
            assertTrue(ok);
            _register(labels[i], _authFor(prices[i], bytes32(i + 10)));
            assertEq(registry.ownerOf(uint256(_node(labels[i]))), buyer);
        }
        assertEq(usdg.balanceOf(treasury), 33e6);
    }

    function test_AnySubmitter_NameStillGoesToSigner() public {
        Auth memory a = _authFor(3e6, bytes32(uint256(1)));
        vm.prank(makeAddr("randomRelayer"));
        x402.registerWithAuthorization("agentname", _toArg(a));
        assertEq(registry.ownerOf(uint256(_node("agentname"))), buyer);
    }

    /*//////////////////////////////////////////////////////////////
                    FAILURES: NOTHING MOVES, NAME UNTOUCHED
    //////////////////////////////////////////////////////////////*/

    function _assertNothingMoved() internal view {
        assertEq(usdg.balanceOf(buyer), 100e6, "buyer not charged");
        assertEq(usdg.balanceOf(address(x402)), 0);
        assertEq(usdg.balanceOf(treasury), 0);
    }

    function test_Revert_WrongValue() public {
        Auth memory a = _authFor(2e6, bytes32(uint256(1)));
        vm.expectRevert(abi.encodeWithSelector(HoodfiX402Registrar.PriceChanged.selector, 2e6, 3e6));
        _register("agentname", a);
        _assertNothingMoved();
    }

    function test_Revert_PriceChangedAfterSigning() public {
        Auth memory a = _authFor(3e6, bytes32(uint256(1)));
        vm.prank(admin);
        registrar.setPrices(PRICES_WEI, [uint256(15e6), 10e6, 5e6, 4e6]);
        vm.expectRevert(abi.encodeWithSelector(HoodfiX402Registrar.PriceChanged.selector, 3e6, 4e6));
        _register("agentname", a);
        _assertNothingMoved();
    }

    function test_Revert_NameTaken_BuyerNotCharged() public {
        _register("agentname", _authFor(3e6, bytes32(uint256(1))));
        Auth memory a = _sign(otherKey, vm.addr(otherKey), address(x402), 3e6, bytes32(uint256(2)));
        usdg.mint(vm.addr(otherKey), 3e6);
        vm.expectRevert(abi.encodeWithSelector(HoodfiX402Registrar.NameNotAvailable.selector, "agentname", uint8(1)));
        _register("agentname", a);
        assertEq(usdg.balanceOf(vm.addr(otherKey)), 3e6, "second buyer not charged");
    }

    function test_Revert_ShortNameLocked() public {
        Auth memory a = _authFor(10e6, bytes32(uint256(1))); // sign BEFORE expectRevert: it makes calls
        vm.expectRevert(abi.encodeWithSelector(HoodfiX402Registrar.NameNotAvailable.selector, "ab", uint8(2)));
        _register("ab", a);
        _assertNothingMoved();
    }

    function test_Revert_InvalidLabel() public {
        Auth memory a = _authFor(3e6, bytes32(uint256(1)));
        vm.expectRevert(abi.encodeWithSelector(HoodfiX402Registrar.NameNotAvailable.selector, "Bad.Name", uint8(3)));
        _register("Bad.Name", a);
        _assertNothingMoved();
    }

    function test_Revert_Blocklisted() public {
        bytes32[] memory h = new bytes32[](1);
        h[0] = keccak256(bytes("base"));
        vm.prank(admin);
        registrar.setBlocklist(h, true);
        Auth memory a = _authFor(3e6, bytes32(uint256(1)));
        vm.expectRevert(abi.encodeWithSelector(HoodfiX402Registrar.NameNotAvailable.selector, "base", uint8(4)));
        _register("base", a);
        _assertNothingMoved();
    }

    function test_Revert_Paused_AndQuoteSaysUnavailable() public {
        vm.prank(admin);
        registrar.setPaused(true);
        (,, bool ok) = x402.quote("agentname");
        assertFalse(ok, "quote must not offer a name the registrar would refuse");
        Auth memory a = _authFor(3e6, bytes32(uint256(1)));
        vm.expectRevert(HoodfiRegistrar.MintingPaused.selector);
        _register("agentname", a);
        _assertNothingMoved();
    }

    function test_Revert_SignatureBySomeoneElse() public {
        // Signed by `other` but claiming to be from `buyer`.
        Auth memory a = _sign(otherKey, buyer, address(x402), 3e6, bytes32(uint256(1)));
        vm.expectRevert(bytes("invalid signature"));
        _register("agentname", a);
        _assertNothingMoved();
    }

    function test_Revert_AuthorizationForAnotherRecipient() public {
        // Buyer authorized a payment to someone else; it cannot be redirected into a name.
        Auth memory a = _sign(buyerKey, buyer, makeAddr("someoneElse"), 3e6, bytes32(uint256(1)));
        vm.expectRevert(bytes("invalid signature"));
        _register("agentname", a);
        _assertNothingMoved();
    }

    function test_Revert_Expired() public {
        Auth memory a = _authFor(3e6, bytes32(uint256(1)));
        vm.warp(a.validBefore + 1);
        vm.expectRevert(bytes("authorization is expired"));
        _register("agentname", a);
        _assertNothingMoved();
    }

    function test_Revert_ReplayedNonce() public {
        Auth memory a = _authFor(3e6, bytes32(uint256(1)));
        _register("agentname", a);
        vm.expectRevert(); // name taken first; a fresh label with the same nonce must also fail:
        _register("agentname", a);
        Auth memory b = _authFor(3e6, bytes32(uint256(1)));
        vm.expectRevert(bytes("authorization is used"));
        _register("othername", b);
        assertEq(usdg.balanceOf(buyer), 97e6, "charged exactly once");
    }

    function test_Revert_ZeroBuyer() public {
        Auth memory a = _authFor(3e6, bytes32(uint256(1)));
        a.from = address(0);
        vm.expectRevert(HoodfiX402Registrar.ZeroAddress.selector);
        vm.prank(facilitator);
        x402.registerWithAuthorization("agentname", _toArg(a));
    }

    /*//////////////////////////////////////////////////////////////
                       FRONT-RUN AND REFUND
    //////////////////////////////////////////////////////////////*/

    /// Someone submits the buyer's authorization straight to USDG. The money lands here with
    /// no name; the registration then fails on the used nonce; the Safe refunds the buyer.
    function test_FrontRun_ThenRefundBySafeOnly() public {
        Auth memory a = _authFor(3e6, bytes32(uint256(1)));
        vm.prank(makeAddr("frontRunner"));
        usdg.transferWithAuthorization(a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce, a.v, a.r, a.s);
        assertEq(usdg.balanceOf(address(x402)), 3e6);

        vm.expectRevert(bytes("authorization is used"));
        _register("agentname", a);

        vm.prank(makeAddr("notSafe"));
        vm.expectRevert();
        x402.refund(buyer, 3e6);

        vm.prank(safe);
        x402.refund(buyer, 3e6);
        assertEq(usdg.balanceOf(buyer), 100e6, "buyer made whole");
        assertEq(usdg.balanceOf(address(x402)), 0);
    }

    /// A stray balance never blocks or leaks into later sales.
    function test_StrayBalanceDoesNotAffectSales() public {
        usdg.mint(address(x402), 5e6);
        _register("agentname", _authFor(3e6, bytes32(uint256(1))));
        assertEq(usdg.balanceOf(address(x402)), 5e6, "stray balance untouched");
        assertEq(usdg.balanceOf(treasury), 3e6);
    }

    function test_QuoteForInvalidAndEmptyLabels() public view {
        (uint256 p, uint8 st, bool ok) = x402.quote("");
        assertEq(p, 0);
        assertEq(st, 3);
        assertFalse(ok);
        (p, st, ok) = x402.quote("agentname");
        assertEq(p, 3e6);
        assertEq(st, 0);
        assertTrue(ok);
    }
}
