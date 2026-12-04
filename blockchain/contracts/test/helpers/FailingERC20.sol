// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice TEST ONLY. ERC-20 whose outgoing `transfer` can be switched to
///         return false without reverting (a non-reverting failure), to prove
///         the escrow's SafeERC20 usage rejects it and keeps state unchanged.
contract FailingERC20 is ERC20 {
    bool public failTransfers;

    constructor() ERC20("Failing", "FAIL") {
        _mint(msg.sender, 1_000_000 ether);
    }

    function setFailTransfers(bool fail) external {
        failTransfers = fail;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        if (failTransfers) return false;
        return super.transfer(to, value);
    }
}
