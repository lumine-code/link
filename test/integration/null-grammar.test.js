const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("link with no grammar", () => {
  let editor, main;
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
    main = (await lumine.packages.activatePackage(path.join(__dirname, "../.."))).mainModule;
    editor = await lumine.workspace.open();
    editor.setText("https://example.test/");
  });
  afterEach(() => editor?.destroy());

  it("skips syntax requests and retires an existing link action until resume", async (t) => {
    const grammar = lumine.grammars.grammarForScopeName("text.plain");
    editor.setGrammar(grammar);
    const request = main.captureRequest(editor);
    assert.equal(request.isCurrent(), true);
    editor.setGrammar(lumine.grammars.nullGrammar);
    assert.equal(request.isCurrent(), false);
    t.mock.method(main, "targetAtPosition", async () => {});
    await main.openLink({ target: editor.getElement() });
    await main.provideHyperclick().getSuggestionForWord(editor, "https", { start: [0, 0] });
    assert.equal(main.targetAtPosition.mock.callCount(), 0);
    editor.setGrammar(grammar);
    await main.openLink({ target: editor.getElement() });
    assert.ok(main.targetAtPosition.mock.callCount() > 0);
  });
});
