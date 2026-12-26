const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("link initialization teardown", () => {
  let pack;

  beforeEach(async () => {
    if (lumine.packages.getLoadedPackage("link"))
      await lumine.packages.unloadPackage("link", { serialize: false });
    pack = lumine.packages.loadPackage("link");
    if (pack.loadError) throw pack.loadError;
    pack.initializeForExternalUse("deserialization before activation");
    assert.equal(pack.mainInitialized, true);
    assert.equal(pack.mainActivationStarted, false);
  });

  afterEach(async () => {
    if (lumine.packages.getLoadedPackage("link"))
      await lumine.packages.unloadPackage("link", { serialize: false });
  });

  it("deactivates an initialized package without activating its UI", async () => {
    const scope = pack.lifecycleContext.subscriptions;
    await assert.doesNotReject(pack.deactivate());
    assert.equal(scope.disposed, true);
    assert.equal(pack.mainInitialized, false);
  });

  it("unloads an initialized package and releases its lifecycle scope", async () => {
    const scope = pack.lifecycleContext.subscriptions;
    await assert.doesNotReject(lumine.packages.unloadPackage("link", { serialize: false }));
    assert.equal(scope.disposed, true);
    assert.equal(lumine.packages.getLoadedPackage("link"), undefined);
  });
});
