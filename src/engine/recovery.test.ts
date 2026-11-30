import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { newRecoveryCode, recoveryWorks, withoutRecovery } from "./recovery.ts";
import { EMPTY_STATE } from "./state.ts";

describe("a recovery code", () => {
  it("is five groups of five letters and digits that can't be mistaken for one another, and the state keeps only its hash", () => {
    const { code, state } = newRecoveryCode(EMPTY_STATE);

    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){4}$/);
    assert.ok(state.recoveryHash !== undefined);
    assert.ok(!JSON.stringify(state).includes(code));
  });

  it("works as the owner may type it: in lower case, without dashes, with spaces", () => {
    const { code, state } = newRecoveryCode(EMPTY_STATE);

    assert.equal(recoveryWorks(state, code), true);
    assert.equal(recoveryWorks(state, code.toLowerCase()), true);
    assert.equal(recoveryWorks(state, code.replaceAll("-", "")), true);
    assert.equal(recoveryWorks(state, ` ${code.replaceAll("-", " ")} `), true);
  });

  it("stops the one before it working, and none works once it's spent or before one is made", () => {
    const first = newRecoveryCode(EMPTY_STATE);
    const second = newRecoveryCode(first.state);

    assert.equal(recoveryWorks(second.state, first.code), false);
    assert.equal(recoveryWorks(second.state, second.code), true);
    assert.equal(recoveryWorks(withoutRecovery(second.state), second.code), false);
    assert.equal(recoveryWorks(EMPTY_STATE, ""), false);
  });

  it("is different each time", () => {
    assert.notEqual(newRecoveryCode(EMPTY_STATE).code, newRecoveryCode(EMPTY_STATE).code);
  });
});
