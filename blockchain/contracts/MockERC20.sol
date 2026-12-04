// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title NEXORA test token
/// @notice ERC-20 for local and Polygon Amoy testing only. It has no value.
///         Deployment reverts on any chain other than a local Hardhat chain
///         (31337 / 1337) or Polygon Amoy (80002), and only the owner can
///         mint, in bounded amounts.
contract MockERC20 is ERC20, Ownable {
    uint256 public constant LOCAL_CHAIN_ID = 31337;
    uint256 public constant LOCAL_ALT_CHAIN_ID = 1337;
    uint256 public constant AMOY_CHAIN_ID = 80002;

    /// @notice Largest amount mintable per call, in whole tokens.
    uint256 public constant MAX_MINT_WHOLE_TOKENS = 1_000_000_000;

    uint8 private immutable _decimals;

    error UnsupportedChain(uint256 chainId);
    error InvalidDecimals(uint8 decimals);
    error InvalidRecipient();
    error InvalidMintAmount(uint256 amount, uint256 max);

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 initialSupply, address owner_)
        ERC20(name_, symbol_)
        Ownable(owner_)
    {
        if (!isTestChain(block.chainid)) revert UnsupportedChain(block.chainid);
        if (decimals_ > 18) revert InvalidDecimals(decimals_);
        _decimals = decimals_;
        if (initialSupply > 0) _mintBounded(owner_, initialSupply);
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    /// @notice Mints test tokens to a test account.
    function mint(address to, uint256 amount) external onlyOwner {
        _mintBounded(to, amount);
    }

    function maxMintPerCall() public view returns (uint256) {
        return MAX_MINT_WHOLE_TOKENS * 10 ** _decimals;
    }

    function isTestChain(uint256 chainId) public pure returns (bool) {
        return chainId == LOCAL_CHAIN_ID || chainId == LOCAL_ALT_CHAIN_ID || chainId == AMOY_CHAIN_ID;
    }

    function _mintBounded(address to, uint256 amount) private {
        if (to == address(0)) revert InvalidRecipient();
        uint256 max = maxMintPerCall();
        if (amount == 0 || amount > max) revert InvalidMintAmount(amount, max);
        _mint(to, amount);
    }
}
