const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Range } = require("lumine");
const path = require("node:path");

describe("Link requests across asynchronous changes", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let main, editor, release;
  const target = () => ({
    range: [
      [0, 0],
      [0, 20],
    ],
    destination: "https://example.com/",
    markdown: false,
  });
  beforeEach(async (t) => {
    main = (await lumine.packages.activatePackage("link")).mainModule;
    editor = await lumine.workspace.open();
    editor.setText("https://example.com/");
    editor.setCursorBufferPosition([0, 2]);
    t.mock.method(main, "openTarget", async () => {});
  });
  afterEach(() => {
    release?.(null);
    editor.destroy();
  });
  it("cancels only the superseded hover while another lookup uses the same editor", async (t) => {
    const first = new AbortController();
    const second = new AbortController();
    const stale = Promise.withResolvers();
    const live = Promise.withResolvers();
    const analyses = [stale.promise, live.promise];
    const analyze = t.mock.method(editor, "analyzeSyntax", () => analyses.shift());
    const provider = main.provideHyperclick();
    const range = new Range([0, 8], [0, 15]);
    const lookup = (signal) => provider.getSuggestionForWord(editor, "example", range, { signal });
    const pending = lookup(first.signal);
    const sibling = lookup(second.signal);
    try {
      first.abort();
      assert.equal(analyze.mock.calls.at(0).arguments[3].signal.aborted, true);
      assert.equal(analyze.mock.calls.at(-1).arguments[3].signal.aborted, false);
      assert.equal(await pending, undefined);
      assert.equal(await lookup(first.signal), undefined);
      assert.equal(analyze.mock.callCount(), 2);
      live.resolve(target());
      const suggestion = await sibling;
      await suggestion.callback();
      assert.equal(main.openTarget.mock.callCount(), 1);
    } finally {
      stale.reject(new Error("Late syntax failure"));
      live.resolve(null);
    }
  });

  it("releases a hover when the link generation deactivates during analysis", async (t) => {
    const analysis = Promise.withResolvers();
    const analyze = t.mock.method(editor, "analyzeSyntax", () => analysis.promise);
    const lookup = main
      .provideHyperclick()
      .getSuggestionForWord(editor, "example", new Range([0, 8], [0, 15]), {
        signal: new AbortController().signal,
      });
    try {
      await lumine.packages.deactivatePackage("link");
      assert.equal(analyze.mock.calls.at(0).arguments[3].signal.aborted, true);
      assert.equal(await lookup, undefined);
    } finally {
      analysis.resolve(target());
    }
  });
  it("does not open an answer belonging to a deactivated generation", async (t) => {
    const analysis = new Promise((resolve) => {
      release = resolve;
    });
    t.mock.method(editor, "analyzeSyntax", () => analysis);
    const pending = main.openLink();
    await lumine.packages.deactivatePackage("link");
    release(target());
    await pending;
    assert.equal(main.openTarget.mock.callCount(), 0);
  });
  it("does not retry at an old coordinate after the buffer changes", async (t) => {
    const analyses = [
      new Promise((resolve) => {
        release = resolve;
      }),
      Promise.resolve(target()),
    ];
    const query = t.mock.method(editor, "analyzeSyntax", () => analyses.shift());
    const pending = main.openLink();
    editor.setText("different content");
    release(null);
    await pending;
    assert.equal(query.mock.callCount(), 1);
    assert.equal(main.openTarget.mock.callCount(), 0);
  });
  it("does not open a local target after ownership changes during its filesystem check", async (t) => {
    main.openTarget.mock.restore();
    const open = t.mock.method(lumine.workspace, "open", async () => {});
    let current = true;
    const pending = main.openTarget(
      { filePath: path.join(__dirname, "../fixtures/source.md") },
      { ...main.captureRequest(editor), isCurrent: () => current },
    );
    current = false;
    await pending;
    assert.equal(open.mock.callCount(), 0);
  });
  it("retires an already offered hyperclick callback when the provider deactivates", async (t) => {
    const answer = target();
    t.mock.method(editor, "analyzeSyntax", async () => answer);
    const provider = main.provideHyperclick();
    const suggestion = await provider.getSuggestionForWord(
      editor,
      "example",
      new Range([0, 0], [0, 7]),
    );
    assert.notEqual(suggestion, undefined);
    await lumine.packages.deactivatePackage("link");
    await lumine.packages.activatePackage("link");
    await suggestion.callback();
    assert.equal(main.openTarget.mock.callCount(), 0);
  });

  it("retires an offered browser link when its source leaves the captured pane", async (t) => {
    const answer = target();
    t.mock.method(editor, "analyzeSyntax", async () => answer);
    const suggestion = await main
      .provideHyperclick()
      .getSuggestionForWord(editor, "example", new Range([0, 8], [0, 15]));
    const pane = lumine.workspace.paneForItem(editor);
    pane.moveItemToPane(editor, pane.splitRight());
    await suggestion.callback();
    assert.equal(main.openTarget.mock.callCount(), 0);
  });
});
