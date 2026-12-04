// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice TEST ONLY. ERC-20 that, when armed, calls back into a target during
///         a transfer to prove the target's reentrancy protection. The inner
///         call's revert is bubbled up unchanged.
contract ReentrantERC20 is ERC20 {
    address public callbackTarget;
    bytes public payload;
    bool public armed;

    constructor() ERC20("Reentrant", "REE") {
        _mint(msg.sender, 1_000_000 ether);
    }

    function arm(address target_, bytes calldata payload_) external {
        callbackTarget = target_;
        payload = payload_;
        armed = true;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (armed && from != address(0)) {
            armed = false;
            (bool ok, bytes memory ret) = callbackTarget.call(payload);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}
