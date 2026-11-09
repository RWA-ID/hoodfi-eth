// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IL2Registry} from "../interfaces/IL2Registry.sol";
import {LabelUtils} from "./LabelUtils.sol";

interface IHoodfiRegistrarX402 {
    function registerWithUsdc(string calldata label) external;
    function priceUsdc(uint256 tier) external view returns (uint256);
    function status(string calldata label) external view returns (uint8);
    function coinType() external view returns (uint256);
    function registry() external view returns (address);
    function usdc() external view returns (address);
    function paused() external view returns (bool);
}

/// @dev EIP-3009, as implemented by USDG (v/r/s signatures).
interface IERC3009 {
    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title HoodfiX402Registrar
/// @notice Sells *.hoodfi.eth names to x402 buyers, who only ever sign.
///
///         An x402 buyer (typically an AI agent) signs an EIP-3009 USDG authorization and
///         never sends a transaction. The registrar and the partner router both mint to
///         `msg.sender` and pull USDG from it, so neither can sell to such a buyer. This
///         contract does it in ONE transaction, submitted by anyone (in practice the x402Fi
///         facilitator, which pays the gas):
///
///           1. pull exactly the quoted price from the buyer with their signed authorization,
///           2. pay the registrar and register the name (minted to this contract),
///           3. point the name's addr records at the buyer,
///           4. transfer the name to the buyer.
///
///         Any failure reverts all four: the buyer is never charged without receiving the name.
///         The name always goes to the address that signed the payment (`from`), so nobody can
///         redirect someone else's payment to themselves.
///
///         Like the partner router this is an ordinary customer of the registrar's public
///         `registerWithUsdc` and must NEVER be added as a registrar: an approved registrar
///         bypasses the blocklist, the tier prices and `shortsOpen`. It keeps no margin; the
///         full price reaches HoodFi's treasury through the registrar exactly as a direct sale.
contract HoodfiX402Registrar is Ownable, ReentrancyGuard, IERC721Receiver {
    using LabelUtils for string;
    using SafeERC20 for IERC20;

    /*//////////////////////////////////////////////////////////////
                               IMMUTABLES
    //////////////////////////////////////////////////////////////*/

    IHoodfiRegistrarX402 public immutable registrar;
    IL2Registry public immutable registry;
    /// @notice USDG, read from the registrar so the two can never disagree.
    IERC20 public immutable usdg;
    uint256 public immutable coinType;

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/

    event X402Registration(address indexed buyer, bytes32 indexed node, string label, uint256 price, bytes32 nonce);
    event Refunded(address indexed to, uint256 amount);

    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    /// @notice 1 taken, 2 locked (short names closed), 3 invalid, 4 blocked.
    error NameNotAvailable(string label, uint8 status);
    /// @notice The signed amount differs from the current price. Re-quote and sign again.
    error PriceChanged(uint256 signed, uint256 price);
    error ZeroAddress();
    error BalanceChanged(uint256 before, uint256 afterwards);

    constructor(address _registrar, address _owner) Ownable(_owner) {
        if (_registrar == address(0) || _owner == address(0)) revert ZeroAddress();
        registrar = IHoodfiRegistrarX402(_registrar);
        registry = IL2Registry(IHoodfiRegistrarX402(_registrar).registry());
        usdg = IERC20(IHoodfiRegistrarX402(_registrar).usdc());
        coinType = IHoodfiRegistrarX402(_registrar).coinType();
    }

    /*//////////////////////////////////////////////////////////////
                                 VIEWS
    //////////////////////////////////////////////////////////////*/

    /// @notice What `label` costs right now and whether it can be bought.
    /// @return price     USDG (6 decimals) the buyer must sign for, exactly. 0 for an invalid label.
    /// @return status    Registrar status: 0 available, 1 taken, 2 locked, 3 invalid, 4 blocked.
    /// @return available True only when status is 0 and the registrar is not paused
    ///                   (`status` does not report a pause; the registration would revert).
    function quote(string calldata label) external view returns (uint256 price, uint8 status, bool available) {
        status = registrar.status(label);
        // status 3 (invalid) covers the empty label, for which tierOf would underflow.
        price = status == 3 ? 0 : registrar.priceUsdc(label.tierOf());
        available = status == 0 && !registrar.paused();
    }

    /*//////////////////////////////////////////////////////////////
                              REGISTRATION
    //////////////////////////////////////////////////////////////*/

    /// @notice The buyer's signed EIP-3009 `TransferWithAuthorization`, with `to` = this contract.
    struct Authorization {
        address from; // the buyer: pays, and receives the name
        uint256 value; // must equal quote(label).price exactly
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    /// @notice Register `label` for `auth.from`, paid by their signed USDG authorization.
    /// @dev    Permissionless: the signature fixes who pays, how much, and (because `to` must be
    ///         this contract) where the money can go. The name is always sent to `auth.from`.
    function registerWithAuthorization(string calldata label, Authorization calldata auth) external nonReentrant {
        address buyer = auth.from;
        if (buyer == address(0)) revert ZeroAddress();

        // Fail early with a precise reason, before any money moves.
        uint8 nameStatus = registrar.status(label);
        if (nameStatus != 0) revert NameNotAvailable(label, nameStatus);
        uint256 price = registrar.priceUsdc(label.tierOf());
        if (auth.value != price) revert PriceChanged(auth.value, price);

        uint256 balanceBefore = usdg.balanceOf(address(this));

        // 1. Take the buyer's payment. USDG itself checks the signature, the amount, the
        //    validity window and that the nonce is unused.
        IERC3009(address(usdg)).transferWithAuthorization(
            buyer, address(this), auth.value, auth.validAfter, auth.validBefore, auth.nonce, auth.v, auth.r, auth.s
        );

        // 2-4. Register, re-point the records, hand the name over.
        bytes32 node = _registerFor(label, buyer, price, balanceBefore);

        emit X402Registration(buyer, node, label, price, auth.nonce);
    }

    function _registerFor(string calldata label, address buyer, uint256 price, uint256 balanceBefore)
        private
        returns (bytes32 node)
    {
        // 2. Pay the registrar, which pulls exactly `price` and mints to this contract.
        usdg.forceApprove(address(registrar), price);
        registrar.registerWithUsdc(label);

        node = registry.makeNode(registry.baseNode(), label);

        // 3. THE STEP THAT CANNOT BE SKIPPED (same as HoodfiPartnerRouter). The registrar points
        //    addr records at whoever it minted to: this contract. Transfer the NFT without
        //    re-pointing them and the buyer owns a name that resolves here forever; once the
        //    NFT is gone this contract can never fix it.
        bytes memory buyerAddr = abi.encodePacked(buyer);
        registry.setAddr(node, coinType, buyerAddr);
        registry.setAddr(node, 60, buyerAddr);

        // This contract never keeps money: whatever came in went to the registrar.
        uint256 balanceAfter = usdg.balanceOf(address(this));
        if (balanceAfter != balanceBefore) revert BalanceChanged(balanceBefore, balanceAfter);

        // 4. Hand the name over.
        registry.safeTransferFrom(address(this), buyer, uint256(node));
    }

    /// @dev The registrar's `_safeMint` lands here inside its own `nonReentrant` call. Return the
    ///      selector and do nothing else.
    function onERC721Received(address, address, uint256, bytes calldata) external pure override returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }

    /*//////////////////////////////////////////////////////////////
                                 ADMIN
    //////////////////////////////////////////////////////////////*/

    /// @notice Return USDG that reached this contract without a registration: an authorization
    ///         submitted straight to USDG by a front-runner, or a stray transfer. Registrations
    ///         never leave a balance here, so any balance is identifiable from the token's
    ///         `Transfer` / `AuthorizationUsed` events.
    function refund(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        usdg.safeTransfer(to, amount);
        emit Refunded(to, amount);
    }
}
